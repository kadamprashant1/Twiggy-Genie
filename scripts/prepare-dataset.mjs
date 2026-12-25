// Validates the dataset files and derives data/cities.json (city centroids) from
// data/restaurants.json. Run after replacing/editing the dataset: `npm run data:prepare`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");

function readJson(file) {
  const full = path.join(DATA_DIR, file);
  if (!fs.existsSync(full)) throw new Error(`Missing dataset file: ${full}`);
  const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
  if (!Array.isArray(parsed)) throw new Error(`${file} must contain a JSON array`);
  return parsed;
}

const restaurants = readJson("restaurants.json");
const dishes = readJson("dishes.json");
const intents = readJson("intents.json");

const restaurantIds = new Set();
const errors = [];
const totals = new Map();

restaurants.forEach((r, i) => {
  if (!r || typeof r !== "object") return errors.push(`restaurants[${i}] is not an object`);
  if (typeof r.id !== "string" || !r.id.trim()) errors.push(`restaurants[${i}]: id missing`);
  else if (restaurantIds.has(r.id)) errors.push(`restaurants[${i}]: duplicate id ${r.id}`);
  else restaurantIds.add(r.id);
  if (typeof r.name !== "string" || !r.name.trim()) errors.push(`restaurants[${r.id ?? i}]: name missing`);
  if (typeof r.city !== "string" || !r.city.trim()) errors.push(`restaurants[${r.id ?? i}]: city missing`);
  if (typeof r.lat !== "number" || typeof r.lng !== "number") errors.push(`restaurants[${r.id ?? i}]: lat/lng missing`);
  if (r.lat < -90 || r.lat > 90 || r.lng < -180 || r.lng > 180) errors.push(`restaurants[${r.id ?? i}]: lat/lng out of range`);
  if (typeof r.cuisine !== "string" && !Array.isArray(r.cuisine)) errors.push(`restaurants[${r.id ?? i}]: cuisine missing`);
  if (typeof r.is_open !== "boolean") errors.push(`restaurants[${r.id ?? i}]: is_open missing`);
  if (typeof r.open_hours !== "string" || !r.open_hours.trim()) errors.push(`restaurants[${r.id ?? i}]: open_hours missing`);
  if (typeof r.rating !== "number" || r.rating < 0 || r.rating > 5) errors.push(`restaurants[${r.id ?? i}]: rating invalid`);
  if (r.price_band !== undefined && (!Number.isInteger(r.price_band) || r.price_band < 1 || r.price_band > 4)) {
    errors.push(`restaurants[${r.id ?? i}]: price_band must be an integer 1-4`);
  }
  if (typeof r.city === "string" && typeof r.lat === "number" && typeof r.lng === "number") {
    const current = totals.get(r.city) ?? { lat: 0, lng: 0, n: 0 };
    current.lat += r.lat;
    current.lng += r.lng;
    current.n += 1;
    totals.set(r.city, current);
  }
});

const dishIds = new Set();
const validVegTypes = new Set(["veg", "egg", "nonveg"]);
dishes.forEach((d, i) => {
  if (!d || typeof d !== "object") return errors.push(`dishes[${i}] is not an object`);
  if (typeof d.id !== "string" || !d.id.trim()) errors.push(`dishes[${i}]: id missing`);
  else if (dishIds.has(d.id)) errors.push(`dishes[${i}]: duplicate id ${d.id}`);
  else dishIds.add(d.id);
  if (typeof d.restaurant_id !== "string" || !restaurantIds.has(d.restaurant_id)) {
    errors.push(`dishes[${d.id ?? i}]: restaurant_id missing/invalid (${String(d.restaurant_id)})`);
  }
  if (typeof d.name !== "string" || !d.name.trim()) errors.push(`dishes[${d.id ?? i}]: name missing`);
  if (!validVegTypes.has(String(d.veg_type))) errors.push(`dishes[${d.id ?? i}]: veg_type invalid (${String(d.veg_type)})`);
  if (typeof d.jain_friendly !== "boolean") errors.push(`dishes[${d.id ?? i}]: jain_friendly must be boolean`);
  if (!Number.isInteger(d.spice_level) || d.spice_level < 0 || d.spice_level > 5) {
    errors.push(`dishes[${d.id ?? i}]: spice_level must be an integer 0-5`);
  }
  if (!Number.isInteger(d.price) || d.price <= 0) errors.push(`dishes[${d.id ?? i}]: price invalid`);
  if (!Number.isInteger(d.prep_minutes) || d.prep_minutes <= 0) errors.push(`dishes[${d.id ?? i}]: prep_minutes invalid`);
  if (typeof d.rating !== "number" || d.rating < 0 || d.rating > 5) errors.push(`dishes[${d.id ?? i}]: rating invalid`);
  if (!Array.isArray(d.allergens) || d.allergens.some((a) => typeof a !== "string")) {
    errors.push(`dishes[${d.id ?? i}]: allergens must be an array of strings`);
  }
});

intents.forEach((intent, i) => {
  if (!intent || typeof intent !== "object") errors.push(`intents[${i}] is not an object`);
  else if (typeof intent.text !== "string" || !intent.text.trim()) errors.push(`intents[${i}]: text missing`);
  else if (!intent.expect || typeof intent.expect !== "object" || Array.isArray(intent.expect)) errors.push(`intents[${i}]: expect missing`);
  else if (!intent.profile || typeof intent.profile !== "object") errors.push(`intents[${i}]: profile missing`);
});

if (errors.length) {
  console.error(`Dataset validation failed (${errors.length} error(s)):`);
  for (const e of errors.slice(0, 40)) console.error(`  - ${e}`);
  process.exit(1);
}

const cities = {};
for (const [city, sums] of totals) {
  cities[city] = {
    lat: Number((sums.lat / sums.n).toFixed(5)),
    lng: Number((sums.lng / sums.n).toFixed(5)),
  };
}
fs.writeFileSync(path.join(DATA_DIR, "cities.json"), JSON.stringify(cities, null, 2));

console.log(`Dataset ready: ${restaurants.length} restaurants, ${dishes.length} dishes, ${intents.length} intents.`);
console.log(`Cities (${Object.keys(cities).length}): ${Object.keys(cities).join(", ")}`);
console.log("Wrote data/cities.json (city centroids from restaurants.json).");
