// Cart services — single-restaurant cart with server-side diet, allergen and budget guardrails.
// These guardrails live here (the service layer), not in prompts, so REST callers and the
// Day-2 MCP tools enforce the exact same rules.
import type { Diet, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db.js";
import { config } from "../env.js";
import { HttpError } from "../lib/http-error.js";

export type Db = PrismaClient | Prisma.TransactionClient;

export interface CartViewItem {
  cartItemId: string;
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  diet: Diet;
  isJain: boolean;
  spiceLevel: number;
  allergens: string[];
  prepTimeMin: number;
}

export interface CartView {
  cartId: string | null;
  restaurant: { id: string; name: string; isOpen: boolean; city: string } | null;
  items: CartViewItem[];
  itemCount: number;
  subtotal: number;
  budget: number;
  remainingBudget: number;
  empty: boolean;
}

// ---- Guardrail helpers (pure functions, easy to unit test) ----

/**
 * Diet compatibility rules (server-side guardrail):
 *  - NONVEG users can order anything.
 *  - VEG users can order VEG dishes (including Jain dishes, which are also vegetarian).
 *  - JAIN users can only order dishes marked isJain (or jain-only dishes).
 *  - EGGETARIAN users can order VEG, JAIN and EGGETARIAN dishes.
 */
export function isDishCompatibleWithDiet(userDiet: Diet, dish: { diet: Diet; isJain: boolean }): boolean {
  switch (userDiet) {
    case "NONVEG":
      return true;
    case "VEG":
      return dish.diet === "VEG" || dish.diet === "JAIN";
    case "JAIN":
      return dish.isJain || dish.diet === "JAIN";
    case "EGGETARIAN":
      return dish.diet === "VEG" || dish.diet === "JAIN" || dish.diet === "EGGETARIAN";
    default:
      return false;
  }
}

/** Case-insensitive allergen overlap. Returns the matching user allergen, or undefined. */
export function findAllergenConflict(userAllergens: string[], dishAllergens: string[]): string | undefined {
  const userSet = new Set(
    userAllergens
      .map((a) => a.trim().toLowerCase())
      .filter((a) => a.length > 0)
  );
  if (userSet.size === 0) return undefined;
  return dishAllergens
    .map((a) => a.trim().toLowerCase())
    .find((a) => userSet.has(a));
}

/** Invalidate any outstanding preview confirmations whenever the cart changes. */
export async function invalidateOpenPreviews(db: Db, userId: string): Promise<number> {
  const res = await db.previewConfirmation.updateMany({
    where: { userId, used: false, expiresAt: { gt: new Date() } },
    data: { used: true },
  });
  return res.count;
}

// ---- Cart reads/writes ----

export async function getCartView(userId: string, db: Db = prisma): Promise<CartView> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { budget: true } });
  const budget = user?.budget ?? 0;
  const cart = await db.cart.findUnique({
    where: { userId },
    include: {
      items: {
        include: { dish: { include: { restaurant: { select: { id: true, name: true, isOpen: true, city: true } } } } },
        orderBy: { id: "asc" },
      },
    },
  });

  if (!cart || cart.items.length === 0) {
    return {
      cartId: cart?.id ?? null,
      restaurant: null,
      items: [],
      itemCount: 0,
      subtotal: 0,
      budget,
      remainingBudget: budget,
      empty: true,
    };
  }

  const firstDish = cart.items[0]!.dish;
  const items: CartViewItem[] = cart.items.map((it) => ({
    cartItemId: it.id,
    dishId: it.dishId,
    name: it.dish.name,
    quantity: it.quantity,
    unitPrice: it.dish.price,
    lineTotal: it.dish.price * it.quantity,
    diet: it.dish.diet,
    isJain: it.dish.isJain,
    spiceLevel: it.dish.spiceLevel,
    allergens: it.dish.allergens,
    prepTimeMin: it.dish.prepTimeMin,
  }));
  const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);

  return {
    cartId: cart.id,
    restaurant: {
      id: firstDish.restaurant.id,
      name: firstDish.restaurant.name,
      isOpen: firstDish.restaurant.isOpen,
      city: firstDish.restaurant.city,
    },
    items,
    itemCount: items.reduce((sum, it) => sum + it.quantity, 0),
    subtotal,
    budget,
    remainingBudget: budget - subtotal,
    empty: false,
  };
}

/**
 * Add a dish to the cart.
 * Enforces: dish exists, diet guardrail, allergen guardrail, restaurant open,
 * single-restaurant cart, quantity limits, positive integer quantity, cart-wide budget.
 * Adding an existing dish increments its quantity (one line per dish).
 */
export async function addToCart(userId: string, dishId: string, quantity: number): Promise<CartView> {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new HttpError(400, "invalid_quantity", "quantity must be a positive integer.");
  }
  if (quantity > config.maxQuantityPerLine) {
    throw new HttpError(422, "quantity_limit_exceeded", `quantity per item is limited to ${config.maxQuantityPerLine}.`, {
      maxQuantityPerLine: config.maxQuantityPerLine,
    });
  }

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpError(404, "user_not_found", "User not found.");

    const dish = await tx.dish.findUnique({
      where: { id: dishId },
      include: { restaurant: { select: { id: true, name: true, isOpen: true } } },
    });
    if (!dish) throw new HttpError(404, "dish_not_found", `No dish with id ${dishId}.`);

    // Guardrail 1: diet
    if (!isDishCompatibleWithDiet(user.diet, dish)) {
      throw new HttpError(422, "diet_violation", `This dish doesn't match your ${user.diet.toLowerCase()} diet.`, {
        dishId: dish.id,
        dishName: dish.name,
        dishDiet: dish.diet,
        isJain: dish.isJain,
        userDiet: user.diet,
      });
    }

    // Guardrail 2: allergens (case-insensitive)
    const allergenHit = findAllergenConflict(user.allergens, dish.allergens);
    if (allergenHit) {
      throw new HttpError(422, "allergen_violation", `This dish contains ${allergenHit}, which is on your allergen list.`, {
        dishId: dish.id,
        dishName: dish.name,
        allergen: allergenHit,
        dishAllergens: dish.allergens,
        userAllergens: user.allergens,
      });
    }

    // Guardrail 3: restaurant availability
    if (!dish.restaurant.isOpen) {
      throw new HttpError(409, "restaurant_closed", `Restaurant "${dish.restaurant.name}" is currently closed.`, {
        restaurantId: dish.restaurant.id,
        restaurantName: dish.restaurant.name,
      });
    }

    // Cart invariants: one active cart per user, one restaurant per cart
    const cart = await tx.cart.upsert({
      where: { userId },
      create: { userId },
      update: {},
      include: { items: { include: { dish: true } } },
    });

    const existingOtherRestaurant = cart.items.find((it) => it.dish.restaurantId !== dish.restaurantId);
    if (existingOtherRestaurant) {
      throw new HttpError(
        409,
        "other_restaurant_in_cart",
        `Your cart already contains dishes from another restaurant. A cart can only hold dishes from one restaurant — clear the cart or finish that order first.`,
        {
          cartRestaurantId: existingOtherRestaurant.dish.restaurantId,
          requestedRestaurantId: dish.restaurantId,
          requestedRestaurantName: dish.restaurant.name,
        }
      );
    }

    const existingLine = cart.items.find((it) => it.dishId === dish.id);
    const newQuantity = (existingLine?.quantity ?? 0) + quantity;
    if (newQuantity > config.maxQuantityPerLine) {
      throw new HttpError(
        422,
        "quantity_limit_exceeded",
        `You already have ${existingLine?.quantity ?? 0} of "${dish.name}" in the cart; the per-item limit is ${config.maxQuantityPerLine}.`,
        { existingQuantity: existingLine?.quantity ?? 0, maxQuantityPerLine: config.maxQuantityPerLine }
      );
    }
    if (!existingLine && cart.items.length >= config.maxCartLines) {
      throw new HttpError(422, "cart_line_limit_exceeded", `A cart can hold at most ${config.maxCartLines} different dishes.`, {
        maxCartLines: config.maxCartLines,
      });
    }

    // Guardrail 4: cart-wide budget (not just per-dish price)
    const currentSubtotal = cart.items.reduce((sum, it) => sum + it.dish.price * it.quantity, 0);
    const subtotalIfAdded = currentSubtotal + dish.price * quantity;
    if (subtotalIfAdded > user.budget) {
      throw new HttpError(
        422,
        "budget_exceeded",
        `Adding this would make the cart total ₹${subtotalIfAdded}, which is over your ₹${user.budget} budget.`,
        { currentSubtotal, subtotalIfAdded, budget: user.budget, currency: "INR" }
      );
    }

    if (existingLine) {
      await tx.cartItem.update({ where: { id: existingLine.id }, data: { quantity: newQuantity } });
    } else {
      await tx.cartItem.create({ data: { cartId: cart.id, dishId: dish.id, quantity } });
    }

    // Any cart change invalidates outstanding preview confirmations.
    await invalidateOpenPreviews(tx, userId);

    return getCartView(userId, tx);
  });
}

/** Set the quantity of an existing cart line (1..maxQuantityPerLine), re-checking budget. */
export async function updateCartItemQuantity(userId: string, cartItemId: string, quantity: number): Promise<CartView> {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new HttpError(400, "invalid_quantity", "quantity must be a positive integer.");
  }
  if (quantity > config.maxQuantityPerLine) {
    throw new HttpError(422, "quantity_limit_exceeded", `quantity per item is limited to ${config.maxQuantityPerLine}.`, {
      maxQuantityPerLine: config.maxQuantityPerLine,
    });
  }

  return prisma.$transaction(async (tx) => {
    const line = await tx.cartItem.findUnique({
      where: { id: cartItemId },
      include: { cart: { include: { items: { include: { dish: true } } } }, dish: true },
    });
    if (!line || line.cart.userId !== userId) {
      throw new HttpError(404, "cart_item_not_found", `No cart item with id ${cartItemId}.`);
    }
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpError(404, "user_not_found", "User not found.");

    const newSubtotal = line.cart.items.reduce(
      (sum, it) => sum + it.dish.price * (it.id === line.id ? quantity : it.quantity),
      0
    );
    if (newSubtotal > user.budget) {
      throw new HttpError(422, "budget_exceeded", `That quantity would make the cart total ₹${newSubtotal}, over your ₹${user.budget} budget.`, {
        subtotal: newSubtotal,
        budget: user.budget,
        currency: "INR",
      });
    }

    await tx.cartItem.update({ where: { id: line.id }, data: { quantity } });
    await invalidateOpenPreviews(tx, userId);
    return getCartView(userId, tx);
  });
}

export async function removeCartItem(userId: string, cartItemId: string): Promise<CartView> {
  return prisma.$transaction(async (tx) => {
    const line = await tx.cartItem.findUnique({ where: { id: cartItemId }, include: { cart: true } });
    if (!line || line.cart.userId !== userId) {
      throw new HttpError(404, "cart_item_not_found", `No cart item with id ${cartItemId}.`);
    }
    await tx.cartItem.delete({ where: { id: line.id } });
    await invalidateOpenPreviews(tx, userId);
    return getCartView(userId, tx);
  });
}

export async function clearCart(userId: string, db: Db = prisma): Promise<CartView> {
  const cart = await db.cart.findUnique({ where: { userId }, select: { id: true } });
  if (cart) {
    await db.cartItem.deleteMany({ where: { cartId: cart.id } });
  }
  await invalidateOpenPreviews(db, userId);
  return getCartView(userId, db);
}
