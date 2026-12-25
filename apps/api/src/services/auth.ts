// Auth + user profile services. Shared by the REST routes and (later) eval tooling.
import bcrypt from "bcryptjs";
import type { Diet, User } from "@prisma/client";
import { prisma } from "../db.js";
import { resolveCity } from "../lib/cities.js";
import { signToken } from "../lib/auth.js";
import { HttpError } from "../lib/http-error.js";
import { logActivity } from "./activity.js";
import { findAllergenConflict, isDishCompatibleWithDiet } from "./cart.js";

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
  await logActivity(user.id, {
    action: "ACCOUNT_CREATED",
    title: "Account created",
    detail: `${email} · ${city.city}`,
    metadata: { city: city.city, diet: user.diet, budget: user.budget },
  });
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
  await logActivity(user.id, {
    action: "LOGIN",
    title: "Signed in",
    detail: email,
    metadata: { method: "password" },
  });
  return { token: signToken(user.id), user: toPublicUser(user) };
}

export interface UpdateProfileInput {
  name?: string;
  address?: string;
  city?: string;
  diet?: DietInput;
  allergens?: string[];
  budget?: number;
}

/**
 * Update the authenticated user's profile (name, address, city, diet, allergens, budget).
 * Email/password are not editable here. If the change would leave existing cart lines
 * incompatible with the new diet/allergens/budget, the update is rejected with 409
 * cart_conflict instead of silently keeping an invalid cart or clearing it.
 */
export async function updateProfile(userId: string, input: UpdateProfileInput): Promise<PublicUser> {
  const current = await prisma.user.findUnique({ where: { id: userId } });
  if (!current) throw new HttpError(404, "user_not_found", "User not found.");

  const nextCity = input.city !== undefined ? resolveCity(input.city) : null;
  const nextDiet = input.diet !== undefined ? DIET_INPUT_TO_ENUM[input.diet] : current.diet;
  const nextAllergens = input.allergens !== undefined ? normalizeAllergens(input.allergens) : current.allergens;
  const nextBudget = input.budget ?? current.budget;

  const cart = await prisma.cart.findUnique({
    where: { userId },
    include: { items: { include: { dish: true } } },
  });
  const items = cart?.items ?? [];
  const profileChanged =
    nextDiet !== current.diet ||
    nextBudget !== current.budget ||
    JSON.stringify([...nextAllergens].sort()) !== JSON.stringify([...current.allergens].sort());

  if (profileChanged && items.length > 0) {
    const conflicts: string[] = [];
    for (const item of items) {
      if (!isDishCompatibleWithDiet(nextDiet, item.dish)) {
        conflicts.push(`${item.dish.name} (diet)`);
        continue;
      }
      const allergenHit = findAllergenConflict(nextAllergens, item.dish.allergens);
      if (allergenHit) {
        conflicts.push(`${item.dish.name} (${allergenHit})`);
      }
    }
    const subtotal = items.reduce((sum, item) => sum + item.dish.price * item.quantity, 0);
    const overBudget = subtotal > nextBudget;

    if (conflicts.length > 0 || overBudget) {
      const reasons = [
        ...(conflicts.length > 0 ? [`cart items no longer fit this profile: ${conflicts.join(", ")}`] : []),
        ...(overBudget ? [`cart subtotal ₹${subtotal} is over the new ₹${nextBudget} budget`] : []),
      ];
      throw new HttpError(
        409,
        "cart_conflict",
        `Remove or adjust the affected cart items before changing your profile (${reasons.join("; ")}).`,
        { conflictingDishes: conflicts, subtotal, budget: nextBudget }
      );
    }
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.address !== undefined ? { address: input.address } : {}),
      ...(nextCity ? { city: nextCity.city, lat: nextCity.lat, lng: nextCity.lng } : {}),
      ...(input.diet !== undefined ? { diet: nextDiet } : {}),
      ...(input.allergens !== undefined ? { allergens: nextAllergens } : {}),
      ...(input.budget !== undefined ? { budget: nextBudget } : {}),
    },
  });

  const changed: string[] = [];
  if (input.name !== undefined && input.name !== current.name) changed.push("name");
  if (input.address !== undefined && input.address !== current.address) changed.push("address");
  if (nextCity && nextCity.city !== current.city) changed.push("city");
  if (nextDiet !== current.diet) changed.push("diet");
  if (input.allergens !== undefined) changed.push("allergens");
  if (nextBudget !== current.budget) changed.push("budget");

  if (changed.length > 0) {
    await logActivity(userId, {
      action: "PROFILE_UPDATED",
      title: "Profile updated",
      detail: `Updated ${changed.join(", ")}`,
      metadata: {
        fields: changed,
        city: updated.city,
        diet: updated.diet,
        allergens: updated.allergens,
        budget: updated.budget,
      },
    });
  }

  return toPublicUser(updated);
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
  const eatStyle = {
    veg: "vegetarian",
    jain: "Jain",
    vegan: "vegan",
    eggetarian: "eggetarian",
    nonveg: "non-veg",
  } as const;
  await logActivity(user.id, {
    action: "ACCOUNT_CREATED",
    title: "Demo session started",
    detail: `${city.city} · ${eatStyle[input.diet]} · budget ₹${user.budget}`,
    metadata: { isEvalUser: true, city: city.city, diet: user.diet, budget: user.budget },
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
