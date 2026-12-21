import { Router } from "express";
import { z } from "zod";
import { config } from "../env.js";
import { getUserId, requireAuth } from "../lib/auth.js";
import { numericId, parseWith } from "../lib/validate.js";
import {
  addToCart,
  clearCart,
  getCartView,
  removeCartItem,
  updateCartItemQuantity,
} from "../services/cart.js";

const router = Router();

const addItemSchema = z.object({
  dishId: numericId,
  quantity: z.coerce
    .number()
    .int()
    .min(1)
    .max(config.maxQuantityPerLine)
    .default(1),
});

const updateItemSchema = z.object({
  quantity: z.coerce.number().int().min(1).max(config.maxQuantityPerLine),
});

// GET /cart
router.get("/cart", requireAuth, async (req, res) => {
  res.json(await getCartView(getUserId(req)));
});

// POST /cart/items  { dishId, quantity? }
router.post("/cart/items", requireAuth, async (req, res) => {
  const { dishId, quantity } = parseWith(addItemSchema, req.body);
  const cart = await addToCart(getUserId(req), dishId, quantity);
  res.status(201).json(cart);
});

// PATCH /cart/items/:cartItemId  { quantity }
router.patch("/cart/items/:cartItemId", requireAuth, async (req, res) => {
  const cartItemId = parseWith(numericId, req.params.cartItemId);
  const { quantity } = parseWith(updateItemSchema, req.body);
  res.json(await updateCartItemQuantity(getUserId(req), cartItemId, quantity));
});

// DELETE /cart/items/:cartItemId
router.delete("/cart/items/:cartItemId", requireAuth, async (req, res) => {
  const cartItemId = parseWith(numericId, req.params.cartItemId);
  res.json(await removeCartItem(getUserId(req), cartItemId));
});

// DELETE /cart — clear all items
router.delete("/cart", requireAuth, async (req, res) => {
  res.json(await clearCart(getUserId(req)));
});

export default router;
