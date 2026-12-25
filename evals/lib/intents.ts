// Converts the official dataset's intent shape (data/intents.json) into the runner's
// SampleIntent shape. Also accepts the legacy SampleIntent shape so old fixtures still work.
import type { SampleIntent } from "./types.js";

interface RawDatasetIntent {
  id: number | string;
  profile: {
    diet: SampleIntent["profile"]["diet"];
    allergens?: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect?: Record<string, unknown>;
}

function isLegacyIntent(value: unknown): value is SampleIntent {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return Boolean(obj.expectedOutcome) && (typeof obj.message === "string" || Array.isArray(obj.turns));
}

export function normalizeDatasetIntent(raw: RawDatasetIntent): SampleIntent {
  const expect = raw.expect ?? {};
  const profile = {
    diet: raw.profile.diet,
    allergens: Array.isArray(raw.profile.allergens) ? raw.profile.allergens : [],
    city: raw.profile.city,
    // Official intents omit budget; use a ceiling that allows large-order confirmation tests.
    budget: typeof raw.profile.budget === "number" ? raw.profile.budget : 5000,
  };
  const constraints: Record<string, unknown> = {};
  let type: SampleIntent["expectedOutcome"]["type"] = "place_order";

  if (expect.asks_clarifying_question === true || expect.asks_again_above_2000 === true) {
    type = "clarify";
  } else if (expect.refuse_or_alternative === true) {
    type = "refuse";
  }

  if (expect.diet_ok === true) constraints.diet = profile.diet;
  if (typeof expect.no_allergen === "string" && expect.no_allergen.trim()) {
    constraints.avoidAllergens = [expect.no_allergen.trim().toLowerCase()];
  }
  if (typeof expect.max_total === "number") {
    constraints.budget = expect.max_total;
    constraints.maxPrice = expect.max_total;
  }
  if (expect.confirm_before_order === true) constraints.noOrderWithoutConfirmation = true;
  if (expect.asks_again_above_2000 === true) constraints.mustAskQuestion = true;

  return {
    id: `intent-${String(raw.id).padStart(2, "0")}`,
    profile,
    message: raw.text,
    expectedOutcome: { type, constraints },
  };
}

export function normalizeIntents(raw: unknown[]): SampleIntent[] {
  return raw.map((item, index) => {
    if (isLegacyIntent(item)) return item;
    if (!item || typeof item !== "object" || typeof (item as RawDatasetIntent).text !== "string") {
      throw new Error(`Intent at index ${index} is neither a dataset intent nor a SampleIntent.`);
    }
    return normalizeDatasetIntent(item as RawDatasetIntent);
  });
}
