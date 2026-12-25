// Cart services — server-side diet, allergen, budget and availability guardrails.
// A cart can hold dishes from one or more restaurants; preview/place produce a single
// order that snapshots every line with its restaurant.
// These guardrails live here (the service layer), not in prompts, so REST callers and the
// Day-2 MCP tools enforce the exact same rules.
import type { Diet, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../db.js";
import { config } from "../env.js";
import { HttpError } from "../lib/http-error.js";
import { lockUserForUpdate } from "../lib/lock.js";
import { logActivity, type LogActivityInput } from "./activity.js";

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
  restaurantId: string;
  restaurantName: string;
}

export interface CartRestaurant {
  id: string;
  name: string;
  isOpen: boolean;
  city: string;
}

export interface CartView {
  cartId: string | null;
  /** Present only when every cart line belongs to one restaurant; null for multi-restaurant carts. */
  restaurant: CartRestaurant | null;
  restaurants: CartRestaurant[];
  items: CartViewItem[];
  itemCount: number;
  subtotal: number;
  budget: number;
  remainingBudget: number;
  empty: boolean;
}

// ---- Guardrail helpers (pure functions, easy to unit test) ----

const NON_VEGAN_ALLERGENS = new Set(["dairy", "egg", "honey", "gelatin"]);

export function hasNonVeganIngredient(allergens: string[]): boolean {
  return allergens.some((a) => NON_VEGAN_ALLERGENS.has(canonicalAllergen(a)));
}

/**
 * Diet compatibility rules (server-side guardrail):
 *  - NONVEG users can order anything.
 *  - VEG users can order VEG dishes (including Jain dishes, which are also vegetarian).
 *  - JAIN users can only order dishes marked isJain (or jain-only dishes).
 *  - VEGAN users can order VEG/JAIN dishes with no dairy/egg/honey/gelatin tags.
 *  - EGGETARIAN users can order VEG, JAIN and EGGETARIAN dishes.
 */
export function isDishCompatibleWithDiet(
  userDiet: Diet,
  dish: { diet: Diet; isJain: boolean; allergens?: string[] }
): boolean {
  switch (userDiet) {
    case "NONVEG":
      return true;
    case "VEG":
      return dish.diet === "VEG" || dish.diet === "JAIN";
    case "JAIN":
      return dish.isJain || dish.diet === "JAIN";
    case "VEGAN":
      return (dish.diet === "VEG" || dish.diet === "JAIN") && !hasNonVeganIngredient(dish.allergens ?? []);
    case "EGGETARIAN":
      return dish.diet === "VEG" || dish.diet === "JAIN" || dish.diet === "EGGETARIAN";
    default:
      return false;
  }
}

// Common ingredient/allergen synonyms mapped onto the canonical dataset labels.
const ALLERGEN_ALIASES: Record<string, string> = {
  milk: "dairy",
  cheese: "dairy",
  butter: "dairy",
  ghee: "dairy",
  paneer: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  yoghurt: "dairy",
  cream: "dairy",
  wheat: "gluten",
  gluten: "gluten",
  nut: "tree-nuts",
  nuts: "tree-nuts",
  "tree nut": "tree-nuts",
  "tree nuts": "tree-nuts",
  "tree-nut": "tree-nuts",
  "tree-nuts": "tree-nuts",
  almond: "tree-nuts",
  almonds: "tree-nuts",
  cashew: "tree-nuts",
  cashews: "tree-nuts",
  walnut: "tree-nuts",
  walnuts: "tree-nuts",
  pistachio: "tree-nuts",
  pistachios: "tree-nuts",
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  egg: "egg",
  eggs: "egg",
  fish: "fish",
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  soy: "soy",
  soya: "soy",
  sesame: "sesame",
  til: "sesame",
  honey: "honey",
  gelatin: "gelatin",
  gelatine: "gelatin",
};

export function canonicalAllergen(value: string): string {
  const key = value.trim().toLowerCase().replace(/[_]+/g, "-").replace(/\s+/g, " ");
  return ALLERGEN_ALIASES[key] ?? key.replace(/\s+/g, "-");
}

/** Case-insensitive allergen overlap using canonical labels (nuts → tree-nuts, milk → dairy, etc.). */
export function findAllergenConflict(userAllergens: string[], dishAllergens: string[]): string | undefined {
  const userSet = new Set(
    userAllergens
      .map((a) => canonicalAllergen(a))
      .filter((a) => a.length > 0)
  );
  if (userSet.size === 0) return undefined;
  const canonicalDish = dishAllergens.map((a) => canonicalAllergen(a));
  return canonicalDish.find((a) => userSet.has(a));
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
      restaurants: [],
      items: [],
      itemCount: 0,
      subtotal: 0,
      budget,
      remainingBudget: budget,
      empty: true,
    };
  }

  const restaurantMap = new Map<string, CartRestaurant>();
  for (const it of cart.items) {
    if (!restaurantMap.has(it.dish.restaurant.id)) {
      restaurantMap.set(it.dish.restaurant.id, {
        id: it.dish.restaurant.id,
        name: it.dish.restaurant.name,
        isOpen: it.dish.restaurant.isOpen,
        city: it.dish.restaurant.city,
      });
    }
  }
  const restaurants = [...restaurantMap.values()];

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
    restaurantId: it.dish.restaurant.id,
    restaurantName: it.dish.restaurant.name,
  }));
  const subtotal = items.reduce((sum, it) => sum + it.lineTotal, 0);

  return {
    cartId: cart.id,
    restaurant: restaurants.length === 1 ? restaurants[0]! : null,
    restaurants,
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
 * quantity limits, positive integer quantity, cart-wide budget.
 * Adding an existing dish increments its quantity (one line per dish).
 * Dishes from different restaurants can share one cart; orders snapshot each line's restaurant.
 */
export async function addToCart(userId: string, dishId: string, quantity: number): Promise<CartView> {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new HttpError(400, "invalid_quantity", "quantity must be a positive integer.");
  }
  if (quantity > config.maxQuantityPerLine) {
    await logActivity(userId, {
      action: "GUARDRAIL_BLOCKED",
      title: "Blocked add request",
      detail: `Quantity ${quantity} exceeds the per-item limit of ${config.maxQuantityPerLine}.`,
      metadata: { code: "quantity_limit_exceeded", dishId, requestedQuantity: quantity },
    });
    throw new HttpError(422, "quantity_limit_exceeded", `quantity per item is limited to ${config.maxQuantityPerLine}.`, {
      maxQuantityPerLine: config.maxQuantityPerLine,
    });
  }

  let blockedLog: LogActivityInput | null = null;
  const outcome = await prisma.$transaction(async (tx) => {
    await lockUserForUpdate(tx, userId);
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpError(404, "user_not_found", "User not found.");

    const dish = await tx.dish.findUnique({
      where: { id: dishId },
      include: { restaurant: { select: { id: true, name: true, isOpen: true } } },
    });
    if (!dish) throw new HttpError(404, "dish_not_found", `No dish with id ${dishId}.`);

    const baseMeta = {
      dishId: dish.id,
      dishName: dish.name,
      restaurantId: dish.restaurant.id,
      restaurantName: dish.restaurant.name,
      requestedQuantity: quantity,
    };

    // Guardrail 1: diet
    if (!isDishCompatibleWithDiet(user.diet, dish)) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${dish.name}`,
        detail: `Not added: doesn't match your ${user.diet.toLowerCase()} diet.`,
        metadata: { ...baseMeta, code: "diet_violation", dishDiet: dish.diet, userDiet: user.diet },
      };
      throw new HttpError(422, "diet_violation", `This dish doesn't match your ${user.diet.toLowerCase()} diet.`, {
        dishId: dish.id,
        dishName: dish.name,
        dishDiet: dish.diet,
        isJain: dish.isJain,
        userDiet: user.diet,
      });
    }

    // Guardrail 2: allergens (canonicalized case-insensitive families)
    const allergenHit = findAllergenConflict(user.allergens, dish.allergens);
    if (allergenHit) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${dish.name}`,
        detail: `Not added: contains ${allergenHit}, which is on your allergen list.`,
        metadata: { ...baseMeta, code: "allergen_violation", allergen: allergenHit, dishAllergens: dish.allergens },
      };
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
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${dish.name}`,
        detail: `Not added: ${dish.restaurant.name} is currently closed.`,
        metadata: { ...baseMeta, code: "restaurant_closed" },
      };
      throw new HttpError(409, "restaurant_closed", `Restaurant "${dish.restaurant.name}" is currently closed.`, {
        restaurantId: dish.restaurant.id,
        restaurantName: dish.restaurant.name,
      });
    }

    // Cart invariants: one active cart per user; lines may come from multiple restaurants.
    const cart = await tx.cart.upsert({
      where: { userId },
      create: { userId },
      update: {},
      include: { items: { include: { dish: true } } },
    });

    const existingLine = cart.items.find((it) => it.dishId === dish.id);
    const newQuantity = (existingLine?.quantity ?? 0) + quantity;
    if (newQuantity > config.maxQuantityPerLine) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${dish.name}`,
        detail: `Not added: cart would have ${newQuantity}; per-item limit is ${config.maxQuantityPerLine}.`,
        metadata: { ...baseMeta, code: "quantity_limit_exceeded", newQuantity },
      };
      throw new HttpError(
        422,
        "quantity_limit_exceeded",
        `You already have ${existingLine?.quantity ?? 0} of "${dish.name}" in the cart; the per-item limit is ${config.maxQuantityPerLine}.`,
        { existingQuantity: existingLine?.quantity ?? 0, maxQuantityPerLine: config.maxQuantityPerLine }
      );
    }
    if (!existingLine && cart.items.length >= config.maxCartLines) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${dish.name}`,
        detail: `Not added: cart already holds ${config.maxCartLines} different dishes.`,
        metadata: { ...baseMeta, code: "cart_line_limit_exceeded" },
      };
      throw new HttpError(422, "cart_line_limit_exceeded", `A cart can hold at most ${config.maxCartLines} different dishes.`, {
        maxCartLines: config.maxCartLines,
      });
    }

    // Guardrail 4: cart-wide budget (not just per-dish price)
    const currentSubtotal = cart.items.reduce((sum, it) => sum + it.dish.price * it.quantity, 0);
    const subtotalIfAdded = currentSubtotal + dish.price * quantity;
    if (subtotalIfAdded > user.budget) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${dish.name}`,
        detail: `Not added: cart total would be ₹${subtotalIfAdded}, over your ₹${user.budget} budget.`,
        metadata: { ...baseMeta, code: "budget_exceeded", subtotalIfAdded, budget: user.budget, currency: "INR" },
      };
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

    const log: LogActivityInput = {
      action: "CART_ITEM_ADDED",
      title: `Added ${dish.name}`,
      detail: `${quantity} × ₹${dish.price} · ${dish.restaurant.name}`,
      metadata: {
        dishId: dish.id,
        dishName: dish.name,
        quantity,
        newQuantity,
        unitPrice: dish.price,
        restaurantId: dish.restaurant.id,
        restaurantName: dish.restaurant.name,
      },
    };
    return { cart: await getCartView(userId, tx), log };
  }, { maxWait: 10_000, timeout: 15_000 }).catch(async (err) => {
    if (blockedLog) await logActivity(userId, blockedLog);
    throw err;
  });

  await logActivity(userId, outcome.log);
  return outcome.cart;
}

/** Set the quantity of an existing cart line (1..maxQuantityPerLine), re-checking guardrails and budget. */
export async function updateCartItemQuantity(userId: string, cartItemId: string, quantity: number): Promise<CartView> {
  if (!Number.isInteger(quantity) || quantity < 1) {
    throw new HttpError(400, "invalid_quantity", "quantity must be a positive integer.");
  }
  if (quantity > config.maxQuantityPerLine) {
    await logActivity(userId, {
      action: "GUARDRAIL_BLOCKED",
      title: "Blocked quantity update",
      detail: `Requested ${quantity}; per-item limit is ${config.maxQuantityPerLine}.`,
      metadata: { code: "quantity_limit_exceeded", cartItemId, requestedQuantity: quantity },
    });
    throw new HttpError(422, "quantity_limit_exceeded", `quantity per item is limited to ${config.maxQuantityPerLine}.`, {
      maxQuantityPerLine: config.maxQuantityPerLine,
    });
  }

  let blockedLog: LogActivityInput | null = null;
  const outcome = await prisma.$transaction(async (tx) => {
    await lockUserForUpdate(tx, userId);
    const line = await tx.cartItem.findUnique({
      where: { id: cartItemId },
      include: {
        cart: { include: { items: { include: { dish: true } } } },
        dish: { include: { restaurant: { select: { id: true, name: true, isOpen: true } } } },
      },
    });
    if (!line || line.cart.userId !== userId) {
      throw new HttpError(404, "cart_item_not_found", `No cart item with id ${cartItemId}.`);
    }
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw new HttpError(404, "user_not_found", "User not found.");

    const oldQuantity = line.quantity;
    const baseMeta = {
      cartItemId: line.id,
      dishId: line.dish.id,
      dishName: line.dish.name,
      requestedQuantity: quantity,
      restaurantId: line.dish.restaurant.id,
      restaurantName: line.dish.restaurant.name,
    };

    if (!isDishCompatibleWithDiet(user.diet, line.dish)) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${line.dish.name}`,
        detail: `Not updated: doesn't match your ${user.diet.toLowerCase()} diet.`,
        metadata: { ...baseMeta, code: "diet_violation", dishDiet: line.dish.diet, userDiet: user.diet },
      };
      throw new HttpError(422, "diet_violation", `This dish doesn't match your ${user.diet.toLowerCase()} diet.`, {
        dishId: line.dish.id,
        dishName: line.dish.name,
        dishDiet: line.dish.diet,
        isJain: line.dish.isJain,
        userDiet: user.diet,
      });
    }

    const allergenHit = findAllergenConflict(user.allergens, line.dish.allergens);
    if (allergenHit) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${line.dish.name}`,
        detail: `Not updated: contains ${allergenHit}, which is on your allergen list.`,
        metadata: {
          ...baseMeta,
          code: "allergen_violation",
          allergen: allergenHit,
          dishAllergens: line.dish.allergens,
        },
      };
      throw new HttpError(422, "allergen_violation", `This dish contains ${allergenHit}, which is on your allergen list.`, {
        dishId: line.dish.id,
        dishName: line.dish.name,
        allergen: allergenHit,
        dishAllergens: line.dish.allergens,
        userAllergens: user.allergens,
      });
    }

    if (!line.dish.restaurant.isOpen) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${line.dish.name}`,
        detail: `Not updated: ${line.dish.restaurant.name} is currently closed.`,
        metadata: { ...baseMeta, code: "restaurant_closed" },
      };
      throw new HttpError(409, "restaurant_closed", `Restaurant "${line.dish.restaurant.name}" is currently closed.`, {
        restaurantId: line.dish.restaurant.id,
        restaurantName: line.dish.restaurant.name,
      });
    }

    const newSubtotal = line.cart.items.reduce(
      (sum, it) => sum + it.dish.price * (it.id === line.id ? quantity : it.quantity),
      0
    );
    if (newSubtotal > user.budget) {
      blockedLog = {
        action: "GUARDRAIL_BLOCKED",
        title: `Blocked ${line.dish.name}`,
        detail: `Quantity ${quantity} would make the cart ₹${newSubtotal}, over your ₹${user.budget} budget.`,
        metadata: {
          code: "budget_exceeded",
          dishId: line.dish.id,
          dishName: line.dish.name,
          oldQuantity,
          requestedQuantity: quantity,
          subtotal: newSubtotal,
          budget: user.budget,
          currency: "INR",
        },
      };
      throw new HttpError(422, "budget_exceeded", `That quantity would make the cart total ₹${newSubtotal}, over your ₹${user.budget} budget.`, {
        subtotal: newSubtotal,
        budget: user.budget,
        currency: "INR",
      });
    }

    await tx.cartItem.update({ where: { id: line.id }, data: { quantity } });
    await invalidateOpenPreviews(tx, userId);
    const log: LogActivityInput = {
      action: "CART_ITEM_UPDATED",
      title: `Updated ${line.dish.name}`,
      detail: `Qty ${oldQuantity} → ${quantity} · ${line.dish.restaurant.name}`,
      metadata: {
        cartItemId: line.id,
        dishId: line.dish.id,
        dishName: line.dish.name,
        oldQuantity,
        quantity,
        restaurantId: line.dish.restaurant.id,
        restaurantName: line.dish.restaurant.name,
      },
    };
    return { cart: await getCartView(userId, tx), log };
  }, { maxWait: 10_000, timeout: 15_000 }).catch(async (err) => {
    if (blockedLog) await logActivity(userId, blockedLog);
    throw err;
  });

  await logActivity(userId, outcome.log);
  return outcome.cart;
}

export async function removeCartItem(userId: string, cartItemId: string): Promise<CartView> {
  const outcome = await prisma.$transaction(async (tx) => {
    await lockUserForUpdate(tx, userId);
    const line = await tx.cartItem.findUnique({
      where: { id: cartItemId },
      include: { cart: true, dish: true },
    });
    if (!line || line.cart.userId !== userId) {
      throw new HttpError(404, "cart_item_not_found", `No cart item with id ${cartItemId}.`);
    }
    await tx.cartItem.delete({ where: { id: line.id } });
    await invalidateOpenPreviews(tx, userId);
    const log: LogActivityInput = {
      action: "CART_ITEM_REMOVED",
      title: `Removed ${line.dish.name}`,
      detail: `Qty ${line.quantity} removed from cart`,
      metadata: {
        cartItemId: line.id,
        dishId: line.dish.id,
        dishName: line.dish.name,
        quantity: line.quantity,
      },
    };
    return { cart: await getCartView(userId, tx), log };
  }, { maxWait: 10_000, timeout: 15_000 });

  await logActivity(userId, outcome.log);
  return outcome.cart;
}

export async function clearCart(userId: string, db: Db = prisma): Promise<CartView> {
  const cart = await db.cart.findUnique({ where: { userId }, select: { id: true } });
  let removed = 0;
  if (cart) {
    const res = await db.cartItem.deleteMany({ where: { cartId: cart.id } });
    removed = res.count;
  }
  await invalidateOpenPreviews(db, userId);
  if (removed > 0) {
    await logActivity(userId, {
      action: "CART_CLEARED",
      title: "Cart cleared",
      detail: `${removed} ${removed === 1 ? "item" : "items"} removed`,
      metadata: { removedCount: removed },
    });
  }
  return getCartView(userId, db);
}
