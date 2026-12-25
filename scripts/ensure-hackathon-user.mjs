// Creates or updates the hackathon demo account (ID: test / Password: test@123).
// Safe to run repeatedly; also called by `npm run db:seed`.
// Usage: npm run db:ensure-hackathon
import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set. Create .env from .env.example first.");
  process.exit(1);
}

const demoFlag = process.env.ENABLE_HACKATHON_DEMO?.trim().toLowerCase();
const isProduction = process.env.NODE_ENV === "production";
const demoEnabled =
  demoFlag === "true" || demoFlag === "1" || (demoFlag !== "false" && demoFlag !== "0" && !isProduction);

if (!demoEnabled) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const res = await client.query('UPDATE "User" SET password = NULL WHERE email = $1', ["test"]);
    console.log(
      res.rowCount
        ? "Hackathon demo account disabled: cleared its stored password. Set ENABLE_HACKATHON_DEMO=true to re-enable."
        : "Hackathon demo account disabled. Set ENABLE_HACKATHON_DEMO=true to enable it.",
    );
  } finally {
    await client.end();
  }
  process.exit(0);
}

const dataDir = path.join(process.cwd(), "data");
const citiesPath = path.join(dataDir, "cities.json");
const restaurantsPath = path.join(dataDir, "restaurants.json");
let city;
if (fs.existsSync(citiesPath)) {
  const cities = JSON.parse(fs.readFileSync(citiesPath, "utf8"));
  city = cities.Mumbai;
} else if (fs.existsSync(restaurantsPath)) {
  const restaurants = JSON.parse(fs.readFileSync(restaurantsPath, "utf8"));
  const mumbai = restaurants.filter((r) => r && r.city === "Mumbai" && typeof r.lat === "number" && typeof r.lng === "number");
  if (mumbai.length > 0) {
    city = {
      lat: Number((mumbai.reduce((sum, r) => sum + r.lat, 0) / mumbai.length).toFixed(5)),
      lng: Number((mumbai.reduce((sum, r) => sum + r.lng, 0) / mumbai.length).toFixed(5)),
    };
  }
}
if (!city) {
  console.error("Mumbai missing from data/cities.json and could not be derived from data/restaurants.json");
  process.exit(1);
}

const passwordHash = await bcrypt.hash("test@123", 10);
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const existing = await client.query('SELECT id FROM "User" WHERE email = $1', ["test"]);
  if (existing.rows.length > 0) {
    await client.query(
      `UPDATE "User"
       SET password = $2, name = $3, address = $4, city = $5, lat = $6, lng = $7,
           diet = $8::"Diet", allergens = $9::text[], budget = $10, "isEvalUser" = false
       WHERE email = $1`,
      ["test", passwordHash, "Hackathon Demo", "Mumbai HQ", "Mumbai", city.lat, city.lng, "VEG", ["peanut"], 500]
    );
    console.log("Hackathon account updated: ID test / password test@123");
  } else {
    await client.query(
      `INSERT INTO "User" (id, email, password, name, address, city, lat, lng, diet, allergens, budget, "isEvalUser", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::"Diet", $10::text[], $11, false, NOW())`,
      [crypto.randomUUID(), "test", passwordHash, "Hackathon Demo", "Mumbai HQ", "Mumbai", city.lat, city.lng, "VEG", ["peanut"], 500]
    );
    console.log("Hackathon account created: ID test / password test@123");
  }
} finally {
  await client.end();
}
