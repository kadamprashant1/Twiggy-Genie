// Order lifecycle: preview (short-lived confirmation) -> place (atomic, single-use claim)
// -> track -> cancel. The preview -> place contract is enforced here in the service layer,
// so no caller (REST, MCP tool, agent) can place an order without a valid confirmation id.
import type { Order, OrderEvent, OrderStatus, Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { config } from "../env.js";
import { estimateEta } from "../lib/eta.js";
import { HttpError } from "../lib/http-error.js";
import { lockUserForUpdate } from "../lib/lock.js";
import { isUniqueViolation } from "./auth.js";
import { invalidateOpenPreviews } from "./cart.js";
import { scheduleSimulation } from "../simulator.js";
import { logActivity } from "./activity.js";

export interface CartSnapshotItem {
  dishId: string;
  name: string;
  qty: number;
  price: number;
  /** Restaurant for this line (absent only on legacy snapshots created before multi-restaurant carts). */
  restaurantId?: string;
  restaurantName?: string;
}

export interface OrderEventView {
  status: OrderStatus;
  at: string;
}

export interface OrderView {
  id: string;
  restaurantId: string | null;
  restaurant?: { id: string; name: string; city: string };
  /** All restaurants represented in this order (one entry for single-restaurant orders). */
  restaurants: Array<{ id: string; name: string }>;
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
  const items = order.items as unknown as CartSnapshotItem[];
  const restaurantNames = new Map<string, string>();
  for (const item of items) {
    if (item.restaurantId && item.restaurantName && !restaurantNames.has(item.restaurantId)) {
      restaurantNames.set(item.restaurantId, item.restaurantName);
    }
  }
  if (order.restaurant && !restaurantNames.has(order.restaurant.id)) {
    restaurantNames.set(order.restaurant.id, order.restaurant.name);
  }
  const restaurants = [...restaurantNames.entries()].map(([id, name]) => ({ id, name }));

  return {
    id: order.id,
    restaurantId: order.restaurantId,
    ...(order.restaurant ? { restaurant: order.restaurant } : {}),
    restaurants,
    status: order.status,
    total: order.total,
    etaMinutes: order.etaMinutes,
    confirmationId: order.confirmationId,
    items,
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
  /** Present when all items come from one restaurant; null for multi-restaurant carts. */
  restaurant: { id: string; name: string } | null;
  /** Every restaurant represented in the cart. */
  restaurants: Array<{ id: string; name: string }>;
  items: CartSnapshotItem[];
}

/**
 * POST /orders/preview — computes totals + ETA and stores a short-lived confirmation record.
 * Creates NO order. Any previous unused confirmation for this user is invalidated.
 */
export async function previewOrder(userId: string): Promise<PreviewResult> {
  return prisma.$transaction(async (tx) => {
    await lockUserForUpdate(tx, userId);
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

    const restaurantById = new Map<string, (typeof cart.items)[number]["dish"]["restaurant"]>();
    for (const it of cart.items) {
      if (!restaurantById.has(it.dish.restaurantId)) restaurantById.set(it.dish.restaurantId, it.dish.restaurant);
    }
    for (const restaurant of restaurantById.values()) {
      if (!restaurant.isOpen) {
        throw new HttpError(409, "restaurant_closed", `Restaurant "${restaurant.name}" is currently closed.`, {
          restaurantId: restaurant.id,
          restaurantName: restaurant.name,
        });
      }
    }

    const total = cart.items.reduce((sum, it) => sum + it.dish.price * it.quantity, 0);
    if (total > user.budget) {
      throw new HttpError(422, "budget_exceeded", `Cart total ₹${total} exceeds your ₹${user.budget} budget.`, {
        total,
        budget: user.budget,
        currency: "INR",
      });
    }

    // Delivery ETA = max across restaurants (each restaurant's slowest dish + travel from it).
    const prepTimeByRestaurant = new Map<string, number>();
    for (const it of cart.items) {
      const current = prepTimeByRestaurant.get(it.dish.restaurantId) ?? 0;
      prepTimeByRestaurant.set(it.dish.restaurantId, Math.max(current, it.dish.prepTimeMin));
    }
    const userLocation = { lat: user.lat, lng: user.lng };
    let etaMinutes = 0;
    for (const [restaurantId, prepTimeMin] of prepTimeByRestaurant) {
      const restaurant = restaurantById.get(restaurantId)!;
      etaMinutes = Math.max(etaMinutes, estimateEta(restaurant, userLocation, prepTimeMin));
    }

    const restaurants = [...restaurantById.values()].map((restaurant) => ({
      id: restaurant.id,
      name: restaurant.name,
    }));
    const restaurant = restaurants.length === 1 ? restaurants[0]! : null;

    const snapshot: CartSnapshotItem[] = cart.items.map((it) => ({
      dishId: it.dishId,
      name: it.dish.name,
      qty: it.quantity,
      price: it.dish.price,
      restaurantId: it.dish.restaurantId,
      restaurantName: it.dish.restaurant.name,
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
      needsExtraConfirmation:
        total > config.confirmationThreshold ||
        cart.items.some((it) => it.quantity >= config.largeQuantityThreshold),
      expiresAt: confirmation.expiresAt.toISOString(),
      budget: user.budget,
      restaurant,
      restaurants,
      items: snapshot,
    };
  }, { maxWait: 10_000, timeout: 15_000 });
}

function cartMatchesSnapshot(
  cartItems: Array<{ dishId: string; quantity: number; dish: { price: number } }>,
  snapshot: CartSnapshotItem[]
): boolean {
  if (cartItems.length !== snapshot.length) return false;
  const linesByDish = new Map(cartItems.map((item) => [item.dishId, item]));
  for (const snap of snapshot) {
    const line = linesByDish.get(snap.dishId);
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
export async function placeOrder(
  userId: string,
  confirmationId: string,
  options?: { initialStatus?: "PLACED" | "OUT_FOR_DELIVERY" }
): Promise<OrderView> {
  const initialStatus = options?.initialStatus ?? "PLACED";
  try {
    const order = await prisma.$transaction(
      async (tx) => {
        const now = new Date();
        await lockUserForUpdate(tx, userId);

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
        const restaurantById = new Map<string, (typeof cart.items)[number]["dish"]["restaurant"]>();
        for (const it of cart.items) {
          if (!restaurantById.has(it.dish.restaurantId)) restaurantById.set(it.dish.restaurantId, it.dish.restaurant);
        }
        // 3. Re-check every restaurant's availability at placement time (it may have closed since preview).
        for (const restaurant of restaurantById.values()) {
          if (!restaurant.isOpen) {
            throw new HttpError(409, "restaurant_closed", `Restaurant "${restaurant.name}" is currently closed.`, {
              restaurantId: restaurant.id,
              restaurantName: restaurant.name,
            });
          }
        }
        const singleRestaurantId = restaurantIds.size === 1 ? [...restaurantIds][0]! : null;

        // 4. Create the order + initial event, and 5. clear the cart.
        const created = await tx.order.create({
          data: {
            userId,
            restaurantId: singleRestaurantId,
            total,
            etaMinutes: confirmation.etaMinutes,
            confirmationId,
            status: initialStatus,
            items: snapshot as unknown as Prisma.InputJsonValue,
            events: { create: { status: initialStatus } },
          },
          include: {
            events: { orderBy: { at: "asc" } },
            restaurant: { select: { id: true, name: true, city: true } },
          },
        });
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        return created;
      },
      { maxWait: 10_000, timeout: 15_000 }
    );

    scheduleSimulation(order.id);
    const view = toOrderView(order);
    const itemCount = view.items.reduce((sum, item) => sum + item.qty, 0);
    await logActivity(userId, {
      action: "ORDER_PLACED",
      title: "Order placed",
      detail: `${itemCount} ${itemCount === 1 ? "item" : "items"} · ₹${view.total} · ETA ${view.etaMinutes} min${
        view.restaurants.length > 0 ? ` · ${view.restaurants.map((r) => r.name).join(", ")}` : ""
      }`,
      metadata: {
        orderId: view.id,
        total: view.total,
        etaMinutes: view.etaMinutes,
        itemCount,
        restaurants: view.restaurants,
        status: view.status,
      },
    });
    return view;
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
    const view = toOrderView(order);
    await logActivity(userId, {
      action: "ORDER_CANCELLED",
      title: "Order cancelled",
      detail: `${view.items.reduce((sum, item) => sum + item.qty, 0)} items · ₹${view.total}`,
      metadata: { orderId: view.id, total: view.total, status: "CANCELLED" },
    });
    return view;
  });
}


