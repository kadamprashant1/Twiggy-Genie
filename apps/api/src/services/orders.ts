// Order lifecycle: preview (short-lived confirmation) -> place (atomic, single-use claim)
// -> track -> cancel. The preview -> place contract is enforced here in the service layer,
// so no caller (REST, MCP tool, agent) can place an order without a valid confirmation id.
import type { Order, OrderEvent, OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { config } from "../env.js";
import { estimateEta } from "../lib/eta.js";
import { HttpError } from "../lib/http-error.js";
import { isUniqueViolation } from "./auth.js";
import { clearCart, invalidateOpenPreviews } from "./cart.js";
import { scheduleSimulation } from "../simulator.js";

export interface CartSnapshotItem {
  dishId: string;
  name: string;
  qty: number;
  price: number;
}

export interface OrderEventView {
  status: OrderStatus;
  at: string;
}

export interface OrderView {
  id: string;
  restaurantId: string;
  restaurant?: { id: string; name: string; city: string };
  status: OrderStatus;
  total: number;
  etaMinutes: number;
  confirmationId: string | null;
  items: CartSnapshotItem[];
  createdAt: string;
  events: OrderEventView[];
  canCancel: boolean;
  isTerminal: boolean;
  currency: "INR";
}

const CANCELLABLE_STATUSES: OrderStatus[] = ["PLACED", "ACCEPTED"];
const TERMINAL_STATUSES: OrderStatus[] = ["DELIVERED", "CANCELLED"];

type OrderWithRelations = Order & {
  events?: OrderEvent[];
  restaurant?: { id: string; name: string; city: string } | null;
};

export function toOrderView(order: OrderWithRelations): OrderView {
  return {
    id: order.id,
    restaurantId: order.restaurantId,
    ...(order.restaurant ? { restaurant: order.restaurant } : {}),
    status: order.status,
    total: order.total,
    etaMinutes: order.etaMinutes,
    confirmationId: order.confirmationId,
    items: order.items as unknown as CartSnapshotItem[],
    createdAt: order.createdAt.toISOString(),
    events: (order.events ?? [])
      .slice()
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((e) => ({ status: e.status, at: e.at.toISOString() })),
    canCancel: CANCELLABLE_STATUSES.includes(order.status),
    isTerminal: TERMINAL_STATUSES.includes(order.status),
    currency: "INR",
  };
}

export interface PreviewResult {
  confirmationId: string;
  total: number;
  etaMinutes: number;
  currency: "INR";
  /** true when the cart total exceeds the ₹2000 confirmation threshold — the agent must
   *  explicitly ask the user to confirm the amount before calling place_order. */
  needsExtraConfirmation: boolean;
  expiresAt: string;
  budget: number;
  restaurant: { id: string; name: string };
  items: CartSnapshotItem[];
}

/**
 * POST /orders/preview — computes totals + ETA and stores a short-lived confirmation record.
 * Creates NO order. Any previous unused confirmation for this user is invalidated.
 */
export async function previewOrder(userId: string): Promise<PreviewResult> {
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpError(404, "user_not_found", "User not found.");
    if (typeof user.lat !== "number" || typeof user.lng !== "number") {
      throw new HttpError(400, "user_location_missing", "User has no saved lat/lng; cannot compute delivery ETA.");
    }

    const cart = await tx.cart.findUnique({
      where: { userId },
      include: { items: { include: { dish: { include: { restaurant: true } } } } },
    });
    if (!cart || cart.items.length === 0) {
      throw new HttpError(400, "cart_empty", "Your cart is empty. Add a dish before previewing an order.");
    }

    const restaurantIds = new Set(cart.items.map((it) => it.dish.restaurantId));
    if (restaurantIds.size > 1) {
      throw new HttpError(409, "cart_mixed_restaurants", "Cart contains dishes from multiple restaurants; clear and rebuild the cart.");
    }
    const restaurant = cart.items[0]!.dish.restaurant;
    if (!restaurant.isOpen) {
      throw new HttpError(409, "restaurant_closed", `Restaurant "${restaurant.name}" is currently closed.`, {
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
      });
    }

    const total = cart.items.reduce((sum, it) => sum + it.dish.price * it.quantity, 0);
    if (total > user.budget) {
      throw new HttpError(422, "budget_exceeded", `Cart total ₹${total} exceeds your ₹${user.budget} budget.`, {
        total,
        budget: user.budget,
        currency: "INR",
      });
    }

    const prepTimeMin = Math.max(...cart.items.map((it) => it.dish.prepTimeMin));
    const etaMinutes = estimateEta(restaurant, { lat: user.lat, lng: user.lng }, prepTimeMin);

    const snapshot: CartSnapshotItem[] = cart.items.map((it) => ({
      dishId: it.dishId,
      name: it.dish.name,
      qty: it.quantity,
      price: it.dish.price,
    }));

    // Only the freshest preview should be usable.
    await invalidateOpenPreviews(tx, userId);

    const confirmation = await tx.previewConfirmation.create({
      data: {
        userId,
        total,
        etaMinutes,
        cartSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + config.previewTtlMs),
      },
    });

    return {
      confirmationId: confirmation.id,
      total,
      etaMinutes,
      currency: "INR",
      needsExtraConfirmation: total > config.confirmationThreshold,
      expiresAt: confirmation.expiresAt.toISOString(),
      budget: user.budget,
      restaurant: { id: restaurant.id, name: restaurant.name },
      items: snapshot,
    };
  });
}

function cartMatchesSnapshot(
  cartItems: Array<{ dishId: string; quantity: number; dish: { price: number } }>,
  snapshot: CartSnapshotItem[]
): boolean {
  if (cartItems.length !== snapshot.length) return false;
  for (const snap of snapshot) {
    const line = cartItems.find((it) => it.dishId === snap.dishId);
    if (!line) return false;
    if (line.quantity !== snap.qty) return false;
    if (line.dish.price !== snap.price) return false;
  }
  return true;
}

/**
 * POST /orders — places an order against a valid, unexpired, unused confirmation.
 *
 * Concurrency: inside one transaction we atomically claim the confirmation with a
 * conditional updateMany (id + userId + used=false + expiresAt > now). Only one concurrent
 * request can claim it; every later step (cart snapshot match, restaurant re-check, order
 * create, cart clear) rolls back if anything fails, releasing the claim.
 * Order.confirmationId is also @unique as a second, database-level guard.
 */
export async function placeOrder(userId: string, confirmationId: string): Promise<OrderView> {
  try {
    const order = await prisma.$transaction(
      async (tx) => {
        const now = new Date();

        // 1. Atomic single-use claim.
        const claim = await tx.previewConfirmation.updateMany({
          where: { id: confirmationId, userId, used: false, expiresAt: { gt: now } },
          data: { used: true },
        });
        if (claim.count !== 1) {
          const existing = await tx.previewConfirmation.findUnique({ where: { id: confirmationId } });
          if (!existing || existing.userId !== userId) {
            throw new HttpError(400, "invalid_confirmation_id", "Invalid confirmation id. Call preview_order to get a fresh one.");
          }
          if (existing.used) {
            throw new HttpError(409, "confirmation_already_used", "This confirmation has already been used. Preview the cart again before placing another order.");
          }
          throw new HttpError(410, "confirmation_expired", "This confirmation has expired. Preview the cart again to get a new confirmation id.");
        }

        const confirmation = await tx.previewConfirmation.findUniqueOrThrow({ where: { id: confirmationId } });
        const user = await tx.user.findUnique({ where: { id: userId } });
        if (!user) throw new HttpError(404, "user_not_found", "User not found.");

        // 2. Re-check the cart against the snapshot the user confirmed.
        const cart = await tx.cart.findUnique({
          where: { userId },
          include: { items: { include: { dish: { include: { restaurant: true } } } } },
        });
        const snapshot = confirmation.cartSnapshot as unknown as CartSnapshotItem[];
        if (!cart || cart.items.length === 0 || !cartMatchesSnapshot(cart.items, snapshot)) {
          throw new HttpError(409, "cart_changed", "Your cart changed after the preview. Preview the cart again to confirm the new total.");
        }

        const total = cart.items.reduce((sum, it) => sum + it.dish.price * it.quantity, 0);
        if (total !== confirmation.total) {
          throw new HttpError(409, "cart_changed", "Dish prices changed after the preview. Preview the cart again.");
        }
        if (total > user.budget) {
          throw new HttpError(422, "budget_exceeded", `Cart total ₹${total} exceeds your ₹${user.budget} budget.`, {
            total,
            budget: user.budget,
            currency: "INR",
          });
        }

        const restaurantIds = new Set(cart.items.map((it) => it.dish.restaurantId));
        if (restaurantIds.size > 1) {
          throw new HttpError(409, "cart_changed", "Cart contains dishes from multiple restaurants.");
        }
        const restaurant = cart.items[0]!.dish.restaurant;
        // 3. Re-check restaurant availability at placement time (it may have closed since preview).
        if (!restaurant.isOpen) {
          throw new HttpError(409, "restaurant_closed", `Restaurant "${restaurant.name}" is currently closed.`, {
            restaurantId: restaurant.id,
            restaurantName: restaurant.name,
          });
        }

        // 4. Create the order + initial event, and 5. clear the cart.
        const created = await tx.order.create({
          data: {
            userId,
            restaurantId: restaurant.id,
            total,
            etaMinutes: confirmation.etaMinutes,
            confirmationId,
            status: "PLACED",
            items: snapshot as unknown as Prisma.InputJsonValue,
            events: { create: { status: "PLACED" } },
          },
          include: {
            events: { orderBy: { at: "asc" } },
            restaurant: { select: { id: true, name: true, city: true } },
          },
        });
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        return created;
      },
      { timeout: 15_000 }
    );

    scheduleSimulation(order.id);
    return toOrderView(order);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, "confirmation_already_used", "This confirmation has already been used.");
    }
    throw err;
  }
}

const ORDER_INCLUDE = {
  events: { orderBy: { at: "asc" as const } },
  restaurant: { select: { id: true, name: true, city: true } },
} satisfies Prisma.OrderInclude;

export async function trackOrder(userId: string, orderId: string): Promise<OrderView> {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    include: ORDER_INCLUDE,
  });
  if (!order) throw new HttpError(404, "order_not_found", `No order with id ${orderId}.`);
  return toOrderView(order);
}

export async function listOrders(userId: string, limit = 20): Promise<OrderView[]> {
  const orders = await prisma.order.findMany({
    where: { userId },
    include: ORDER_INCLUDE,
    orderBy: { createdAt: "desc" },
    take: Math.min(50, Math.max(1, limit)),
  });
  return orders.map(toOrderView);
}

/**
 * Cancel an order — only allowed while PLACED or ACCEPTED.
 * Uses a conditional updateMany so a concurrent simulator transition or duplicate cancel
 * cannot both succeed. Adds a CANCELLED event.
 */
export async function cancelOrder(userId: string, orderId: string): Promise<OrderView> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.order.updateMany({
      where: { id: orderId, userId, status: { in: CANCELLABLE_STATUSES } },
      data: { status: "CANCELLED" },
    });
    if (res.count !== 1) {
      const existing = await tx.order.findFirst({ where: { id: orderId, userId }, select: { status: true } });
      if (!existing) throw new HttpError(404, "order_not_found", `No order with id ${orderId}.`);
      throw new HttpError(
        409,
        "cannot_cancel",
        `Order can only be cancelled while PLACED or ACCEPTED (current status: ${existing.status}).`,
        { status: existing.status }
      );
    }
    await tx.orderEvent.create({ data: { orderId, status: "CANCELLED" } });
    const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: ORDER_INCLUDE });
    return toOrderView(order);
  });
}

// Exported for tests / future tooling that needs a one-call "clear cart" from orders module.
export { clearCart };
