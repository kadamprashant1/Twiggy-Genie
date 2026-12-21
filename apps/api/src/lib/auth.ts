// JWT signing/verification + Express auth middleware.
// The JWT payload is intentionally minimal: { userId }. Never put userId in tool
// arguments — it is always derived server-side from the bearer token.
import jwt from "jsonwebtoken";
import type { NextFunction, Request, Response } from "express";
import { config } from "../env.js";
import { HttpError } from "./http-error.js";

const ALGORITHM = "HS256" as const;

export interface AuthTokenPayload {
  userId: string;
}

export function signToken(userId: string): string {
  return jwt.sign({ userId }, config.jwtSecret, {
    algorithm: ALGORITHM,
    expiresIn: config.jwtExpiresIn as jwt.SignOptions["expiresIn"],
  });
}

export function verifyToken(token: string): AuthTokenPayload {
  const decoded = jwt.verify(token, config.jwtSecret, { algorithms: [ALGORITHM] });
  if (typeof decoded !== "object" || decoded === null || typeof (decoded as { userId?: unknown }).userId !== "string") {
    throw new Error("malformed token payload");
  }
  return { userId: (decoded as { userId: string }).userId };
}

/** Extracts the bearer token, or returns null. Never logs the token value. */
export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    next(new HttpError(401, "missing_token", "Authorization: Bearer <token> header is required."));
    return;
  }
  try {
    const { userId } = verifyToken(token);
    (req as AuthedRequest).userId = userId;
    next();
  } catch {
    next(new HttpError(401, "invalid_token", "Token is invalid or expired."));
  }
}

export interface AuthedRequest extends Request {
  userId: string;
}

/** For handlers mounted behind requireAuth. */
export function getUserId(req: Request): string {
  const userId = (req as Partial<AuthedRequest>).userId;
  if (!userId) throw new HttpError(401, "missing_token", "Authentication required.");
  return userId;
}
