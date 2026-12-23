"use client";

import { memo, useCallback, useEffect, useState } from "react";

type CartItem = {
  cartItemId: string;
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  diet: "VEG" | "JAIN" | "EGGETARIAN" | "NONVEG";
  isJain: boolean;
};

type Cart = {
  cartId: string | null;
  restaurant: { id: string; name: string; isOpen: boolean; city: string } | null;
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load cart");
    } finally {
      setLoading(false);
    }
  }, [apiUrl, token]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  const itemCountLabel = cart
    ? cart.itemCount > 0
      ? `${cart.itemCount} ${cart.itemCount === 1 ? "item" : "items"}`
      : "No items yet"
    : "Updating...";

  return (
    <aside
      aria-label="Your cart"
      className="flex w-full flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-card lg:w-[360px] lg:shrink-0 lg:self-start"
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

      {cart?.restaurant ? (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-tint px-5 py-2.5 text-sm">
          <span className="truncate font-bold text-ink">{cart.restaurant.name}</span>
          <span
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold ${
              cart.restaurant.isOpen ? "bg-green-tint text-green" : "bg-tomato-tint text-tomato"
            }`}
          >
            {cart.restaurant.isOpen ? "Open" : "Closed"}
          </span>
        </div>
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
          <ul className="w-full">
            {cart.items.map((item) => {
              const isVeg = item.diet !== "NONVEG";
              return (
                <li
                  key={item.cartItemId}
                  className="flex gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0"
                >
                  <span
                    role="img"
                    aria-label={isVeg ? "Vegetarian" : "Non-vegetarian"}
                    className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-[3px] border-2 ${
                      isVeg ? "border-green" : "border-tomato"
                    }`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${isVeg ? "bg-green" : "bg-tomato"}`} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold leading-5 text-ink">{item.name}</p>
                    <p className="mt-0.5 text-xs text-muted tabular-nums">
                      Qty {item.quantity} × ₹{item.unitPrice}
                    </p>
                  </div>
                  <p className="shrink-0 text-sm font-bold tabular-nums text-ink">₹{item.lineTotal}</p>
                </li>
              );
            })}
          </ul>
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
          <p className="mt-3 text-xs text-muted">Ask Genie to preview and confirm your order.</p>
        </div>
      ) : null}
    </aside>
  );
});
