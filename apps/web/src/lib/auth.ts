export type AuthUser = {
  id: string;
  email: string | null;
  name: string | null;
  address: string | null;
  city: string;
  lat?: number | null;
  lng?: number | null;
  diet: "VEG" | "JAIN" | "VEGAN" | "EGGETARIAN" | "NONVEG";
  allergens: string[];
  budget: number;
  isEvalUser: boolean;
  createdAt?: string;
};

export const CITY_OPTIONS = [
  "Mumbai",
  "Delhi",
  "Bengaluru",
  "Hyderabad",
  "Chennai",
  "Kolkata",
  "Pune",
  "Ahmedabad",
  "Jaipur",
  "Lucknow",
] as const;

export const DIET_LABELS: Record<AuthUser["diet"], string> = {
  VEG: "Vegetarian",
  JAIN: "Jain",
  VEGAN: "Vegan",
  EGGETARIAN: "Eggetarian",
  NONVEG: "Non-veg",
};

export const DIET_INPUT_TO_ENUM: Record<string, AuthUser["diet"]> = {
  veg: "VEG",
  jain: "JAIN",
  vegan: "VEGAN",
  eggetarian: "EGGETARIAN",
  nonveg: "NONVEG",
};

export const ALLERGEN_SUGGESTIONS = [
  "peanut",
  "dairy",
  "gluten",
  "egg",
  "tree-nuts",
  "fish",
  "shellfish",
  "sesame",
  "soy",
  "honey",
  "gelatin",
] as const;

export function parseAllergens(value: string): string[] {
  return [
    ...new Set(
      value
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item.length > 0),
    ),
  ];
}

export function formatProfileTags(user: AuthUser): string[] {
  const tags = [
    user.city,
    DIET_LABELS[user.diet] ?? user.diet,
    user.allergens.length > 0 ? `No ${user.allergens.join(", ")}` : null,
    `Budget ₹${user.budget}`,
  ];
  return tags.filter((tag): tag is string => Boolean(tag));
}

export function formatProfileLabel(user: AuthUser): string {
  return formatProfileTags(user).join(" · ");
}
