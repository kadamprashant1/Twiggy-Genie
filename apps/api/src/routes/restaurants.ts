import { Router } from "express";
import { z } from "zod";
import { getUserId, requireAuth } from "../lib/auth.js";
import { parseWith, queryBoolean, numericId } from "../lib/validate.js";
import { getMenu, searchRestaurants } from "../services/restaurants.js";

const router = Router();

function numParam(min: number, max: number) {
  return z.preprocess((v) => {
    if (v === undefined || v === "") return undefined;
    if (typeof v !== "string" && typeof v !== "number") return Number.NaN;
    return Number(v);
  }, z.number().finite().min(min).max(max).optional());
}

const searchQuerySchema = z.object({
  city: z.string().trim().min(2).max(60).optional(),
  cuisine: z.string().trim().min(2).max(60).optional(),
  veg: queryBoolean,
  maxPrice: numParam(1, 100_000),
  minRating: numParam(0, 5),
  maxEtaMinutes: numParam(1, 600),
  limit: numParam(1, 50),
});

// GET /restaurants?city=&cuisine=&veg=&maxPrice=&minRating=&maxEtaMinutes=&limit=
router.get("/restaurants", requireAuth, async (req, res) => {
  const query = parseWith(searchQuerySchema, req.query);
  const results = await searchRestaurants(getUserId(req), query);
  res.json(results);
});

// GET /restaurants/:id/menu — menu filtered to dishes safe for this user (diet/allergens/budget)
router.get("/restaurants/:id/menu", requireAuth, async (req, res) => {
  const id = parseWith(numericId, req.params.id);
  const menu = await getMenu(getUserId(req), id);
  res.json(menu);
});

// GET /restaurants/:id — restaurant details + user-filtered menu
router.get("/restaurants/:id", requireAuth, async (req, res) => {
  const id = parseWith(numericId, req.params.id);
  const menu = await getMenu(getUserId(req), id);
  res.json(menu);
});

export default router;
