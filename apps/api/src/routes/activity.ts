import { Router } from "express";
import { z } from "zod";
import { getUserId, requireAuth } from "../lib/auth.js";
import { parseWith } from "../lib/validate.js";
import { listActivity } from "../services/activity.js";

const router = Router();

const activityQuerySchema = z.object({
  limit: z.preprocess((v) => {
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string" && typeof v !== "number") return Number.NaN;
    return Number(v);
  }, z.number().int().min(1).max(100).optional()),
  before: z.string().trim().min(1).max(100).optional(),
});

// GET /activity?limit=&before= — the authenticated user's own activity log, newest first.
router.get("/activity", requireAuth, async (req, res) => {
  const query = parseWith(activityQuerySchema, req.query);
  res.json(await listActivity(getUserId(req), query));
});

export default router;
