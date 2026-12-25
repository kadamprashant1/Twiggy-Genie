// Seeds the Twiggy Genie catalog from data/restaurants.json and data/dishes.json.
// Resets catalog tables (restaurants, dishes) and dependent rows (carts, previews, orders);
// user accounts are kept. Re-runnable: `npm run db:seed`.
import fs from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { PrismaClient, Diet, type Prisma } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

// ---- locate repo root & load .env ----
const cwd = process.cwd();
function resolveRepoRoot(): string {
  const candidates = [cwd, path.resolve(cwd, "..", ".."), path.resolve(cwd, "..")];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "data", "restaurants.json"))) return c;
  }
  throw new Error(`Could not find data/restaurants.json starting from ${cwd}`);
}
const repoRoot = resolveRepoRoot();
const envPath = path.join(repoRoot, ".env");
if (fs.existsSync(envPath)) loadEnv({ path: envPath, quiet: true });

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is not set. Copy .env.example to .env at the repo root.");
}

// ---- helpers ----
type Raw = Record<string, unknown>;

function readJsonArray(file: string): Raw[] {
  const fullPath = path.join(repoRoot, "data", file);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing dataset file: ${fullPath}. See data/README.md.`);
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(fullPath, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${file} must contain a JSON array`);
  return parsed as Raw[];
}

function pick(obj: Raw, names: string[]): unknown {
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null) return obj[n];
  }
  return undefined;
}

function toId(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function toNumber(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

function toBool(v: unknown, fallback: boolean): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    if (["true", "1", "yes"].includes(v.trim().toLowerCase())) return true;
    if (["false", "0", "no"].includes(v.trim().toLowerCase())) return false;
  }
  return fallback;
}

function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === "string") {
    return v
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
  }
  return [];
}

const DIET_ALIASES: Record<string, Diet> = {
  veg: "VEG",
  vegetarian: "VEG",
  jain: "JAIN",
  vegan: "VEGAN",
  eggetarian: "EGGETARIAN",
  eggitarian: "EGGETARIAN",
  egg: "EGGETARIAN",
  nonveg: "NONVEG",
  non_veg: "NONVEG",
  "non-veg": "NONVEG",
  "non veg": "NONVEG",
  nonvegetarian: "NONVEG",
  non_vegetarian: "NONVEG",
  meat: "NONVEG",
};

function toDiet(v: unknown): Diet | undefined {
  if (typeof v !== "string") return undefined;
  return DIET_ALIASES[v.trim().toLowerCase().replace(/\s+/g, " ")];
}

// ---- normalize + validate ----
const errors: string[] = [];

const rawRestaurants = readJsonArray("restaurants.json");
const rawDishes = readJsonArray("dishes.json");

interface SeedRestaurant {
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
}

const restaurants: SeedRestaurant[] = [];
const restaurantIds = new Set<string>();

rawRestaurants.forEach((r, i) => {
  const id = toId(pick(r, ["id", "restaurantId", "restaurant_id"])) ?? `rest-${String(i + 1).padStart(3, "0")}`;
  const name = typeof pick(r, ["name", "restaurantName", "restaurant_name"]) === "string" ? String(pick(r, ["name", "restaurantName", "restaurant_name"])).trim() : "";
  const city = typeof pick(r, ["city", "location"]) === "string" ? String(pick(r, ["city", "location"])).trim() : "";
  const lat = toNumber(pick(r, ["lat", "latitude"]));
  const lng = toNumber(pick(r, ["lng", "lon", "long", "longitude"]));
  const rating = toNumber(pick(r, ["rating", "avgRating"]));
  const cuisine = toStringArray(pick(r, ["cuisine", "cuisines"]));
  const descriptionRaw = pick(r, ["description", "desc"]);
  const isOpen = toBool(pick(r, ["isOpen", "is_open", "open"]), true);
  const openHoursRaw = pick(r, ["openHours", "open_hours", "hours"]);
  const openHours =
    openHoursRaw == null ? null : typeof openHoursRaw === "string" ? openHoursRaw.trim() || null : String(openHoursRaw).trim() || null;
  const priceBandRaw = toNumber(pick(r, ["priceBand", "price_band"]));
  const priceBand = priceBandRaw === undefined ? null : Math.round(priceBandRaw);

  const rowErrors: string[] = [];
  if (!name) rowErrors.push("name missing");
  if (!city) rowErrors.push("city missing");
  if (lat === undefined || lat < -90 || lat > 90) rowErrors.push("lat missing/invalid");
  if (lng === undefined || lng < -180 || lng > 180) rowErrors.push("lng missing/invalid");
  if (priceBandRaw !== undefined && (!Number.isInteger(priceBandRaw) || priceBandRaw < 1 || priceBandRaw > 4)) {
    rowErrors.push("priceBand must be an integer 1-4");
  }
  if (restaurantIds.has(id)) rowErrors.push(`duplicate id ${id}`);
  if (rowErrors.length) {
    errors.push(`restaurants[${i}] (${id}): ${rowErrors.join(", ")}`);
    return;
  }
  restaurantIds.add(id);
  restaurants.push({
    id,
    name,
    cuisine: cuisine.length ? cuisine : ["Multi-cuisine"],
    city,
    lat: lat!,
    lng: lng!,
    rating: rating ?? 4.0,
    isOpen,
    description: typeof descriptionRaw === "string" ? descriptionRaw : descriptionRaw == null ? null : String(descriptionRaw),
    openHours,
    priceBand,
  });
});

const restaurantById = new Map(restaurants.map((r) => [r.id, r]));

const dishes: Prisma.DishCreateManyInput[] = [];
const dishIds = new Set<string>();

rawDishes.forEach((d, i) => {
  const id = toId(pick(d, ["id", "dishId", "dish_id"])) ?? `dish-${String(i + 1).padStart(4, "0")}`;
  const restaurantId = toId(pick(d, ["restaurantId", "restaurant_id", "restaurant"]));
  const name = typeof pick(d, ["name", "dishName", "dish_name"]) === "string" ? String(pick(d, ["name", "dishName", "dish_name"])).trim() : "";
  const diet = toDiet(pick(d, ["diet", "dietType", "foodType", "veg_type", "vegType"]));
  const isJainRaw = pick(d, ["isJain", "is_jain", "jain", "jain_friendly"]);
  const isJain = isJainRaw === undefined ? diet === "JAIN" : toBool(isJainRaw, diet === "JAIN") || diet === "JAIN";
  const spiceLevelNum = toNumber(pick(d, ["spiceLevel", "spice_level", "spice"]));
  const price = toNumber(pick(d, ["price", "cost"]));
  const prepTimeMin = toNumber(pick(d, ["prepTimeMin", "prep_time_min", "prep_minutes", "prepTime", "prep_time"]));
  const rating = toNumber(pick(d, ["rating"]));
  const allergens = toStringArray(pick(d, ["allergens", "allergen"])).map((a) => a.toLowerCase());
  const cuisineRaw = pick(d, ["cuisine"]);
  const restaurant = restaurantId ? restaurantById.get(restaurantId) : undefined;

  const rowErrors: string[] = [];
  if (!name) rowErrors.push("name missing");
  if (!restaurantId) rowErrors.push("restaurantId missing");
  else if (!restaurant) rowErrors.push(`restaurantId ${restaurantId} not found in restaurants.json`);
  if (!diet) rowErrors.push(`diet invalid (${String(pick(d, ["diet", "dietType", "foodType", "veg_type", "vegType"]))})`);
  if (price === undefined || price <= 0) rowErrors.push("price missing/invalid");
  if (prepTimeMin === undefined || prepTimeMin < 0) rowErrors.push("prepTimeMin missing/invalid");
  if (dishIds.has(id)) rowErrors.push(`duplicate id ${id}`);
  if (rowErrors.length) {
    errors.push(`dishes[${i}] (${id}): ${rowErrors.join(", ")}`);
    return;
  }
  dishIds.add(id);
  dishes.push({
    id,
    restaurantId: restaurantId!,
    name,
    cuisine: typeof cuisineRaw === "string" && cuisineRaw.trim() ? cuisineRaw.trim() : restaurant!.cuisine[0],
    diet: diet!,
    isJain,
    spiceLevel: Math.max(0, Math.min(5, Math.round(spiceLevelNum ?? 1))),
    allergens,
    price: Math.round(price!),
    prepTimeMin: Math.round(prepTimeMin!),
    rating: rating ?? 4.0,
  });
});

if (errors.length) {
  console.error(`Seed aborted: ${errors.length} validation error(s).`);
  for (const e of errors.slice(0, 25)) console.error("  -", e);
  if (errors.length > 25) console.error(`  ...and ${errors.length - 25} more`);
  process.exit(1);
}

// ---- write to database ----
const adapter = new PrismaPg({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter });

const CHUNK = 500;

async function main() {
  await prisma.$transaction(
    async (tx) => {
      // full catalog reset (dependent rows first)
      await tx.activityLog.deleteMany();
      await tx.orderEvent.deleteMany();
      await tx.order.deleteMany();
      await tx.cartItem.deleteMany();
      await tx.cart.deleteMany();
      await tx.previewConfirmation.deleteMany();
      await tx.dish.deleteMany();
      await tx.restaurant.deleteMany();

      await tx.restaurant.createMany({ data: restaurants });
      for (let i = 0; i < dishes.length; i += CHUNK) {
        await tx.dish.createMany({ data: dishes.slice(i, i + CHUNK) });
      }
    },
    { timeout: 120_000, maxWait: 10_000 }
  );

  const [restaurantCount, dishCount] = await Promise.all([prisma.restaurant.count(), prisma.dish.count()]);
  if (restaurantCount !== restaurants.length || dishCount !== dishes.length) {
    throw new Error(
      `Count mismatch after seed: restaurants ${restaurantCount}/${restaurants.length}, dishes ${dishCount}/${dishes.length}`
    );
  }

  const byDiet = dishes.reduce<Record<string, number>>((acc, d) => {
    acc[d.diet] = (acc[d.diet] ?? 0) + 1;
    return acc;
  }, {});
  const closed = restaurants.filter((r) => !r.isOpen).length;
  console.log(`Seeded ${restaurantCount} restaurants (${closed} closed) and ${dishCount} dishes.`);
  console.log("Dishes by diet:", byDiet);
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
