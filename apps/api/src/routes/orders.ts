import { Router } from "express";
import { z } from "zod";
import { getUserId, requireAuth } from "../lib/auth.js";
import { numericId, parseWith } from "../lib/validate.js";
import {
  cancelOrder,
  listOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from "../services/orders.js";

const router = Router();

const placeOrderSchema = z.object({
  confirmationId: z.string().trim().min(1).max(100),
  // The order-tracking page dispatches immediately so the placed order starts as Out for Delivery.
  dispatchNow: z.boolean().optional(),
});

const listQuerySchema = z.object({
  limit: z.preprocess((v) => {
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string" && typeof v !== "number") return Number.NaN;
    return Number(v);
  }, z.number().int().min(1).max(50).optional()),
});

// POST /orders/preview — creates a short-lived confirmation, NOT an order
router.post("/orders/preview", requireAuth, async (req, res) => {
  res.json(await previewOrder(getUserId(req)));
});

// POST /orders — requires a valid, unexpired, unused confirmationId from /orders/preview
router.post("/orders", requireAuth, async (req, res) => {
  const { confirmationId, dispatchNow } = parseWith(placeOrderSchema, req.body);
  const order = await placeOrder(getUserId(req), confirmationId, {
    initialStatus: dispatchNow ? "OUT_FOR_DELIVERY" : "PLACED",
  });
  res.json(order);
});

// GET /orders — the authenticated user's orders (newest first)
router.get("/orders", requireAuth, async (req, res) => {
  const { limit } = parseWith(listQuerySchema, req.query);
  res.json(await listOrders(getUserId(req), limit ?? 20));
});

// GET /orders/:id — status + event timeline
router.get("/orders/:id", requireAuth, async (req, res) => {
  const orderId = parseWith(numericId, req.params.id);
  res.json(await trackOrder(getUserId(req), orderId));
});

// POST /orders/:id/cancel — allowed only while PLACED or ACCEPTED
router.post("/orders/:id/cancel", requireAuth, async (req, res) => {
  const orderId = parseWith(numericId, req.params.id);
  res.json(await cancelOrder(getUserId(req), orderId));
});

export default router;
