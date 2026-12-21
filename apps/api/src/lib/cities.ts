// Validated city lookup built from data/cities.json (the dataset's cities + centroids).
// Unknown city names are rejected rather than silently falling back to a default coordinate.
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../env.js";
import { HttpError } from "./http-error.js";

interface CityRecord {
  lat: number;
  lng: number;
}

const CITIES_FILE = path.join(REPO_ROOT, "data", "cities.json");

function loadCities(): Record<string, CityRecord> {
  if (!fs.existsSync(CITIES_FILE)) {
    throw new Error(
      `Missing ${CITIES_FILE}. It maps dataset cities to coordinates. Recreate it with: npm run data:generate (or add your dataset's cities).`
    );
  }
  const parsed: unknown = JSON.parse(fs.readFileSync(CITIES_FILE, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${CITIES_FILE} must be an object: { "<City>": { "lat": number, "lng": number } }`);
  }
  const out: Record<string, CityRecord> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    const rec = value as Partial<CityRecord> | null;
    if (typeof rec?.lat !== "number" || typeof rec?.lng !== "number") {
      throw new Error(`${CITIES_FILE}: city "${name}" must have numeric lat/lng`);
    }
    out[name.trim()] = { lat: rec.lat, lng: rec.lng };
  }
  if (Object.keys(out).length === 0) throw new Error(`${CITIES_FILE} contains no cities`);
  return out;
}

const CITIES = loadCities();

function keyOf(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

const BY_KEY = new Map<string, { city: string; lat: number; lng: number }>();
for (const [city, coords] of Object.entries(CITIES)) {
  BY_KEY.set(keyOf(city), { city, lat: coords.lat, lng: coords.lng });
}

export interface ResolvedCity {
  city: string;
  lat: number;
  lng: number;
}

export function listCities(): string[] {
  return [...BY_KEY.values()].map((c) => c.city).sort();
}

/** Case-insensitive lookup. Returns null when the city is not in the dataset. */
export function findCity(name: string): ResolvedCity | null {
  return BY_KEY.get(keyOf(name)) ?? null;
}

/** Same as findCity but throws a 400 HttpError listing the supported cities. */
export function resolveCity(name: string): ResolvedCity {
  const resolved = findCity(name);
  if (!resolved) {
    throw new HttpError(400, "unknown_city", `Unknown city "${name}". Supported cities: ${listCities().join(", ")}.`, {
      supportedCities: listCities(),
    });
  }
  return resolved;
}
