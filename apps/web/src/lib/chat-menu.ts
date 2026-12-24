import { getToolName, isToolUIPart, type UIMessage } from "ai/ui";

export interface MenuDish {
  id: string;
  restaurantId: string;
  name: string;
  cuisine: string;
  diet: string;
  isJain: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepTimeMin: number;
  rating: number;
}

export interface MenuGroup {
  restaurantId: string;
  restaurantName: string;
  city?: string;
  etaMinutes?: number;
  rating?: number;
  dishes: MenuDish[];
}

export interface MenuSelection {
  groups: MenuGroup[];
  totalDishes: number;
  totalRestaurants: number;
  shownDishes: number;
}

export const EMPTY_MENU_SELECTION: MenuSelection = {
  groups: [],
  totalDishes: 0,
  totalRestaurants: 0,
  shownDishes: 0,
};

const MAX_SHOWN_DISHES = 8;

const STOP_WORDS = new Set([
  "about",
  "all",
  "and",
  "any",
  "are",
  "available",
  "best",
  "budget",
  "can",
  "cheap",
  "cost",
  "deliver",
  "dish",
  "dishes",
  "eat",
  "food",
  "for",
  "from",
  "get",
  "give",
  "good",
  "have",
  "i",
  "in",
  "is",
  "less",
  "list",
  "looking",
  "max",
  "maximum",
  "me",
  "menu",
  "money",
  "my",
  "near",
  "need",
  "nonveg",
  "only",
  "option",
  "options",
  "or",
  "order",
  "please",
  "price",
  "prices",
  "recommend",
  "restaurant",
  "restaurants",
  "rupee",
  "rupees",
  "rs",
  "show",
  "some",
  "suggest",
  "than",
  "the",
  "to",
  "under",
  "vegan",
  "veg",
  "vegetarian",
  "want",
  "we",
  "what",
  "with",
  "without",
  "you",
  "below",
  "over",
  "above",
  "less",
  "more",
  "nearby",
  "around",
  "today",
  "now",
  "quick",
  "quickly",
  "best",
  "top",
  "mumbai",
  "bengaluru",
  "bangalore",
  "delhi",
  "newdelhi",
  "pune",
  "hyderabad",
  "chennai",
  "kolkata",
  "gurgaon",
  "gurugram",
  "noida",
  "ahmedabad",
  "jaipur",
  "india",
  "indian",
]);

const SYNONYMS: Record<string, string[]> = {
  rice: ["rice", "biryani", "pulao", "chawal", "pongal", "sambar", "fried rice"],
  snack: ["snack", "samosa", "vada", "pakora", "chaat", "roll", "momo", "sandwich", "fries", "starter"],
  dessert: ["dessert", "sweet", "gulab", "jalebi", "kheer", "halwa", "ice cream", "brownie", "cake"],
  drink: ["drink", "juice", "shake", "lassi", "tea", "coffee", "soda", "smoothie"],
  noodle: ["noodle", "chowmein", "hakka", "manchurian"],
  chinese: ["chinese", "noodle", "manchurian", "chilli", "schezwan", "momo", "fried rice"],
  pizza: ["pizza"],
  burger: ["burger"],
  dosa: ["dosa", "idli", "vada", "uttapam"],
  south: ["dosa", "idli", "vada", "uttapam", "pongal", "sambar", "rasam", "curd rice"],
  north: ["paneer", "naan", "roti", "curry", "dal", "tandoor", "masala", "butter chicken"],
  salad: ["salad", "bowl"],
  wrap: ["wrap", "roll", "shawarma", "falafel"],
  pasta: ["pasta", "spaghetti", "penne"],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function toDish(raw: unknown, fallbackRestaurantId: string): MenuDish | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name);
  if (!id || !name) return null;
  return {
    id,
    restaurantId: asString(raw.restaurantId) ?? fallbackRestaurantId,
    name,
    cuisine: asString(raw.cuisine) ?? "",
    diet: asString(raw.diet) ?? "VEG",
    isJain: raw.isJain === true,
    spiceLevel: asNumber(raw.spiceLevel) ?? 0,
    allergens: Array.isArray(raw.allergens) ? raw.allergens.filter((a): a is string => typeof a === "string") : [],
    price: asNumber(raw.price) ?? 0,
    prepTimeMin: asNumber(raw.prepTimeMin) ?? 0,
    rating: asNumber(raw.rating) ?? 0,
  };
}

function unwrapToolOutput(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  // MCP CallToolResult (automatic schemas): structuredContent holds the parsed result.
  if (isRecord(raw.structuredContent)) return raw.structuredContent;
  // Structured output already extracted by the AI SDK.
  if (raw.ok === true || Array.isArray(raw.restaurants) || isRecord(raw.menu)) return raw;
  // Fallback: MCP text content containing JSON.
  if (Array.isArray(raw.content)) {
    for (const item of raw.content) {
      if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
        try {
          const parsed: unknown = JSON.parse(item.text);
          if (isRecord(parsed)) return parsed;
        } catch {
          // Not JSON; ignore.
        }
      }
    }
  }
  return null;
}

function addRestaurantToMap(
  groups: Map<string, MenuGroup>,
  menuRestaurantIds: Set<string>,
  raw: unknown,
  fromMenu: boolean,
) {
  if (!isRecord(raw)) return;
  const restaurantId = asString(raw.id);
  const restaurantName = asString(raw.name);
  if (!restaurantId || !restaurantName) return;
  if (fromMenu) menuRestaurantIds.add(restaurantId);
  const existing = groups.get(restaurantId);
  const group: MenuGroup = existing ?? {
    restaurantId,
    restaurantName,
    city: asString(raw.city),
    etaMinutes: asNumber(raw.etaMinutes),
    rating: asNumber(raw.rating),
    dishes: [],
  };
  if (group.city === undefined) group.city = asString(raw.city);
  if (group.etaMinutes === undefined) group.etaMinutes = asNumber(raw.etaMinutes);
  if (group.rating === undefined) group.rating = asNumber(raw.rating);

  const rawDishes = Array.isArray(raw.dishes) ? raw.dishes : [];
  for (const rawDish of rawDishes) {
    const dish = toDish(rawDish, restaurantId);
    if (dish && !group.dishes.some((d) => d.id === dish.id)) group.dishes.push(dish);
  }
  if (group.dishes.length > 0) groups.set(restaurantId, group);
}

function extractGroups(message: UIMessage): { groups: MenuGroup[]; menuRestaurantIds: Set<string> } {
  const groups = new Map<string, MenuGroup>();
  const menuRestaurantIds = new Set<string>();

  for (const part of message.parts) {
    if (!isToolUIPart(part)) continue;
    const name = getToolName(part);
    const rawOutput =
      isRecord(part) && "output" in part ? (part as unknown as Record<string, unknown>).output : undefined;
    const output = unwrapToolOutput(rawOutput);
    if (!output || output.ok !== true) continue;

    if (name === "get_menu" && isRecord(output.menu)) {
      addRestaurantToMap(groups, menuRestaurantIds, output.menu, true);
    } else if (name === "search_restaurants" && Array.isArray(output.restaurants)) {
      for (const restaurant of output.restaurants) {
        addRestaurantToMap(groups, menuRestaurantIds, restaurant, false);
      }
    }
  }

  return { groups: [...groups.values()], menuRestaurantIds };
}

function extractKeywords(userText?: string): string[] {
  if (!userText) return [];
  const words = userText.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const keys = new Set<string>();
  for (const word of words) {
    if (word.length < 3 || STOP_WORDS.has(word)) continue;
    keys.add(word);
  }
  return [...keys].slice(0, 8);
}

function matchesDish(dish: MenuDish, keywords: string[]): boolean {
  const haystack = `${dish.name} ${dish.cuisine}`.toLowerCase();
  return keywords.some((keyword) => {
    if (haystack.includes(keyword)) return true;
    const synonyms = SYNONYMS[keyword];
    return synonyms ? synonyms.some((synonym) => haystack.includes(synonym)) : false;
  });
}

function selectGroups(
  allGroups: MenuGroup[],
  menuRestaurantIds: Set<string>,
  userText?: string,
): MenuSelection {
  const totalDishes = allGroups.reduce((sum, group) => sum + group.dishes.length, 0);
  const totalRestaurants = allGroups.length;
  if (totalDishes === 0) return EMPTY_MENU_SELECTION;

  const keywords = extractKeywords(userText);
  const filteredGroups = keywords.length
    ? allGroups
        .map((group) => ({ ...group, dishes: group.dishes.filter((dish) => matchesDish(dish, keywords)) }))
        .filter((group) => group.dishes.length > 0)
    : [];
  const pool = filteredGroups.length > 0 ? filteredGroups : allGroups;

  // Prefer an explicit get_menu result, then keep tool order (restaurants are already rating-sorted).
  const ordered = [...pool].sort(
    (a, b) => Number(menuRestaurantIds.has(b.restaurantId)) - Number(menuRestaurantIds.has(a.restaurantId)),
  );
  const sorted = ordered.map((group) => ({
    ...group,
    dishes: [...group.dishes].sort(
      (a, b) => b.rating - a.rating || a.price - b.price || a.name.localeCompare(b.name),
    ),
  }));

  const selected = new Map<string, MenuDish[]>();
  let remaining = MAX_SHOWN_DISHES;
  const perGroupCap = sorted.length === 1 ? MAX_SHOWN_DISHES : 2;

  for (const group of sorted) {
    if (remaining <= 0) break;
    const take = group.dishes.slice(0, Math.min(perGroupCap, remaining));
    if (take.length === 0) continue;
    selected.set(group.restaurantId, take);
    remaining -= take.length;
  }

  // If only a few groups exist, top up from the already-selected groups first.
  if (remaining > 0) {
    for (const group of sorted) {
      if (remaining <= 0) break;
      const chosen = selected.get(group.restaurantId);
      if (!chosen || chosen.length >= group.dishes.length) continue;
      const extra = group.dishes.slice(chosen.length, chosen.length + remaining);
      chosen.push(...extra);
      remaining -= extra.length;
    }
  }

  const selectedGroups = sorted
    .filter((group) => selected.has(group.restaurantId))
    .map((group) => ({ ...group, dishes: selected.get(group.restaurantId) ?? [] }));
  const shownDishes = selectedGroups.reduce((sum, group) => sum + group.dishes.length, 0);

  return { groups: selectedGroups, totalDishes, totalRestaurants, shownDishes };
}

/** Curate a MenuSelection from REST /restaurants search results (used as a fallback when the model skips menu tools). */
export function menuSelectionFromRestaurants(
  restaurants: unknown[],
  userText?: string,
  filters: { jainOnly?: boolean } = {},
): MenuSelection {
  const groups = new Map<string, MenuGroup>();
  const menuRestaurantIds = new Set<string>();
  for (const restaurant of restaurants) addRestaurantToMap(groups, menuRestaurantIds, restaurant, false);
  let all = [...groups.values()];
  if (filters.jainOnly) {
    all = all
      .map((group) => ({ ...group, dishes: group.dishes.filter((dish) => dish.isJain) }))
      .filter((group) => group.dishes.length > 0);
  }
  return selectGroups(all, menuRestaurantIds, userText);
}

const cache = new WeakMap<object, { queryKey: string; selection: MenuSelection }>();

/** Extracts and curates dish cards from search_restaurants / get_menu tool outputs in one assistant message. */
export function getMenuSelectionForMessage(message: UIMessage, userText?: string): MenuSelection {
  if (message.role !== "assistant") return EMPTY_MENU_SELECTION;
  const parts = message.parts;
  const queryKey = userText ?? "";
  const cached = cache.get(parts);
  if (cached && cached.queryKey === queryKey) return cached.selection;

  const { groups, menuRestaurantIds } = extractGroups(message);
  const selection = selectGroups(groups, menuRestaurantIds, userText);
  cache.set(parts, { queryKey, selection });
  return selection;
}
