// Time-of-day and optional weather meal suggestions for the welcome panel.
// Suggestions only fill the composer; all ordering guardrails still apply when submitted.

export type MealSlot = "breakfast" | "lunch" | "snack" | "dinner" | "late-night";
export type WeatherKind = "hot" | "cold" | "rain" | "pleasant";

export interface WeatherInfo {
  kind: WeatherKind;
  temperatureC: number;
  code: number;
}

export interface SuggestionProfile {
  diet: "VEG" | "JAIN" | "VEGAN" | "EGGETARIAN" | "NONVEG";
  allergens: string[];
  budget: number;
}

export interface MealSuggestions {
  heading: string;
  picks: string[];
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: "peanut",
  peanuts: "peanut",
  dairy: "dairy",
  milk: "dairy",
  paneer: "dairy",
  cheese: "dairy",
  gluten: "gluten",
  wheat: "gluten",
  egg: "egg",
  eggs: "egg",
  soy: "soy",
  soya: "soy",
  shellfish: "shellfish",
  fish: "fish",
  "tree-nut": "tree-nuts",
  "tree-nuts": "tree-nuts",
  "tree nut": "tree-nuts",
  "tree nuts": "tree-nuts",
  nuts: "tree-nuts",
  almond: "tree-nuts",
  almonds: "tree-nuts",
};

interface Idea {
  template: string;
  tags?: string[];
  onlyDiet?: SuggestionProfile["diet"];
}

function normaliseAllergens(allergens: string[]): Set<string> {
  return new Set(
    allergens
      .map((item) => item.trim().toLowerCase().replace(/_/g, "-"))
      .map((item) => ALLERGEN_ALIASES[item] ?? item)
      .filter(Boolean),
  );
}

function dietPrefix(diet: SuggestionProfile["diet"]): string {
  if (diet === "VEG") return "Veg";
  if (diet === "JAIN") return "Jain";
  if (diet === "VEGAN") return "Vegan";
  if (diet === "EGGETARIAN") return "Veg or egg";
  return "";
}

export function timeSlotForHour(hour: number): MealSlot {
  const h = ((Math.trunc(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 11) return "breakfast";
  if (h >= 11 && h < 15) return "lunch";
  if (h >= 15 && h < 18) return "snack";
  if (h >= 18 && h < 22) return "dinner";
  return "late-night";
}

/** Current hour in the app's local ordering timezone (Asia/Kolkata). */
export function istHour(date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const hourPart = Number(parts.find((part) => part.type === "hour")?.value);
    return Number.isFinite(hourPart) ? hourPart % 24 : date.getHours();
  } catch {
    return date.getHours();
  }
}

/** Classify WMO weather codes plus temperature into a small suggestion bucket. */
export function classifyWeather(temperatureC: number, weatherCode: number): WeatherKind {
  const snow = (weatherCode >= 71 && weatherCode <= 77) || weatherCode === 85 || weatherCode === 86;
  const rain =
    (weatherCode >= 51 && weatherCode <= 67) ||
    (weatherCode >= 80 && weatherCode <= 82) ||
    (weatherCode >= 95 && weatherCode <= 99);
  if (snow || temperatureC <= 15) return "cold";
  if (rain) return "rain";
  if (temperatureC >= 32) return "hot";
  return "pleasant";
}

/** Fetch current weather for the user's saved city coordinates. Returns null on any failure. */
export async function fetchWeather(
  lat: number,
  lng: number,
  signal?: AbortSignal,
): Promise<WeatherInfo | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  try {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", lat.toFixed(2));
    url.searchParams.set("longitude", lng.toFixed(2));
    url.searchParams.set("current", "temperature_2m,weather_code");
    url.searchParams.set("timezone", "auto");
    const response = await fetch(url.toString(), { signal, cache: "no-store" });
    if (!response.ok) return null;
    const data = (await response.json()) as {
      current?: { temperature_2m?: unknown; weather_code?: unknown };
    };
    const temperatureC = data.current?.temperature_2m;
    const code = data.current?.weather_code;
    if (typeof temperatureC !== "number" || typeof code !== "number") return null;
    return { kind: classifyWeather(temperatureC, code), temperatureC, code };
  } catch {
    return null;
  }
}

const SLOT_IDEAS: Record<MealSlot, Idea[]> = {
  breakfast: [
    { template: "{diet}South Indian breakfast under {cap}" },
    { template: "{diet}dosa or idli breakfast under {cap}" },
    { template: "{diet}light breakfast under {cap}" },
    { template: "Egg breakfast under {cap}", tags: ["egg"], onlyDiet: "EGGETARIAN" },
  ],
  lunch: [
    { template: "{diet}lunch under {cap}" },
    { template: "{diet}biryani lunch under {cap}" },
    { template: "{diet}South Indian lunch under {cap}" },
    { template: "{diet}light lunch under {cap}" },
  ],
  snack: [
    { template: "{diet}evening snack under {cap}" },
    { template: "{diet}street food snack under {cap}" },
    { template: "{diet}sweet treat under {cap}", tags: ["dairy"] },
    { template: "{diet}chai and snack under {cap}", tags: ["dairy"] },
  ],
  dinner: [
    { template: "{diet}dinner under {cap}" },
    { template: "{diet}North Indian dinner under {cap}" },
    { template: "{diet}biryani dinner under {cap}" },
    { template: "{diet}light dinner under {cap}" },
    { template: "Chicken or mutton meal under {cap}", onlyDiet: "NONVEG" },
  ],
  "late-night": [
    { template: "{diet}late-night snack under {cap}" },
    { template: "{diet}quick noodles under {cap}", tags: ["gluten", "soy"] },
    { template: "{diet}light late-night meal under {cap}" },
    { template: "{diet}something warm under {cap}" },
  ],
};

const WEATHER_IDEAS: Record<WeatherKind, Idea[]> = {
  hot: [
    { template: "{diet}cool and light meal under {cap}" },
    { template: "{diet}light salad under {cap}" },
    { template: "{diet}cold coffee or shake under {cap}", tags: ["dairy"] },
  ],
  rain: [
    { template: "{diet}hot soup under {cap}" },
    { template: "{diet}warm curry with rice under {cap}" },
    { template: "{diet}crispy snack with chai under {cap}", tags: ["dairy"] },
  ],
  cold: [
    { template: "{diet}warm soup under {cap}" },
    { template: "{diet}hot North Indian meal under {cap}" },
    { template: "{diet}chai and snack under {cap}", tags: ["dairy"] },
  ],
  pleasant: [
    { template: "{diet}popular meal under {cap}" },
    { template: "{diet}something tasty under {cap}" },
  ],
};

function priceCapPhrase(budget: number, slot: MealSlot): string {
  const slotTarget: Record<MealSlot, number> = {
    breakfast: 300,
    lunch: 350,
    snack: 200,
    dinner: 450,
    "late-night": 250,
  };
  const safeBudget = Number.isFinite(budget) ? Math.max(0, Math.trunc(budget)) : 0;
  if (safeBudget < 100) return "within my budget";
  return `₹${Math.min(safeBudget, slotTarget[slot])}`;
}

function renderIdea(idea: Idea, profile: SuggestionProfile, slot: MealSlot): string {
  const prefix = dietPrefix(profile.diet);
  const rendered = idea.template
    .replace("{diet}", prefix ? `${prefix} ` : "")
    .replace("{cap}", priceCapPhrase(profile.budget, slot))
    .replace(/\s+/g, " ")
    .trim();
  return rendered ? rendered.charAt(0).toUpperCase() + rendered.slice(1) : rendered;
}

function ideaAllowed(idea: Idea, profile: SuggestionProfile, allergens: Set<string>): boolean {
  if (idea.onlyDiet && idea.onlyDiet !== profile.diet) return false;
  if (idea.tags?.some((tag) => allergens.has(tag))) return false;
  if (profile.diet === "JAIN" && /\begg\b|\bchicken\b|\bmutton\b|\bfish\b/i.test(idea.template)) return false;
  if ((profile.diet === "VEG" || profile.diet === "VEGAN") && /\begg\b|\bchicken\b|\bmutton\b|\bfish\b/i.test(idea.template)) return false;
  return true;
}

/** Build three meal prompts from the current time slot and, when available, local weather. */
export function buildMealSuggestions(
  profile: SuggestionProfile,
  slot: MealSlot,
  weather: WeatherInfo | null = null,
): MealSuggestions {
  const allergens = normaliseAllergens(profile.allergens ?? []);
  const weatherIdeas =
    weather && weather.kind !== "pleasant" ? WEATHER_IDEAS[weather.kind] : [];
  const slotIdeas = SLOT_IDEAS[slot];
  // One weather-aware pick first, then time-of-day picks, so weather adds context
  // without replacing breakfast, lunch or dinner judgement. Pleasant weather stays
  // on the normal time-of-day list instead of generic filler.
  const candidates: Idea[] = weatherIdeas.length
    ? [weatherIdeas[0], ...slotIdeas, ...weatherIdeas.slice(1)]
    : slotIdeas;
  const picks: string[] = [];
  for (const idea of candidates) {
    if (!ideaAllowed(idea, profile, allergens)) continue;
    const prompt = renderIdea(idea, profile, slot);
    if (prompt && !picks.includes(prompt)) picks.push(prompt);
    if (picks.length === 3) break;
  }
  if (picks.length < 3) {
    const prefix = dietPrefix(profile.diet);
    const cap = priceCapPhrase(profile.budget, slot);
    for (const fallback of [
      `${prefix ? `${prefix} ` : ""}meal under ${cap}`,
      `${prefix ? `${prefix} ` : ""}quick bite under ${cap}`,
      `${prefix ? `${prefix} ` : ""}something tasty within my budget`,
    ]) {
      if (!picks.includes(fallback)) picks.push(fallback);
      if (picks.length === 3) break;
    }
  }

  const slotNames: Record<MealSlot, string> = {
    breakfast: "breakfast",
    lunch: "lunch",
    snack: "evening snack",
    dinner: "dinner",
    "late-night": "late-night",
  };
  const weatherNames: Record<WeatherKind, string> = {
    hot: "Hot-weather",
    cold: "Cool-weather",
    rain: "Rainy-day",
    pleasant: "Pleasant-weather",
  };
  const heading =
    weather && weather.kind !== "pleasant"
      ? `${weatherNames[weather.kind]} ${slotNames[slot]} ideas`
      : `Ideas for ${slotNames[slot]}`;
  return { heading, picks };
}
