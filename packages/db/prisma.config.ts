// Prisma 7 configuration for packages/db.
// Run from the repo root (root package.json delegates here) or from packages/db.
import fs from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";
import { defineConfig } from "prisma/config";

const cwd = process.cwd();
// Works whether the CLI is started at the repo root, in apps/api, or in packages/db.
function findDbDir(startDir: string): string {
  let dir = startDir;
  for (let depth = 0; depth < 6; depth++) {
    if (fs.existsSync(path.join(dir, "packages", "db", "prisma", "schema.prisma"))) {
      return path.join(dir, "packages", "db");
    }
    if (fs.existsSync(path.join(dir, "prisma", "schema.prisma"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return startDir;
}
const dbDir = findDbDir(cwd);

// Prisma 7 does not auto-load .env files. Load the root .env (and cwd .env if present).
for (const candidate of [
  path.join(dbDir, "..", "..", ".env"),
  path.join(cwd, ".env"),
  path.join(dbDir, ".env"),
]) {
  if (fs.existsSync(candidate)) loadEnv({ path: candidate, quiet: true });
}

const databaseUrl = process.env.DATABASE_URL;

export default defineConfig({
  schema: path.join(dbDir, "prisma", "schema.prisma"),
  migrations: {
    path: path.join(dbDir, "prisma", "migrations"),
  },
  datasource: {
    // Optional so `prisma generate` works during builds where the database env var
    // isn't available (e.g. Vercel build for the web app). Migrate/seed still need a real URL.
    url: databaseUrl || undefined,
  },
});
