"use client";

import { useCallback, useEffect, useState } from "react";

type CartItem = {
  cartItemId: number;
  dishId: number;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
};

type Cart = {
  items: CartItem[];
  subtotal: number;
  budget: number;
  etaMinutes: number;
};

export function CartPanel({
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

  return (
    <aside className="flex min-h-[260px] w-full flex-col border-t border-stone-200 bg-white lg:h-screen lg:min-h-[420px] lg:w-80 lg:border-l lg:border-t-0">
      <div className="flex items-center justify-between border-b border-stone-200 px-5 py-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-orange-600">Live cart</p>
          <h2 className="mt-1 text-lg font-semibold text-stone-900">Your order</h2>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading || !token}
          className="rounded-full border border-stone-300 px-3 py-1 text-xs font-medium text-stone-600 hover:bg-stone-50 disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4">
        {error ? (
          <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
        ) : !cart ? (
          <p className="text-sm text-stone-500">{loading ? "Loading cart…" : "No cart loaded."}</p>
        ) : cart.items.length === 0 ? (
          <div className="grid h-48 place-items-center text-center">
            <div>
              <div className="mx-auto mb-3 grid size-12 place-items-center rounded-full bg-orange-50 text-xl">🛒</div>
              <p className="text-sm font-medium text-stone-700">Your cart is empty</p>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            {cart.items.map((item) => (
              <div key={item.cartItemId} className="rounded-xl border border-stone-200 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-stone-900">{item.name}</p>
                    <p className="mt-1 text-xs text-stone-500">
                      Qty {item.quantity} × ₹{item.unitPrice}
                    </p>
                  </div>
                  <p className="text-sm font-semibold text-stone-900">₹{item.lineTotal}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {cart ? (
        <div className="border-t border-stone-200 px-5 py-4">
          <div className="space-y-2 text-sm">
            <div className="flex justify-between text-stone-500">
              <span>Subtotal</span>
              <span>₹{cart.subtotal}</span>
            </div>
            <div className="flex justify-between text-stone-500">
              <span>ETA</span>
              <span>{cart.etaMinutes ? `${cart.etaMinutes} min` : "—"}</span>
            </div>
            <div className="flex justify-between border-t border-stone-200 pt-3 text-base font-semibold text-stone-900">
              <span>Total</span>
              <span>₹{cart.subtotal}</span>
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
