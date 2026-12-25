// Small bounded in-memory sliding-window rate limiter, keyed by route name + client IP
// (or a custom key such as a login identifier). Good enough for a single-instance
// hackathon deployment; swap for Redis when scaling out.
import type { NextFunction, Request, Response } from "express";
import { HttpError } from "./http-error.js";

interface RateLimitOptions {
  name: string;
  windowMs: number;
  max: number;
  /** Optional key override (for example a normalized login identifier). Falls back to client IP. */
  key?: (req: Request) => string | undefined;
}

const MAX_KEYS = 10_000;

export function rateLimit({ name, windowMs, max, key }: RateLimitOptions) {
  const buckets = new Map<string, number[]>();
  let lastCleanup = 0;

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const customKey = key?.(req)?.trim();
    const bucketKey = customKey ? `${name}:${customKey}` : `${name}:${ip}`;

    // Periodically purge expired buckets and hard-cap the map so it cannot grow without bound.
    if (now - lastCleanup >= Math.min(windowMs, 60_000) || buckets.size >= MAX_KEYS) {
      lastCleanup = now;
      for (const [k, stamps] of buckets) {
        const latest = stamps[stamps.length - 1];
        if (latest === undefined || now - latest >= windowMs) buckets.delete(k);
      }
      while (buckets.size >= MAX_KEYS) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined || oldestKey === bucketKey) break;
        buckets.delete(oldestKey);
      }
    }

    const recent = (buckets.get(bucketKey) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      const oldest = recent[0]!;
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      next(new HttpError(429, "rate_limited", `Too many requests. Try again in ${retryAfterSec}s.`, { retryAfterSec }));
      return;
    }

    recent.push(now);
    buckets.set(bucketKey, recent);
    next();
  };
}
