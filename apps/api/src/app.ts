import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { Prisma } from "@prisma/client";
import { config } from "./env.js";
import { HttpError } from "./lib/http-error.js";
import authRoutes from "./routes/auth.js";
import evalRoutes from "./routes/eval.js";
import restaurantRoutes from "./routes/restaurants.js";
import cartRoutes from "./routes/cart.js";
import orderRoutes from "./routes/orders.js";
import activityRoutes from "./routes/activity.js";
import mcpRoutes from "./routes/mcp.js";
import { runWithActivitySource } from "./services/activity.js";

export function createApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy); // configurable via TRUST_PROXY; needed behind Render/Vercel proxies for req.ip

  const allowedOrigins =
    config.corsOrigin === "*"
      ? true
      : config.corsOrigin
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins,
      allowedHeaders: ["Content-Type", "Authorization", "x-eval-secret"],
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    })
  );
  app.use(express.json({ limit: config.bodyLimit }));
  // Tolerate JSON bodies sent without a JSON Content-Type (e.g. `curl -X POST url -d '{...}'`,
  // which defaults to application/x-www-form-urlencoded). This keeps the documented curl
  // example working without requiring -H "Content-Type: application/json".
  app.use(express.text({ type: ["application/x-www-form-urlencoded", "text/plain"], limit: config.bodyLimit }));
  app.use((req, _res, next) => {
    if (typeof req.body === "string") {
      const raw = req.body.trim();
      if (raw.startsWith("{") || raw.startsWith("[")) {
        try {
          req.body = JSON.parse(raw);
        } catch {
          // Leave as string; route validation rejects it with a 400.
        }
      } else if (raw.includes("=")) {
        req.body = Object.fromEntries(new URLSearchParams(raw));
      }
    }
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "twiggy-api", time: new Date().toISOString() });
  });

  // Tag activity-log entries with the request source. The MCP route overrides this to "MCP"
  // for tool calls; background simulator timers write with source "SYSTEM".
  app.use((_req, _res, next) => {
    runWithActivitySource("REST", () => next());
  });

  app.use(authRoutes);
  app.use(evalRoutes);
  app.use(restaurantRoutes);
  app.use(cartRoutes);
  app.use(orderRoutes);
  app.use(activityRoutes);
  app.use(mcpRoutes);

  // 404
  app.use((req, _res, next) => {
    next(new HttpError(404, "not_found", `No route for ${req.method} ${req.path}.`));
  });

  // Central error handler — Express 5 forwards rejected async handlers here automatically.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;

    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      });
      return;
    }

    // body-parser failures
    const bodyErr = err as { type?: string } | null;
    if (bodyErr?.type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid_json", message: "Request body is not valid JSON." });
      return;
    }
    if (bodyErr?.type === "entity.too.large") {
      res.status(413).json({ error: "payload_too_large", message: "Request body is too large." });
      return;
    }

    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === "P2002") {
        res.status(409).json({ error: "conflict", message: "Resource already exists." });
        return;
      }
      if (err.code === "P2025") {
        res.status(404).json({ error: "not_found", message: "Resource not found." });
        return;
      }
    }

    // Never log request bodies/headers here — they can contain JWTs.
    console.error("[api] unhandled error:", err instanceof Error ? err.stack ?? err.message : String(err));
    res.status(500).json({ error: "internal_error", message: "Something went wrong on the server." });
  });

  return app;
}
