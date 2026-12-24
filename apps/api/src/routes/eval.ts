// POST /api/eval/token — graded directly by evaluators.
// Mints a throwaway evaluation user with the requested profile and returns { token }.
// Kept deliberately narrow: no email/password, always isEvalUser=true, validated city lookup,
// rate-limited, and optionally gated behind EVAL_TOKEN_SECRET (header: x-eval-secret).
import crypto from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config } from "../env.js";
import { HttpError } from "../lib/http-error.js";
import { rateLimit } from "../lib/rate-limit.js";
import { parseWith } from "../lib/validate.js";
import { createEvalUser } from "../services/auth.js";

const router = Router();

const evalLimiter = rateLimit({
  name: "eval-token",
  windowMs: config.evalTokenRateLimit.windowMs,
  max: config.evalTokenRateLimit.max,
});

function evalSecretGate(req: Request, _res: Response, next: NextFunction): void {
  if (!config.evalTokenSecret) {
    next();
    return;
  }
  const provided = req.header("x-eval-secret") ?? "";
  // Compare fixed-length digests so length differences do not leak timing information.
  const providedDigest = crypto.createHash("sha256").update(provided).digest();
  const expectedDigest = crypto.createHash("sha256").update(config.evalTokenSecret).digest();
  if (provided.length > 0 && crypto.timingSafeEqual(providedDigest, expectedDigest)) {
    next();
    return;
  }
  next(new HttpError(401, "eval_secret_required", "A valid x-eval-secret header is required for this endpoint."));
}

const evalTokenSchema = z.object({
  diet: z.enum(["veg", "jain", "vegan", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  city: z.string().trim().min(2).max(60),
  budget: z.coerce.number().int().min(50).max(100_000).default(500),
});

router.post("/api/eval/token", evalLimiter, evalSecretGate, async (req, res) => {
  const profile = parseWith(evalTokenSchema, req.body);
  const result = await createEvalUser(profile);
  // Contract: { "token": "..." }. Do not log the token.
  res.json({ token: result.token });
});

export default router;
