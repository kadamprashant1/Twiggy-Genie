// Small in-memory sliding-window rate limiter, keyed by route name + client IP.
// Good enough for a single-instance hackathon deployment; swap for Redis when scaling out.
import type { NextFunction, Request, Response } from "express";
import { HttpError } from "./http-error.js";

interface RateLimitOptions {
  name: string;
  windowMs: number;
  max: number;
}

const MAX_KEYS = 10_000;

export function rateLimit({ name, windowMs, max }: RateLimitOptions) {
  const buckets = new Map<string, number[]>();

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const key = `${name}:${ip}`;

    // Opportunistic cleanup so the map cannot grow without bound.
    if (buckets.size > MAX_KEYS) {
      for (const [k, stamps] of buckets) {
        const latest = stamps[stamps.length - 1];
        if (latest === undefined || now - latest >= windowMs) buckets.delete(k);
      }
    }

    const recent = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) {
      const oldest = recent[0]!;
      const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      next(new HttpError(429, "rate_limited", `Too many requests. Try again in ${retryAfterSec}s.`, { retryAfterSec }));
      return;
    }

    recent.push(now);
    buckets.set(key, recent);
    next();
  };
}
