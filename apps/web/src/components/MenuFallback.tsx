"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  EMPTY_MENU_SELECTION,
  menuSelectionFromRestaurants,
  type MenuSelection,
} from "@/lib/chat-menu";
import { MenuCards } from "./MenuCards";

const MENU_INTENT =
  /\b(show|see|find|suggest|recommend|list|display|where\s+(?:are|is)|menu|dishes|meal|lunch|dinner|breakfast|snack|food|options)\b/i;
const CITY_NAMES = [
  "Mumbai",
  "Bengaluru",
  "Bangalore",
  "Delhi",
  "Pune",
  "Hyderabad",
  "Chennai",
  "Kolkata",
  "Gurgaon",
  "Gurugram",
  "Noida",
  "Ahmedabad",
  "Jaipur",
];
const REPEAT_REQUEST =
  /\b(where\s+(?:are|is)\s+(?:the\s+)?(?:dishes|cards|menu|options)|show\s+(?:me\s+)?(?:the\s+)?(?:dishes|cards|menu|options)\s+again|see\s+(?:the\s+)?dishes)\b/i;
const CLAIMS_CARDS =
  /\b(?:cards?|dishes|menu)\b[^.\n]{0,60}\b(?:showing|shown|above|below|displayed|available)\b|\b(?:showing|shown|displayed)\b[^.\n]{0,40}\b(?:cards?|dishes|menu)\b/i;

function parseMenuFilters(userText: string): { city?: string; veg: boolean; jain: boolean; maxPrice?: number } | null {
  if (!MENU_INTENT.test(userText)) return null;
  const city = CITY_NAMES.find((name) => new RegExp(`\\b${name}\\b`, "i").test(userText));
  const jain = /\bjain\b/i.test(userText);
  const veg = jain || /\b(veg|vegetarian)\b/i.test(userText);
  const priceMatch = userText.match(
    /(?:under|below|less than|upto|up to|≤|<=|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})/i,
  );
  const maxPrice = priceMatch ? Number(priceMatch[1]) : undefined;
  const dishKeyword =
    /\b(?:rice|biryani|pizza|burger|dosa|idli|noodle|snack|dessert|curry|paneer|soup|salad|wrap|pasta|sandwich|momo|roll)\b/i.test(
      userText,
    );
  if (!city && !jain && !veg && maxPrice === undefined && !dishKeyword) return null;
  return { city, veg, jain, maxPrice };
}

/** True when an assistant reply claims menu cards exist (or the user asks to see them) without any menu tool call this turn. */
export function shouldShowMenuFallback(userText: string | undefined, assistantText: string): boolean {
  if (!userText) return false;
  if (REPEAT_REQUEST.test(userText)) return true;
  if (parseMenuFilters(userText) !== null) return true;
  return CLAIMS_CARDS.test(assistantText);
}

/**
 * Safety net for turns where the model forgets to call search_restaurants/get_menu:
 * repeats the previous cards for "where are the dishes" requests or fetches fresh
 * REST search results from concrete filters (city / veg / Jain / max price).
 */
export function MenuFallback({
  token,
  apiUrl,
  userText,
  previous,
  onAdd,
  onSelection,
}: {
  token: string | null;
  apiUrl: string;
  userText: string;
  previous: MenuSelection;
  onAdd: (dishId: string) => Promise<{ ok: boolean; reason?: string }>;
  onSelection?: (selection: MenuSelection) => void;
}): ReactNode {
  const [selection, setSelection] = useState<MenuSelection>(EMPTY_MENU_SELECTION);
  const onSelectionRef = useRef(onSelection);
  onSelectionRef.current = onSelection;

  useEffect(() => {
    if (!token) return;
    const repeat = REPEAT_REQUEST.test(userText);
    const explicitFilters = parseMenuFilters(userText);

    if (repeat && previous.groups.length > 0) {
      setSelection(previous);
      return;
    }
    // "where are the dishes" with no cached cards: re-fetch the demo profile's default list.
    const filters = explicitFilters ?? (repeat ? { city: "Mumbai", veg: true, jain: false } : null);
    if (!filters) {
      setSelection(previous.groups.length > 0 ? previous : EMPTY_MENU_SELECTION);
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams();
    if (filters.city) params.set("city", filters.city);
    if (filters.veg) params.set("veg", "true");
    if (filters.maxPrice !== undefined) params.set("maxPrice", String(filters.maxPrice));
    params.set("limit", "12");

    fetch(`${apiUrl}/restaurants?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
      .then(async (response) => (response.ok ? ((await response.json()) as unknown) : null))
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data) && data.length > 0) {
          const fresh = menuSelectionFromRestaurants(data, userText, { jainOnly: filters.jain });
          if (fresh.groups.length > 0) {
            setSelection(fresh);
            return;
          }
        }
        if (previous.groups.length > 0) setSelection(previous);
      })
      .catch(() => {
        if (!cancelled && previous.groups.length > 0) setSelection(previous);
      });

    return () => {
      cancelled = true;
    };
  }, [apiUrl, token, userText, previous]);

  useEffect(() => {
    if (selection.groups.length > 0) {
      onSelectionRef.current?.(selection);
      window.dispatchEvent(new Event("twiggy-chat-content"));
      const el = document.querySelector<HTMLElement>("[data-chat-scroll]");
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [selection]);

  if (selection.groups.length === 0) return null;
  return <MenuCards selection={selection} onAdd={onAdd} />;
}
