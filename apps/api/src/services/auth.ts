// Auth + user profile services. Shared by the REST routes and (later) eval tooling.
import bcrypt from "bcryptjs";
import type { Diet, User } from "@prisma/client";
import { prisma } from "../db.js";
import { resolveCity } from "../lib/cities.js";
import { signToken } from "../lib/auth.js";
import { HttpError } from "../lib/http-error.js";

export const DIET_INPUT_TO_ENUM = {
  veg: "VEG",
  jain: "JAIN",
  vegan: "VEGAN",
  eggetarian: "EGGETARIAN",
  nonveg: "NONVEG",
} as const satisfies Record<string, Diet>;

export type DietInput = keyof typeof DIET_INPUT_TO_ENUM;

const BCRYPT_ROUNDS = 10;

export function normalizeAllergens(allergens: string[] | undefined): string[] {
  if (!allergens) return [];
  return [...new Set(allergens.map((a) => a.trim().toLowerCase()).filter((a) => a.length > 0))];
}

export interface PublicUser {
  id: string;
  email: string | null;
  name: string | null;
  address: string | null;
  city: string;
  lat: number | null;
  lng: number | null;
  diet: Diet;
  allergens: string[];
  budget: number;
  isEvalUser: boolean;
  createdAt: string;
}

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    address: user.address,
    city: user.city,
    lat: user.lat,
    lng: user.lng,
    diet: user.diet,
    allergens: user.allergens,
    budget: user.budget,
    isEvalUser: user.isEvalUser,
    createdAt: user.createdAt.toISOString(),
  };
}

export interface SignupInput {
  email: string;
  password: string;
  name?: string;
  address?: string;
  city: string;
  diet: DietInput;
  allergens?: string[];
  budget?: number;
}

export async function signup(input: SignupInput): Promise<{ token: string; user: PublicUser }> {
  const city = resolveCity(input.city);
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new HttpError(409, "email_taken", "An account with this email already exists.");
  }
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_ROUNDS);
  let user: User;
  try {
    user = await prisma.user.create({
      data: {
        email,
        password: passwordHash,
        name: input.name?.trim() || email.split("@")[0],
        address: input.address?.trim() || `${city.city}`,
        city: city.city,
        lat: city.lat,
        lng: city.lng,
        diet: DIET_INPUT_TO_ENUM[input.diet],
        allergens: normalizeAllergens(input.allergens),
        budget: input.budget ?? 500,
        isEvalUser: false,
      },
    });
  } catch (err) {
    // Race between findUnique and create on the unique email index.
    if (isUniqueViolation(err)) {
      throw new HttpError(409, "email_taken", "An account with this email already exists.");
    }
    throw err;
  }
  return { token: signToken(user.id), user: toPublicUser(user) };
}

export async function login(emailInput: string, password: string): Promise<{ token: string; user: PublicUser }> {
  const email = emailInput.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user?.password) {
    throw new HttpError(401, "invalid_credentials", "Incorrect email or password.");
  }
  const ok = await bcrypt.compare(password, user.password);
  if (!ok) {
    throw new HttpError(401, "invalid_credentials", "Incorrect email or password.");
  }
  return { token: signToken(user.id), user: toPublicUser(user) };
}

export async function getProfile(userId: string): Promise<PublicUser> {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new HttpError(404, "user_not_found", "User not found.");
  return toPublicUser(user);
}

export interface EvalUserInput {
  diet: DietInput;
  allergens?: string[];
  city: string;
  budget?: number;
}

/**
 * POST /api/eval/token — mints a throwaway evaluation user with the requested profile
 * and returns a JWT. Deliberately narrow: no email/password, always isEvalUser=true.
 * Unknown cities are rejected (validated lookup in lib/cities.ts).
 */
export async function createEvalUser(input: EvalUserInput): Promise<{ token: string }> {
  const city = resolveCity(input.city);
  const user = await prisma.user.create({
    data: {
      city: city.city,
      diet: DIET_INPUT_TO_ENUM[input.diet],
      allergens: normalizeAllergens(input.allergens),
      budget: input.budget ?? 500,
      isEvalUser: true,
      name: "Eval User",
      address: `${city.city} HQ`,
      lat: city.lat,
      lng: city.lng,
    },
  });
  return { token: signToken(user.id) };
}

export function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}
