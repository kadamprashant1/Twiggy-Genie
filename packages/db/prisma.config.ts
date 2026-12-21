// Prisma 7 configuration for packages/db.
// Run from the repo root (root package.json delegates here) or from packages/db.
import fs from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { defineConfig } from "prisma/config";

const cwd = process.cwd();
// Works whether the CLI is started at the repo root or inside packages/db.
const dbDir = fs.existsSync(path.join(cwd, "packages", "db", "prisma", "schema.prisma"))
  ? path.join(cwd, "packages", "db")
  : cwd;

// Prisma 7 does not auto-load .env files. Load the root .env (and cwd .env if present).
for (const candidate of [
  path.join(dbDir, "..", "..", ".env"),
  path.join(cwd, ".env"),
  path.join(dbDir, ".env"),
]) {
  if (fs.existsSync(candidate)) loadEnv({ path: candidate, quiet: true });
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error(
    "DATABASE_URL is not set. Copy .env.example to .env at the repo root and fill in DATABASE_URL."
  );
}

export default defineConfig({
  schema: path.join(dbDir, "prisma", "schema.prisma"),
  migrations: {
    path: path.join(dbDir, "prisma", "migrations"),
  },
  datasource: {
    url: databaseUrl,
  },
});
