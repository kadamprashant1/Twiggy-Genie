// Zod schemas shared by the MCP tool definitions (typed input + output schemas).
// `*OutputSchema` exports are raw shapes passed to McpServer.registerTool({ outputSchema }),
// which validates `structuredContent` before it is returned to the client.
import { z } from "zod";

export const dietSchema = z.enum(["VEG", "JAIN", "VEGAN", "EGGETARIAN", "NONVEG"]);
export const orderStatusSchema = z.enum([
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const dishSchema = z.object({
  id: z.string(),
  restaurantId: z.string(),
  name: z.string(),
  cuisine: z.string(),
  diet: dietSchema,
  isJain: z.boolean(),
  isVeg: z.boolean(),
  spiceLevel: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number().int(),
  prepTimeMin: z.number().int(),
  rating: z.number(),
});

export const restaurantSearchResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.array(z.string()),
  city: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  isOpen: z.boolean(),
  description: z.string().nullable(),
  openHours: z.string().nullable(),
  priceBand: z.number().int().nullable(),
  etaMinutes: z.number(),
  minPrice: z.number().nullable(),
  dishCount: z.number().int(),
  dishes: z.array(dishSchema),
});

export const menuSchema = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.array(z.string()),
  city: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  isOpen: z.boolean(),
  description: z.string().nullable(),
  openHours: z.string().nullable(),
  priceBand: z.number().int().nullable(),
  dishes: z.array(dishSchema),
});

export const cartItemSchema = z.object({
  cartItemId: z.string(),
  dishId: z.string(),
  name: z.string(),
  quantity: z.number().int(),
  unitPrice: z.number().int(),
  lineTotal: z.number().int(),
  diet: dietSchema,
  isJain: z.boolean(),
  spiceLevel: z.number().int(),
  allergens: z.array(z.string()),
  prepTimeMin: z.number().int(),
  restaurantId: z.string(),
  restaurantName: z.string(),
});

const cartRestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  isOpen: z.boolean(),
  city: z.string(),
});

export const cartSchema = z.object({
  cartId: z.string().nullable(),
  restaurant: cartRestaurantSchema.nullable(),
  restaurants: z.array(cartRestaurantSchema),
  items: z.array(cartItemSchema),
  itemCount: z.number().int(),
  subtotal: z.number().int(),
  budget: z.number().int(),
  remainingBudget: z.number().int(),
  empty: z.boolean(),
});

export const snapshotItemSchema = z.object({
  dishId: z.string(),
  name: z.string(),
  qty: z.number().int(),
  price: z.number().int(),
  restaurantId: z.string().optional(),
  restaurantName: z.string().optional(),
});

export const previewSchema = z.object({
  confirmationId: z.string(),
  total: z.number().int(),
  etaMinutes: z.number().int(),
  currency: z.literal("INR"),
  needsExtraConfirmation: z.boolean(),
  expiresAt: z.string(),
  budget: z.number().int(),
  restaurant: z.object({ id: z.string(), name: z.string() }).nullable(),
  restaurants: z.array(z.object({ id: z.string(), name: z.string() })),
  items: z.array(snapshotItemSchema),
});

export const orderEventSchema = z.object({
  status: orderStatusSchema,
  at: z.string(),
});

export const orderSchema = z.object({
  id: z.string(),
  restaurantId: z.string().nullable(),
  restaurant: z
    .object({ id: z.string(), name: z.string(), city: z.string() })
    .optional(),
  restaurants: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  status: orderStatusSchema,
  total: z.number().int(),
  etaMinutes: z.number().int(),
  confirmationId: z.string().nullable(),
  items: z.array(snapshotItemSchema),
  createdAt: z.string(),
  events: z.array(orderEventSchema),
  canCancel: z.boolean(),
  isTerminal: z.boolean(),
  currency: z.literal("INR"),
});

export const activityActionSchema = z.enum([
  "ACCOUNT_CREATED",
  "LOGIN",
  "PROFILE_UPDATED",
  "CART_ITEM_ADDED",
  "CART_ITEM_UPDATED",
  "CART_ITEM_REMOVED",
  "CART_CLEARED",
  "ORDER_PLACED",
  "ORDER_STATUS_CHANGED",
  "ORDER_CANCELLED",
  "GUARDRAIL_BLOCKED",
]);

export const activitySourceSchema = z.enum(["REST", "MCP", "SYSTEM"]);

export const activityLogSchema = z.object({
  id: z.string(),
  action: activityActionSchema,
  source: activitySourceSchema,
  title: z.string(),
  detail: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
});

// ---- Output schemas (raw shapes) ----
// Every successful tool result includes ok: true plus its typed payload.
// Failures are returned as MCP tool errors (isError: true) with text JSON:
//   { "ok": false, "code": "<machine_code>", "reason": "<human message>", "details"?: ... }

export const searchRestaurantsOutputSchema = {
  ok: z.literal(true),
  restaurants: z.array(restaurantSearchResultSchema),
  count: z.number().int(),
};

export const getMenuOutputSchema = {
  ok: z.literal(true),
  menu: menuSchema,
};

export const addToCartOutputSchema = {
  ok: z.literal(true),
  cart: cartSchema,
};

export const viewCartOutputSchema = {
  ok: z.literal(true),
  cart: cartSchema,
};

export const previewOrderOutputSchema = {
  ok: z.literal(true),
  preview: previewSchema,
};

export const placeOrderOutputSchema = {
  ok: z.literal(true),
  order: orderSchema,
};

export const trackOrderOutputSchema = {
  ok: z.literal(true),
  order: orderSchema,
};

export const cancelOrderOutputSchema = {
  ok: z.literal(true),
  order: orderSchema,
};

export const activityLogOutputSchema = {
  ok: z.literal(true),
  logs: z.array(activityLogSchema),
  nextCursor: z.string().nullable(),
};
