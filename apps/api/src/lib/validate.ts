// Request validation helpers on top of Zod.
import { z } from "zod";
import { HttpError } from "./http-error.js";

export function parseWith<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      path: issue.path.join(".") || "(root)",
      message: issue.message,
    }));
    throw new HttpError(400, "invalid_request", "Request validation failed.", details);
  }
  return result.data;
}

/** Query-string number param: undefined/"" => undefined, otherwise must be a finite number. */
export const queryNumber = z.preprocess((v) => {
  if (v === undefined || v === "") return undefined;
  if (typeof v !== "string" && typeof v !== "number") return v;
  return Number(v);
}, z.number().finite().optional());

/** Query-string boolean param accepting true/false/1/0. */
export const queryBoolean = z.preprocess((v) => {
  if (v === undefined || v === "") return undefined;
  if (typeof v !== "string") return v;
  const s = v.trim().toLowerCase();
  if (s === "true" || s === "1") return true;
  if (s === "false" || s === "0") return false;
  return v; // let z.boolean() reject it
}, z.boolean().optional());

export const numericId = z.string().trim().min(1).max(100);
