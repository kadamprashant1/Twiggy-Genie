"use client";

import { FormEvent, useEffect, useState } from "react";
import {
  ALLERGEN_SUGGESTIONS,
  CITY_OPTIONS,
  DIET_INPUT_TO_ENUM,
  parseAllergens,
  type AuthUser,
} from "@/lib/auth";

const fieldClass =
  "w-full rounded-2xl border border-field bg-app px-3.5 py-2.5 text-sm text-ink placeholder:text-muted";

export function ProfileDialog({
  token,
  user,
  variant = "profile",
  onClose,
  onUpdated,
}: {
  token: string;
  user: AuthUser;
  variant?: "profile" | "settings";
  onClose: () => void;
  onUpdated: (user: AuthUser) => void;
}) {
  const [name, setName] = useState(user.name ?? "");
  const [address, setAddress] = useState(user.address ?? "");
  const [city, setCity] = useState(user.city);
  const [diet, setDiet] = useState(user.diet.toLowerCase());
  const [allergens, setAllergens] = useState(user.allergens.join(", "));
  const [budget, setBudget] = useState(String(user.budget));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

  useEffect(() => {
    const id = variant === "settings" ? "profile-city" : "profile-name";
    const field = document.getElementById(id);
    if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement) field.focus();
  }, [variant]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape" && !saving) onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setError("");

    const nextAllergens = parseAllergens(allergens);
    const nextBudget = Number(budget);
    if (!Number.isInteger(nextBudget) || nextBudget < 50 || nextBudget > 100000) {
      setError("Budget must be a whole number between ₹50 and ₹100000.");
      return;
    }

    const updates: Record<string, unknown> = {};
    if (name.trim() && name.trim() !== (user.name ?? "")) updates.name = name.trim();
    if (address.trim() && address.trim() !== (user.address ?? "")) updates.address = address.trim();
    if (city !== user.city) updates.city = city;
    const nextDietEnum = DIET_INPUT_TO_ENUM[diet] ?? user.diet;
    if (nextDietEnum !== user.diet) updates.diet = diet;
    if (JSON.stringify([...nextAllergens].sort()) !== JSON.stringify([...user.allergens].sort())) {
      updates.allergens = nextAllergens;
    }
    if (nextBudget !== user.budget) updates.budget = nextBudget;

    if (Object.keys(updates).length === 0) {
      setError("No changes to save.");
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(`${apiUrl}/api/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(updates),
      });
      const data = (await response.json().catch(() => ({}))) as Partial<AuthUser> & {
        message?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.message ?? data.error ?? `Could not update profile (${response.status})`);
      }
      onUpdated(data as AuthUser);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 px-4 py-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-title"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-line bg-surface p-5 shadow-card sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="profile-title" className="text-2xl font-extrabold tracking-tight text-ink">
              {variant === "settings" ? "Settings" : "Your profile"}
            </h2>
            <p className="mt-1 text-sm leading-6 text-muted">
              {variant === "settings"
                ? "Update your city, diet, allergens and budget. Changes apply to future orders."
                : "Changes apply to your account and are used by Genie for future orders."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="min-h-11 shrink-0 rounded-full border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint disabled:cursor-not-allowed disabled:opacity-70"
          >
            Close
          </button>
        </div>

        <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
          <div>
            <p className="text-xs font-bold uppercase tracking-wide text-muted">Email</p>
            <p className="mt-1 text-sm font-semibold text-ink">{user.email ?? "Demo account"}</p>
          </div>

          <div>
            <label htmlFor="profile-name" className="mb-1.5 block text-sm font-bold text-ink">
              Name
            </label>
            <input
              id="profile-name"
              type="text"
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="What should we call you?"
              className={fieldClass}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-city" className="mb-1.5 block text-sm font-bold text-ink">
                City
              </label>
              <select
                id="profile-city"
                value={city}
                onChange={(event) => setCity(event.target.value)}
                className={fieldClass}
              >
                {!CITY_OPTIONS.includes(city as (typeof CITY_OPTIONS)[number]) ? (
                  <option value={city}>{city}</option>
                ) : null}
                {CITY_OPTIONS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="profile-diet" className="mb-1.5 block text-sm font-bold text-ink">
                Diet
              </label>
              <select
                id="profile-diet"
                value={diet}
                onChange={(event) => setDiet(event.target.value)}
                className={fieldClass}
              >
                <option value="veg">Vegetarian</option>
                <option value="jain">Jain</option>
                <option value="vegan">Vegan</option>
                <option value="eggetarian">Eggetarian</option>
                <option value="nonveg">Non-veg</option>
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="profile-budget" className="mb-1.5 block text-sm font-bold text-ink">
                Budget (₹)
              </label>
              <input
                id="profile-budget"
                type="number"
                inputMode="numeric"
                min={50}
                max={100000}
                step={50}
                value={budget}
                onChange={(event) => setBudget(event.target.value)}
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="profile-allergens" className="mb-1.5 block text-sm font-bold text-ink">
                Allergens
              </label>
              <input
                id="profile-allergens"
                type="text"
                value={allergens}
                onChange={(event) => setAllergens(event.target.value)}
                placeholder="peanut, dairy"
                className={fieldClass}
              />
            </div>
          </div>
          <p className="-mt-2 text-xs leading-5 text-muted">
            Separate allergens with commas. Common tags: {ALLERGEN_SUGGESTIONS.join(", ")}.
          </p>

          <div>
            <label htmlFor="profile-address" className="mb-1.5 block text-sm font-bold text-ink">
              Delivery address
            </label>
            <input
              id="profile-address"
              type="text"
              autoComplete="street-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="House, street, area"
              className={fieldClass}
            />
          </div>

          {error ? (
            <p
              role="alert"
              className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
            >
              {error}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="min-h-11 rounded-full border border-line bg-app px-5 py-2 text-sm font-bold text-ink transition-colors hover:bg-tint disabled:cursor-not-allowed disabled:opacity-70"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-11 rounded-full bg-tomato px-6 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-70"
            >
              {saving ? "Saving..." : "Save changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
