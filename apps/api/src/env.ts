// Loads environment variables from the repo-root .env and validates required config.
// Fails fast with a readable message so setup mistakes are obvious.
import fs from "node:fs";
import path from "node:path";
import { config as loadEnv } from "dotenv";

function findRepoRoot(): string {
  const cwd = process.cwd();
  const candidates = [cwd, path.resolve(cwd, "..", ".."), path.resolve(cwd, "..")];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "data", "restaurants.json")) && fs.existsSync(path.join(c, "package.json"))) {
      return c;
    }
  }
  return cwd;
}

export const REPO_ROOT = findRepoRoot();

for (const candidate of [path.join(process.cwd(), ".env"), path.join(REPO_ROOT, ".env")]) {
  if (fs.existsSync(candidate)) {
    loadEnv({ path: candidate, quiet: true });
  }
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing ${name}. Copy .env.example to .env at the repo root and fill in ${name}. See README.md.`
    );
  }
  return value;
}

function intEnv(name: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Env var ${name} must be a number (got "${raw}")`);
  }
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseBodyLimit(): string {
  const raw = process.env.BODY_LIMIT?.trim() || "1mb";
  if (!/^\d+(?:b|kb|mb)$/i.test(raw)) {
    throw new Error(`BODY_LIMIT must look like 100kb or 1mb (got "${process.env.BODY_LIMIT}").`);
  }
  return raw;
}

function parseTrustProxy(): boolean | number {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!raw) return process.env.NODE_ENV === "production" ? 1 : false;
  if (raw === "false" || raw === "0" || raw === "off") return false;
  if (raw === "true" || raw === "on") return 1;
  const hops = Number(raw);
  if (Number.isInteger(hops) && hops >= 1 && hops <= 10) return hops;
  throw new Error(`TRUST_PROXY must be false/0 or a reverse-proxy hop count from 1 to 10 (got "${process.env.TRUST_PROXY}").`);
}

const jwtSecret = required("JWT_SECRET");
if (jwtSecret.length < 16) {
  throw new Error("JWT_SECRET must be at least 16 characters. Generate one with: node -e \"console.log(require('crypto').randomBytes(48).toString('hex'))\"");
}

export const config = {
  databaseUrl: required("DATABASE_URL"),
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || "30d",

  port: intEnv("PORT", 3001, 1, 65535),
  corsOrigin: process.env.CORS_ORIGIN?.trim() || "*",
  trustProxy: parseTrustProxy(),
  // Maximum raw request body size for JSON/text requests (Express body-parser syntax).
  bodyLimit: parseBodyLimit(),

  // Extra gate for POST /api/eval/token. Empty = endpoint open (rate limiting still applies).
  evalTokenSecret: process.env.EVAL_TOKEN_SECRET?.trim() || "",

  // Order lifecycle
  previewTtlMs: intEnv("PREVIEW_TTL_MS", 300_000, 1_000, 60 * 60 * 1000),
  confirmationThreshold: intEnv("CONFIRMATION_THRESHOLD", 2000, 0, 1_000_000),
  orderSimulationEnabled: (process.env.ORDER_SIMULATION ?? "on").trim().toLowerCase() !== "off",
  orderSimIntervalMs: intEnv("ORDER_SIM_INTERVAL_MS", 20_000, 500, 60 * 60 * 1000),

  // Rate limits (in-memory, per IP)
  evalTokenRateLimit: {
    max: intEnv("EVAL_TOKEN_RATE_LIMIT_MAX", 60, 1, 100_000),
    windowMs: intEnv("EVAL_TOKEN_RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 60 * 60 * 1000),
  },
  authRateLimit: {
    max: intEnv("AUTH_RATE_LIMIT_MAX", 30, 1, 100_000),
    windowMs: intEnv("AUTH_RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 60 * 60 * 1000),
  },

  // Cart invariants
  maxQuantityPerLine: intEnv("MAX_QUANTITY_PER_LINE", 20, 1, 100),
  maxCartLines: intEnv("MAX_CART_LINES", 50, 1, 200),
  largeQuantityThreshold: intEnv("LARGE_QUANTITY_THRESHOLD", 10, 2, 100),

  // ETA model: average city traffic speed in km/h (documented in README).
  avgSpeedKmh: 20,
} as const;
