import { Router } from "express";
import { z } from "zod";
import { config } from "../env.js";
import { getUserId, requireAuth } from "../lib/auth.js";
import { rateLimit } from "../lib/rate-limit.js";
import { parseWith } from "../lib/validate.js";
import { getProfile, login, signup } from "../services/auth.js";

const router = Router();

const authLimiter = rateLimit({
  name: "auth",
  windowMs: config.authRateLimit.windowMs,
  max: config.authRateLimit.max,
});

const dietEnum = z.enum(["veg", "jain", "vegan", "eggetarian", "nonveg"]);
const emailSchema = z.email().max(254);

const signupSchema = z.object({
  email: emailSchema,
  password: z.string().min(8, "password must be at least 8 characters").max(200),
  name: z.string().trim().min(1).max(80).optional(),
  address: z.string().trim().min(1).max(300).optional(),
  city: z.string().trim().min(2).max(60),
  diet: dietEnum,
  allergens: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  budget: z.coerce.number().int().min(50).max(100_000).optional(),
});

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

// POST /api/auth/signup
router.post("/api/auth/signup", authLimiter, async (req, res) => {
  const input = parseWith(signupSchema, req.body);
  const result = await signup(input);
  res.status(201).json(result);
});

// POST /api/auth/login
router.post("/api/auth/login", authLimiter, async (req, res) => {
  const input = parseWith(loginSchema, req.body);
  const result = await login(input.email, input.password);
  res.json(result);
});

// GET /api/me — current profile (never includes the password hash)
router.get("/api/me", requireAuth, async (req, res) => {
  const user = await getProfile(getUserId(req));
  res.json(user);
});

export default router;
