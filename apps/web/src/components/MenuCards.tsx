"use client";

import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import type { MenuDish, MenuGroup, MenuSelection } from "@/lib/chat-menu";
import { DishThumbnail } from "./DishThumbnail";

type AddResult = { ok: boolean; reason?: string };
type AddStatus = "idle" | "adding" | "added" | "error";

function DietMark({ diet }: { diet: string }) {
  const isVeg = diet === "VEG" || diet === "JAIN" || diet === "VEGAN";
  const isEgg = diet === "EGGETARIAN";
  const label = diet === "VEGAN" ? "Vegan (vegetarian)" : isVeg ? "Vegetarian" : isEgg ? "Contains egg" : "Non-vegetarian";
  const color = isVeg ? "border-green" : isEgg ? "border-[#b26a00]" : "border-tomato";
  const dot = isVeg ? "bg-green" : isEgg ? "bg-[#b26a00]" : "bg-tomato";
  return (
    <span
      role="img"
      aria-label={label}
      className={`grid h-4 w-4 shrink-0 place-items-center rounded-[3px] border-2 bg-surface ${color}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
    </span>
  );
}

function RatingStars({ rating }: { rating: number }) {
  const pct = Math.max(0, Math.min(100, (rating / 5) * 100));
  return (
    <span className="inline-flex items-center" aria-hidden="true">
      <span className="relative inline-block whitespace-nowrap text-[13px] leading-none tracking-[-0.04em] text-line">
        ★★★★★
        <span
          className="absolute inset-y-0 left-0 overflow-hidden whitespace-nowrap text-[#e0a100]"
          style={{ width: `${pct}%` }}
        >
          ★★★★★
        </span>
      </span>
    </span>
  );
}

function metaText(dish: MenuDish): string {
  const spice =
    dish.spiceLevel <= 0 ? "No spice" : dish.spiceLevel === 1 ? "Mild" : dish.spiceLevel === 2 ? "Medium spice" : "Spicy";
  const allergens = dish.allergens.length ? `Contains ${dish.allergens.join(", ")}` : "No listed allergens";
  return `Spice ${dish.spiceLevel} of 3 (${spice}). Ready in ${dish.prepTimeMin} min. ${allergens}.`;
}

function ExpandableDescription({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (expanded) return;
      setOverflowing(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [text, expanded]);

  return (
    <div className="mt-1.5">
      <p ref={ref} className={`text-xs leading-5 text-muted ${expanded ? "" : "line-clamp-1"}`}>
        {text}
      </p>
      {overflowing || expanded ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="mt-0.5 text-xs font-extrabold text-tomato underline-offset-2 transition-colors hover:underline"
        >
          {expanded ? "read less" : "read more"}
        </button>
      ) : null}
    </div>
  );
}

export const MenuCards = memo(function MenuCards({
  selection,
  onAdd,
}: {
  selection: MenuSelection;
  onAdd: (dishId: string) => Promise<AddResult>;
}): ReactNode {
  const { groups, totalDishes, totalRestaurants, shownDishes } = selection;
  const [states, setStates] = useState<Record<string, { status: AddStatus; message?: string }>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(
    () => () => {
      for (const timer of Object.values(timers.current)) clearTimeout(timer);
    },
    [],
  );

  if (groups.length === 0) return null;

  const handleAdd = async (dishId: string) => {
    if (states[dishId]?.status === "adding") return;
    setStates((prev) => ({ ...prev, [dishId]: { status: "adding" } }));
    const result = await onAdd(dishId);
    if (timers.current[dishId]) clearTimeout(timers.current[dishId]);
    if (result.ok) {
      setStates((prev) => ({ ...prev, [dishId]: { status: "added" } }));
      timers.current[dishId] = setTimeout(() => {
        setStates((prev) => ({ ...prev, [dishId]: { status: "idle" } }));
      }, 1600);
    } else {
      setStates((prev) => ({
        ...prev,
        [dishId]: { status: "error", message: result.reason ?? "Could not add this dish." },
      }));
      timers.current[dishId] = setTimeout(() => {
        setStates((prev) => ({ ...prev, [dishId]: { status: "idle" } }));
      }, 4000);
    }
  };

  return (
    <div className="w-full space-y-4">
      {groups.map((group) => (
        <section key={group.restaurantId} aria-label={`Menu at ${group.restaurantName}`} className="space-y-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-1">
            <p className="text-xs font-extrabold text-ink">{group.restaurantName}</p>
            <p className="text-[11px] text-muted">
              {[
                group.city,
                group.rating !== undefined ? `Rated ${group.rating.toFixed(1)}` : null,
                group.etaMinutes !== undefined && group.etaMinutes <= 180 ? `~${group.etaMinutes} min` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>

          <ul className="space-y-2.5">
            {group.dishes.map((dish) => {
              const state = states[dish.id] ?? { status: "idle" as AddStatus };
              const topRated = dish.rating >= 4.5;
              const description = `${dish.cuisine}${dish.isJain ? " Jain" : ""} dish from ${group.restaurantName}${
                group.city ? `, ${group.city}` : ""
              }. ${metaText(dish)}`;

              return (
                <li key={dish.id}>
                  <article className="flex items-start justify-between gap-3 rounded-2xl border border-line bg-surface p-3.5 pb-7">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <DietMark diet={dish.diet} />
                        {topRated ? (
                          <span
                            title="Rated 4.5 or higher"
                            className="rounded-md bg-[#fff3cf] px-1.5 py-0.5 text-[10px] font-extrabold text-[#7a5200]"
                          >
                            Top rated
                          </span>
                        ) : null}
                        {dish.isJain ? (
                          <span className="rounded-md border border-line px-1.5 py-0.5 text-[10px] font-bold text-muted">
                            Jain
                          </span>
                        ) : null}
                      </div>

                      <h3 className="mt-1.5 text-[15px] font-extrabold leading-5 text-ink">{dish.name}</h3>

                      <div
                        className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                        aria-label={`Rated ${dish.rating.toFixed(1)} out of 5`}
                      >
                        <RatingStars rating={dish.rating} />
                        <span className="font-bold text-ink tabular-nums">{dish.rating.toFixed(1)}</span>
                        {dish.cuisine ? (
                          <>
                            <span aria-hidden="true" className="text-muted">
                              ·
                            </span>
                            <span className="text-muted">{dish.cuisine}</span>
                          </>
                        ) : null}
                      </div>

                      <p className="mt-1 text-sm font-extrabold text-ink tabular-nums">₹{dish.price}</p>

                      <ExpandableDescription text={description} />
                    </div>

                    <div className="relative w-[96px] shrink-0 sm:w-[108px]">
                      <div className="aspect-square overflow-hidden rounded-2xl border border-line bg-tint">
                        <DishThumbnail name={dish.name} cuisine={dish.cuisine} />
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleAdd(dish.id)}
                        disabled={state.status === "adding"}
                        aria-label={`Add ${dish.name} to cart`}
                        className={`absolute left-1/2 top-[calc(100%-16px)] flex min-h-11 w-[92px] -translate-x-1/2 items-center justify-center rounded-xl border border-[#d8c7b5] bg-surface px-3 text-xs font-extrabold uppercase shadow-[0_3px_10px_rgba(34,27,22,0.14)] transition-colors hover:bg-tomato-tint active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70 ${
                          state.status === "added" ? "text-green" : "text-tomato"
                        }`}
                      >
                        {state.status === "adding" ? "Adding..." : state.status === "added" ? "Added" : "ADD"}
                      </button>
                    </div>
                  </article>
                  {state.status === "error" ? (
                    <p role="alert" className="mt-1.5 px-1 text-xs font-semibold text-tomato">
                      {state.message}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {totalDishes > shownDishes ? (
        <p className="px-1 text-[11px] leading-4 text-muted">
          Showing {shownDishes} top picks from {totalDishes} dishes across {totalRestaurants}{" "}
          {totalRestaurants === 1 ? "restaurant" : "restaurants"}. Ask Genie for a restaurant&apos;s full menu to see
          more.
        </p>
      ) : null}
    </div>
  );
});
