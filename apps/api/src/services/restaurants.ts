// Restaurant search + menu reads.
import type { Dish, Diet, Prisma, Restaurant } from "@prisma/client";
import { prisma } from "../db.js";
import { estimateEta } from "../lib/eta.js";
import { HttpError } from "../lib/http-error.js";
import { resolveCity } from "../lib/cities.js";
import { findAllergenConflict, isDishCompatibleWithDiet } from "./cart.js";

export interface DishDto {
  id: string;
  restaurantId: string;
  name: string;
  cuisine: string;
  diet: Diet;
  isJain: boolean;
  isVeg: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepTimeMin: number;
  rating: number;
}

export interface RestaurantDto {
  id: string;
  name: string;
  cuisine: string[];
  city: string;
  lat: number;
  lng: number;
  rating: number;
  isOpen: boolean;
  description: string | null;
  openHours: string | null;
  priceBand: number | null;
  etaMinutes?: number;
  minPrice?: number | null;
}

export function toDishDto(dish: Dish): DishDto {
  return {
    id: dish.id,
    restaurantId: dish.restaurantId,
    name: dish.name,
    cuisine: dish.cuisine,
    diet: dish.diet,
    isJain: dish.isJain,
    isVeg: dish.diet === "VEG" || dish.diet === "JAIN",
    spiceLevel: dish.spiceLevel,
    allergens: dish.allergens,
    price: dish.price,
    prepTimeMin: dish.prepTimeMin,
    rating: dish.rating,
  };
}

export function toRestaurantDto(r: Restaurant): RestaurantDto {
  return {
    id: r.id,
    name: r.name,
    cuisine: r.cuisine,
    city: r.city,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    isOpen: r.isOpen,
    description: r.description,
    openHours: r.openHours,
    priceBand: r.priceBand,
  };
}

export interface SearchRestaurantsInput {
  city?: string;
  cuisine?: string;
  veg?: boolean;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  limit?: number;
}

export interface RestaurantSearchResult extends RestaurantDto {
  etaMinutes: number;
  minPrice: number | null;
  dishCount: number;
  dishes: DishDto[];
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/** A dish is visible only when it passes the user's saved diet, allergen and per-dish budget rules. */
function isDishVisibleToUser(
  user: { diet: Diet; allergens: string[]; budget: number },
  dish: Dish
): boolean {
  if (!isDishCompatibleWithDiet(user.diet, dish)) return false;
  if (findAllergenConflict(user.allergens, dish.allergens)) return false;
  return dish.price <= user.budget;
}

/**
 * Search open restaurants with dish-level filters.
 * The same dish filters are applied to the top-level `where.dishes.some` AND to the
 * `include.dishes.where`, so the returned arrays only contain matching dishes.
 * Every result is additionally filtered against the authenticated user's saved
 * diet, allergens and budget so restricted dishes never appear in menu cards.
 */
export async function searchRestaurants(
  userId: string,
  input: SearchRestaurantsInput
): Promise<RestaurantSearchResult[]> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new HttpError(404, "user_not_found", "User not found.");

  const hasLocation = typeof user.lat === "number" && typeof user.lng === "number";
  if (input.maxEtaMinutes !== undefined && !hasLocation) {
    throw new HttpError(400, "user_location_missing", "User has no saved location; maxEtaMinutes cannot be computed.");
  }

  const canonicalCity = input.city ? resolveCity(input.city).city : undefined;

  const dishWhere: Prisma.DishWhereInput = {};
  if (input.veg) dishWhere.diet = { in: ["VEG", "JAIN"] };
  if (input.maxPrice !== undefined) dishWhere.price = { lte: Math.round(input.maxPrice) };

  const where: Prisma.RestaurantWhereInput = { isOpen: true };
  if (canonicalCity) where.city = canonicalCity;
  if (input.minRating !== undefined) where.rating = { gte: input.minRating };
  if (Object.keys(dishWhere).length > 0) where.dishes = { some: dishWhere };

  const limit = Math.min(MAX_LIMIT, Math.max(1, input.limit ?? DEFAULT_LIMIT));

  const restaurants = await prisma.restaurant.findMany({
    where,
    include: {
      dishes: {
        where: Object.keys(dishWhere).length > 0 ? dishWhere : undefined,
        orderBy: [{ rating: "desc" }, { price: "asc" }],
      },
    },
    orderBy: [{ rating: "desc" }, { name: "asc" }],
  });

  const cuisineWanted = input.cuisine?.trim().toLowerCase();

  const results: RestaurantSearchResult[] = [];
  for (const r of restaurants) {
    // Array `has` in Prisma is exact-match; compare case-insensitively in JS.
    if (cuisineWanted && !r.cuisine.some((c) => c.toLowerCase() === cuisineWanted)) continue;

    const dishes = r.dishes.filter((dish) => isDishVisibleToUser(user, dish)).map(toDishDto);
    if (dishes.length === 0) continue;
    const minPrep = Math.min(...dishes.map((d) => d.prepTimeMin));
    const etaMinutes = hasLocation
      ? estimateEta(r, { lat: user.lat as number, lng: user.lng as number }, minPrep)
      : 0;

    if (input.maxEtaMinutes !== undefined && etaMinutes > input.maxEtaMinutes) continue;

    results.push({
      ...toRestaurantDto(r),
      etaMinutes,
      minPrice: Math.min(...dishes.map((d) => d.price)),
      dishCount: dishes.length,
      dishes,
    });
  }

  // Already sorted by rating in SQL; re-sort defensively after JS filtering.
  results.sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
  return results.slice(0, limit);
}

export interface MenuResult extends RestaurantDto {
  dishes: DishDto[];
}

export async function getMenu(userId: string, restaurantId: string): Promise<MenuResult> {
  const [user, restaurant] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId } }),
    prisma.restaurant.findUnique({
      where: { id: restaurantId },
      include: {
        dishes: { orderBy: [{ rating: "desc" }, { price: "asc" }] },
      },
    }),
  ]);
  if (!user) throw new HttpError(404, "user_not_found", "User not found.");
  if (!restaurant) {
    throw new HttpError(404, "restaurant_not_found", `No restaurant with id ${restaurantId}.`);
  }
  const { dishes, ...rest } = restaurant;
  // Never surface dishes that violate the user's saved diet, allergens or budget.
  const visibleDishes = dishes.filter((dish) => isDishVisibleToUser(user, dish));
  return { ...toRestaurantDto(rest), dishes: visibleDishes.map(toDishDto) };
}
