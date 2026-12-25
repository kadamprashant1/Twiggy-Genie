"use client";

import Link from "next/link";
import { memo, useCallback, useEffect, useState } from "react";
import { DietMark } from "./DietMark";

type CartItem = {
  cartItemId: string;
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  diet: "VEG" | "JAIN" | "VEGAN" | "EGGETARIAN" | "NONVEG";
  isJain: boolean;
  restaurantId: string;
  restaurantName: string;
};

type CartRestaurant = { id: string; name: string; isOpen: boolean; city: string };

type Cart = {
  cartId: string | null;
  restaurant: CartRestaurant | null;
  restaurants: CartRestaurant[];
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  budget: number;
  remainingBudget: number;
  empty: boolean;
};

export const CartPanel = memo(function CartPanel({
  token,
  refreshKey,
}: {
  token: string | null;
  refreshKey: number;
}) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

  const refresh = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${apiUrl}/cart`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Cart request failed (${response.status})`);
      setCart((await response.json()) as Cart);
      setActionError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load cart");
    } finally {
      setLoading(false);
    }
  }, [apiUrl, token]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  const removeItem = useCallback(
    async (cartItemId: string) => {
      if (!token) return;
      setRemovingId(cartItemId);
      setActionError("");
      try {
        const response = await fetch(`${apiUrl}/cart/items/${encodeURIComponent(cartItemId)}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = (await response.json().catch(() => ({}))) as Partial<Cart> & {
          error?: string;
          message?: string;
        };
        if (!response.ok) {
          throw new Error(data.message ?? data.error ?? `Could not remove item (${response.status})`);
        }
        setCart(data as Cart);
        window.dispatchEvent(new Event("twiggy-cart-changed"));
      } catch (err) {
        setActionError(err instanceof Error ? err.message : "Could not remove item.");
      } finally {
        setRemovingId(null);
      }
    },
    [apiUrl, token],
  );

  const itemCountLabel = cart
    ? cart.itemCount > 0
      ? `${cart.itemCount} ${cart.itemCount === 1 ? "item" : "items"}`
      : "No items yet"
    : "Updating...";

  return (
    <aside
      aria-label="Your cart"
      className="flex min-h-0 w-full flex-1 flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-card"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight">Your cart</h2>
          <p className="mt-1 text-xs font-semibold text-muted">{itemCountLabel}</p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading || !token}
          className="min-h-11 rounded-full border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint disabled:cursor-not-allowed disabled:opacity-60"
        >
          Refresh
        </button>
      </div>

      {cart && cart.restaurants.length > 0 ? (
        cart.restaurants.length === 1 ? (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-tint px-5 py-2.5 text-sm">
            <span className="truncate font-bold text-ink">{cart.restaurants[0]!.name}</span>
            <span
              className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold ${
                cart.restaurants[0]!.isOpen ? "bg-green-tint text-green" : "bg-tomato-tint text-tomato"
              }`}
            >
              {cart.restaurants[0]!.isOpen ? "Open" : "Closed"}
            </span>
          </div>
        ) : (
          <div className="shrink-0 border-b border-line bg-tint px-5 py-2.5">
            <p className="text-xs font-extrabold text-ink">{cart.restaurants.length} restaurants in this cart</p>
            <p className="mt-0.5 text-[11px] leading-4 text-muted">
              {cart.restaurants
                .map((restaurant) => `${restaurant.name}${restaurant.isOpen ? "" : " (closed)"}`)
                .join(" · ")}
            </p>
          </div>
        )
      ) : null}

      <div aria-live="polite" className="flex min-h-52 flex-1 flex-col overflow-y-auto px-5 py-4">
        {error ? (
          <p
            role="alert"
            className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
          >
            {error}
          </p>
        ) : !cart ? (
          <p className="m-auto text-sm font-semibold text-muted">
            {loading ? "Loading your cart..." : "No cart yet."}
          </p>
        ) : cart.items.length === 0 ? (
          <div className="m-auto w-full rounded-3xl bg-tint p-6 text-center">
            <p className="text-base font-extrabold text-ink">Your cart is empty</p>
            <p className="mt-2 text-sm leading-6 text-muted">
              Ask Genie for a dish and your picks will show up here.
            </p>
          </div>
        ) : (
          <div className="w-full">
            {actionError ? (
              <p
                role="alert"
                className="mb-3 rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
              >
                {actionError}
              </p>
            ) : null}
            <div className="w-full space-y-3">
              {(() => {
                const groups = new Map<string, { name: string; items: CartItem[] }>();
                for (const item of cart.items) {
                  const existing = groups.get(item.restaurantId);
                  if (existing) existing.items.push(item);
                  else groups.set(item.restaurantId, { name: item.restaurantName, items: [item] });
                }
                const multi = groups.size > 1;
                return [...groups.entries()].map(([restaurantId, group]) => (
                  <div key={restaurantId}>
                    {multi ? (
                      <p className="mb-1.5 truncate text-[11px] font-extrabold text-muted">{group.name}</p>
                    ) : null}
                    <ul className="w-full">
                      {group.items.map((item) => {
                        const isRemoving = removingId === item.cartItemId;
                        return (
                          <li
                            key={item.cartItemId}
                            className="flex items-start gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0"
                          >
                            <span className="mt-0.5 shrink-0">
                              <DietMark diet={item.diet} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold leading-5 text-ink">{item.name}</p>
                              <p className="mt-0.5 text-xs text-muted tabular-nums">
                                Qty {item.quantity} × ₹{item.unitPrice}
                              </p>
                            </div>
                            <div className="flex shrink-0 flex-col items-end gap-1">
                              <p className="text-sm font-bold tabular-nums text-ink">₹{item.lineTotal}</p>
                              <button
                                type="button"
                                onClick={() => void removeItem(item.cartItemId)}
                                disabled={removingId !== null || loading}
                                aria-label={`Remove ${item.name} from cart`}
                                className="min-h-11 rounded-full border border-line bg-app px-3 py-1.5 text-xs font-bold text-tomato transition-colors hover:bg-tomato-tint disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isRemoving ? "Removing..." : "Remove"}
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ));
              })()}
            </div>
          </div>
        )}
      </div>

      {cart && cart.items.length > 0 ? (
        <div className="shrink-0 border-t border-line bg-tint px-5 pt-4 pb-5">
          <p className="text-sm font-extrabold text-ink">Bill details</p>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between gap-3 text-muted">
              <dt>Subtotal</dt>
              <dd className="tabular-nums">₹{cart.subtotal}</dd>
            </div>
            <div className="flex justify-between gap-3 text-muted">
              <dt>Delivery ETA</dt>
              <dd>Set at preview</dd>
            </div>
            <div className="flex justify-between gap-3 text-muted">
              <dt>Budget</dt>
              <dd className="tabular-nums">₹{cart.budget}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 border-t border-line pt-3 text-base font-extrabold text-ink">
              <dt>Total</dt>
              <dd className="text-2xl tracking-tight tabular-nums">₹{cart.subtotal}</dd>
            </div>
          </dl>
          <Link
            href="/order"
            className="button-link g2-control mt-4 flex w-full items-center justify-center bg-tomato px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.99]"
          >
            Order Now
          </Link>
          <p className="mt-2 text-center text-xs text-muted">Review the total and confirm on the next page.</p>
        </div>
      ) : null}
    </aside>
  );
});
