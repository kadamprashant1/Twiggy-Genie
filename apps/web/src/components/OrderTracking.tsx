"use client";

import Link from "next/link";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { DeliveryRiderScene } from "./DeliveryRiderScene";
import { DishThumbnail } from "./DishThumbnail";

type OrderStatus = "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";

type CartItem = {
  cartItemId: string;
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  restaurantId: string;
  restaurantName: string;
};

type CartSummary = {
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  restaurants: Array<{ id: string; name: string; isOpen: boolean; city: string }>;
  empty: boolean;
};

type OrderItem = {
  dishId: string;
  name: string;
  qty: number;
  price: number;
  restaurantId?: string;
  restaurantName?: string;
};

type Order = {
  id: string;
  status: OrderStatus;
  total: number;
  etaMinutes: number;
  items: OrderItem[];
  createdAt: string;
  restaurants: Array<{ id: string; name: string }>;
};

type Preview = {
  confirmationId: string;
  total: number;
  etaMinutes: number;
  needsExtraConfirmation: boolean;
  items: OrderItem[];
};

type PageStage = "loading" | "signedOut" | "ready" | "error";

const ACTIVE_ORDER_KEY = "twiggy-active-order";
const RIDER_ANIMATION_MS = 3500;

function formatOrderTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kolkata",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function statusLabel(status: OrderStatus): string {
  switch (status) {
    case "PLACED":
      return "Placed";
    case "ACCEPTED":
      return "Accepted";
    case "PREPARING":
      return "Preparing";
    case "OUT_FOR_DELIVERY":
      return "Out for Delivery";
    case "DELIVERED":
      return "Delivered";
    case "CANCELLED":
      return "Cancelled";
  }
}

function trackingHeading(status: OrderStatus): string {
  switch (status) {
    case "PLACED":
      return "Order placed";
    case "ACCEPTED":
      return "Restaurant accepted your order";
    case "PREPARING":
      return "Your order is being prepared";
    case "OUT_FOR_DELIVERY":
      return "Your Food Is On The Way!";
    case "DELIVERED":
      return "Your order has been delivered";
    case "CANCELLED":
      return "Order cancelled";
  }
}

function statusTone(status: OrderStatus): string {
  if (status === "DELIVERED" || status === "OUT_FOR_DELIVERY") return "bg-green-tint text-green";
  if (status === "CANCELLED") return "bg-tomato-tint text-tomato";
  return "bg-tint text-muted";
}

function orderItemCount(order: Order): number {
  return order.items.reduce((sum, item) => sum + item.qty, 0);
}

function DeliveryIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-6 w-6 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 16c0-5 4-9 8-9s8 4 8 9" />
      <path d="M2.5 16h19" />
      <path d="M9 8c-1-1.5 1-2.5 0-4M14 8c-1-1.5 1-2.5 0-4" />
    </svg>
  );
}

function OrderItems({ order }: { order: Order }) {
  return (
    <ul className="space-y-3">
      {order.items.map((item, index) => (
        <li key={`${item.dishId}-${index}`} className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="h-12 w-12 shrink-0 overflow-hidden rounded-2xl border border-line bg-tint"
          >
            <DishThumbnail name={item.name} cuisine={item.restaurantName ?? ""} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold leading-5 text-ink">{item.name}</p>
            <p className="mt-0.5 text-xs text-muted tabular-nums">
              Qty {item.qty} × ₹{item.price}
            </p>
          </div>
          <p className="shrink-0 text-sm font-bold tabular-nums text-ink">₹{item.price * item.qty}</p>
        </li>
      ))}
    </ul>
  );
}

function OrderMeta({ order }: { order: Order }) {
  const restaurantNames = order.restaurants.map((restaurant) => restaurant.name).join(" · ");
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-xs font-semibold text-muted">Order ID</dt>
        <dd className="mt-0.5 break-all text-sm font-bold text-ink">#{order.id}</dd>
      </div>
      <div>
        <dt className="text-xs font-semibold text-muted">Order date and time</dt>
        <dd className="mt-0.5 font-semibold text-ink">{formatOrderTime(order.createdAt)}</dd>
      </div>
      <div>
        <dt className="text-xs font-semibold text-muted">Total amount</dt>
        <dd className="mt-0.5 font-extrabold tabular-nums text-ink">₹{order.total}</dd>
      </div>
      <div>
        <dt className="text-xs font-semibold text-muted">Restaurant</dt>
        <dd className="mt-0.5 font-semibold text-ink">{restaurantNames || "Multiple kitchens"}</dd>
      </div>
    </dl>
  );
}

export default function OrderTracking() {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
  const [stage, setStage] = useState<PageStage>("loading");
  const [error, setError] = useState("");
  const [cart, setCart] = useState<CartSummary | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [activeOrderId, setActiveOrderId] = useState<string | null>(null);
  const [animationState, setAnimationState] = useState<"done" | "running">("done");
  const [showPlacedBanner, setShowPlacedBanner] = useState(false);
  const [placing, setPlacing] = useState(false);
  const [placeError, setPlaceError] = useState("");
  const [pendingPreview, setPendingPreview] = useState<Preview | null>(null);
  const placingRef = useRef(false);
  const timersRef = useRef<number[]>([]);

  const loadData = useCallback(async () => {
    const token = typeof window !== "undefined" ? window.localStorage.getItem("twiggy-token") : null;
    if (!token) {
      setStage("signedOut");
      return;
    }
    setStage((current) => (current === "ready" ? current : "loading"));
    setError("");
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [cartResponse, ordersResponse] = await Promise.all([
        fetch(`${apiUrl}/cart`, { headers, cache: "no-store" }),
        fetch(`${apiUrl}/orders?limit=50`, { headers, cache: "no-store" }),
      ]);
      if (cartResponse.status === 401 || ordersResponse.status === 401) {
        setStage("signedOut");
        return;
      }
      if (!cartResponse.ok || !ordersResponse.ok) {
        throw new Error(`Could not load your order details (${ordersResponse.status || cartResponse.status}).`);
      }
      const nextCart = (await cartResponse.json()) as CartSummary;
      const nextOrdersRaw = (await ordersResponse.json()) as unknown;
      const nextOrders = Array.isArray(nextOrdersRaw) ? (nextOrdersRaw as Order[]) : [];
      setCart(nextCart);
      setOrders(nextOrders);
      const stored = window.localStorage.getItem(ACTIVE_ORDER_KEY);
      const storedOrder = stored ? nextOrders.find((order) => order.id === stored) : undefined;
      const storedIsActive =
        storedOrder !== undefined && storedOrder.status !== "DELIVERED" && storedOrder.status !== "CANCELLED";
      if (stored && !storedIsActive) window.localStorage.removeItem(ACTIVE_ORDER_KEY);
      setActiveOrderId(storedIsActive ? stored : null);
      setStage("ready");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your order details.");
      setStage("error");
    }
  }, [apiUrl]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current = [];
    };
  }, []);

  const activeOrder = activeOrderId ? orders.find((order) => order.id === activeOrderId) ?? null : null;
  const cartHasItems = Boolean(cart && cart.items.length > 0);
  const showCurrentSection = stage === "ready" && !cartHasItems && activeOrder !== null;
  const activeOrderStatus = activeOrder?.status ?? null;
  const previousOrders = showCurrentSection && activeOrder
    ? orders.filter((order) => order.id !== activeOrder.id)
    : orders;
  const lastOrder = previousOrders[0] ?? null;
  const olderOrders = previousOrders.slice(1);

  useEffect(() => {
    if (stage !== "ready" || !activeOrderId || !activeOrderStatus) return;
    if (activeOrderStatus === "DELIVERED" || activeOrderStatus === "CANCELLED") return;
    let cancelled = false;
    const pollActiveOrder = async () => {
      const token = window.localStorage.getItem("twiggy-token");
      if (!token) return;
      try {
        const response = await fetch(`${apiUrl}/orders/${encodeURIComponent(activeOrderId)}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!response.ok) return;
        const nextOrder = (await response.json()) as Order;
        if (cancelled) return;
        setOrders((current) => current.map((order) => (order.id === nextOrder.id ? nextOrder : order)));
        if (nextOrder.status === "DELIVERED" || nextOrder.status === "CANCELLED") {
          window.localStorage.removeItem(ACTIVE_ORDER_KEY);
        }
      } catch {
        // Keep the last known state; the next poll or manual refresh can retry.
      }
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void pollActiveOrder();
    }, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeOrderId, activeOrderStatus, apiUrl, stage]);

  async function submitPlacement(confirmationId: string, token: string): Promise<void> {
    const response = await fetch(`${apiUrl}/orders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ confirmationId, dispatchNow: true }),
    });
    const data = (await response.json().catch(() => ({}))) as Order & { error?: string; message?: string };
    if (!response.ok) {
      throw new Error(data.message ?? data.error ?? `Could not place your order (${response.status}).`);
    }
    const placed = data;
    let refreshed: Order[] = [];
    try {
      const listResponse = await fetch(`${apiUrl}/orders?limit=50`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (listResponse.ok) {
        const parsed = (await listResponse.json()) as unknown;
        if (Array.isArray(parsed)) refreshed = parsed as Order[];
      }
    } catch {
      refreshed = [];
    }
    const nextOrders = refreshed.some((order) => order.id === placed.id)
      ? refreshed
      : [placed, ...orders.filter((order) => order.id !== placed.id)];
    window.localStorage.setItem(ACTIVE_ORDER_KEY, placed.id);
    setOrders(nextOrders);
    setActiveOrderId(placed.id);
    setCart((current) =>
      current ? { ...current, items: [], itemCount: 0, subtotal: 0, restaurants: [], empty: true } : current,
    );
    setPendingPreview(null);
    setPlaceError("");
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    setAnimationState(reduceMotion ? "done" : "running");
    setShowPlacedBanner(true);
    const bannerTimer = window.setTimeout(() => setShowPlacedBanner(false), 1800);
    timersRef.current.push(bannerTimer);
    if (!reduceMotion) {
      const animationTimer = window.setTimeout(() => setAnimationState("done"), RIDER_ANIMATION_MS);
      timersRef.current.push(animationTimer);
    }
  }

  async function handleOrderNow() {
    if (placingRef.current) return;
    const token = window.localStorage.getItem("twiggy-token");
    if (!token) {
      setStage("signedOut");
      return;
    }
    // Disable the button in the same event tick so a double click cannot start a second placement.
    flushSync(() => {
      placingRef.current = true;
      setPlacing(true);
      setPlaceError("");
      setPendingPreview(null);
    });
    try {
      const previewResponse = await fetch(`${apiUrl}/orders/preview`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const previewData = (await previewResponse.json().catch(() => ({}))) as Preview & {
        error?: string;
        message?: string;
      };
      if (!previewResponse.ok) {
        throw new Error(previewData.message ?? previewData.error ?? `Could not prepare your order (${previewResponse.status}).`);
      }
      if (previewData.needsExtraConfirmation) {
        setPendingPreview(previewData);
        return;
      }
      await submitPlacement(previewData.confirmationId, token);
    } catch (err) {
      setPlaceError(err instanceof Error ? err.message : "Could not place your order. Try again.");
    } finally {
      placingRef.current = false;
      setPlacing(false);
    }
  }

  async function handleExtraConfirm() {
    if (placingRef.current || !pendingPreview) return;
    const token = window.localStorage.getItem("twiggy-token");
    if (!token) {
      setStage("signedOut");
      return;
    }
    flushSync(() => {
      placingRef.current = true;
      setPlacing(true);
      setPlaceError("");
    });
    try {
      await submitPlacement(pendingPreview.confirmationId, token);
    } catch (err) {
      setPlaceError(err instanceof Error ? err.message : "Could not place your order. Try again.");
    } finally {
      placingRef.current = false;
      setPlacing(false);
    }
  }

  const currentStatus = activeOrder ? statusLabel(activeOrder.status) : "";

  return (
    <main className="app-desk flex min-h-screen flex-col text-ink">
      <header className="shrink-0 border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <Link href="/" className="text-xl font-extrabold tracking-tight sm:text-2xl">
            Twiggy <span className="text-tomato">Genie</span>
          </Link>
          <Link
            href="/"
            className="button-link g2-control inline-flex items-center border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint"
          >
            Back to Home
          </Link>
        </div>
      </header>

      <div className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <div className="mb-6">
          <p className="text-xs font-bold text-tomato">Your order</p>
          <h1 className="mt-1 text-3xl font-extrabold tracking-tight sm:text-4xl">Order tracking</h1>
          <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
            Confirm your cart, follow your delivery, and come back anytime to see your last order details.
          </p>
        </div>

        {stage === "loading" ? (
          <section
            aria-label="Loading your order tracking"
            className="rounded-3xl border border-line bg-surface p-8 text-center shadow-card"
          >
            <p role="status" className="text-sm font-semibold text-muted">
              Loading your orders and cart...
            </p>
          </section>
        ) : null}

        {stage === "signedOut" ? (
          <section className="rounded-3xl border border-line bg-surface p-8 shadow-card">
            <h2 className="text-2xl font-extrabold tracking-tight">Sign in to track your orders</h2>
            <p className="mt-2 max-w-lg text-sm leading-6 text-muted">
              Your cart, last order and delivery updates belong to your account. Sign in from the home page to continue.
            </p>
            <Link
              href="/"
              className="button-link g2-control mt-5 inline-flex items-center bg-tomato px-6 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark"
            >
              Go to sign in
            </Link>
          </section>
        ) : null}

        {stage === "error" ? (
          <section className="rounded-3xl border border-line bg-surface p-8 shadow-card">
            <div role="alert" className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato">
              {error || "Could not load your order details."}
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void loadData()}
                className="inline-flex min-h-11 items-center rounded-full bg-tomato px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark"
              >
                Try again
              </button>
              <Link
                href="/"
                className="button-link g2-control inline-flex items-center border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint"
              >
                Back to Home
              </Link>
            </div>
          </section>
        ) : null}

        {stage === "ready" && showCurrentSection && activeOrder ? (
          <section
            aria-labelledby="current-order-heading"
            className="overflow-hidden rounded-3xl border border-line bg-surface shadow-card"
          >
            <div className="p-6 sm:p-8">
              {showPlacedBanner ? (
                <p
                  role="status"
                  className="mb-5 rounded-2xl border border-green/20 bg-green-tint px-4 py-3 text-sm font-bold text-green"
                >
                  Your order has been placed successfully!
                </p>
              ) : null}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className={`text-xs font-bold ${activeOrder.status === "CANCELLED" ? "text-tomato" : "text-green"}`}>
                    Current order status
                  </p>
                  <h2
                    id="current-order-heading"
                    className="mt-1 flex items-center gap-2 text-2xl font-extrabold leading-tight tracking-tight sm:text-3xl"
                  >
                    <span className="text-tomato">
                      <DeliveryIcon />
                    </span>
                    {trackingHeading(activeOrder.status)}
                  </h2>
                </div>
                <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${statusTone(activeOrder.status)}`}>
                  {currentStatus}
                </span>
              </div>

              {activeOrder.status !== "CANCELLED" ? (
                <DeliveryRiderScene running={animationState === "running"} />
              ) : null}

              <div className="mt-6 rounded-2xl bg-tint p-4 sm:p-5">
                <OrderMeta order={activeOrder} />
              </div>
              <div className="mt-5">
                <h3 className="text-sm font-extrabold text-ink">Ordered items</h3>
                <div className="mt-3">
                  <OrderItems order={activeOrder} />
                </div>
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Link
                  href="/"
                  className="button-link g2-control inline-flex items-center border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint"
                >
                  Back to Home
                </Link>
                <p className="text-xs text-muted">
                  Estimated delivery in about {activeOrder.etaMinutes} min.
                </p>
              </div>
            </div>
          </section>
        ) : null}

        {stage === "ready" && !showCurrentSection ? (
          <section
            aria-labelledby="order-now-heading"
            className="rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8"
          >
            <h2 id="order-now-heading" className="text-2xl font-extrabold tracking-tight sm:text-3xl">
              Ready to place your order?
            </h2>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted">
              Confirm the total below and we will send your order to the kitchen right away.
            </p>

            {cartHasItems && cart ? (
              <>
                <div className="mt-5 rounded-2xl bg-tint p-4 sm:p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-extrabold text-ink">
                      {cart.itemCount} {cart.itemCount === 1 ? "item" : "items"} in your cart
                    </p>
                    <p className="text-xs font-semibold text-muted">
                      {cart.restaurants.map((restaurant) => restaurant.name).join(" · ")}
                    </p>
                  </div>
                  <ul className="mt-3 space-y-2">
                    {cart.items.map((item) => (
                      <li key={item.cartItemId} className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 text-ink">
                          <span className="font-bold">{item.name}</span>
                          <span className="text-muted tabular-nums"> × {item.quantity}</span>
                        </span>
                        <span className="shrink-0 font-bold tabular-nums text-ink">₹{item.lineTotal}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-4 flex items-baseline justify-between gap-3 border-t border-line pt-3">
                    <span className="text-sm font-extrabold text-ink">Total</span>
                    <span className="text-2xl font-extrabold tracking-tight tabular-nums text-ink">₹{cart.subtotal}</span>
                  </div>
                </div>

                {pendingPreview ? (
                  <div className="mt-4 rounded-2xl border border-tomato/30 bg-tomato-tint p-4">
                    <p className="text-sm font-bold text-ink">
                      Please confirm ₹{pendingPreview.total} for {pendingPreview.items.reduce((sum, item) => sum + item.qty, 0)} items.
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      This order needs one more confirmation before it is sent to the kitchen.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleExtraConfirm()}
                      disabled={placing}
                      className="mt-3 inline-flex min-h-11 items-center rounded-full bg-tomato px-6 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      {placing ? "Placing your order..." : `Confirm ₹${pendingPreview.total} order`}
                    </button>
                  </div>
                ) : null}

                {placeError ? (
                  <p
                    role="alert"
                    className="mt-4 rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
                  >
                    {placeError}
                  </p>
                ) : null}

                <div className="mt-5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void handleOrderNow()}
                    disabled={placing || pendingPreview !== null}
                    className="inline-flex min-h-11 items-center justify-center rounded-full bg-tomato px-8 py-2.5 text-base font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70 disabled:active:scale-100"
                  >
                    {placing ? "Placing your order..." : "Order Now"}
                  </button>
                  <Link
                    href="/"
                    className="button-link g2-control inline-flex items-center border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint"
                  >
                    Back to Home
                  </Link>
                </div>
                <p className="mt-3 text-xs text-muted">
                  Placing your order clears this cart and keeps the order in your history.
                </p>
              </>
            ) : (
              <div className="mt-5 rounded-2xl bg-tint p-5">
                <p className="text-base font-extrabold text-ink">Your cart is empty</p>
                <p className="mt-1 max-w-lg text-sm leading-6 text-muted">
                  Add dishes from the menu first. Once your cart has items, come back here to confirm your order.
                </p>
                <Link
                  href="/"
                  className="button-link g2-control mt-4 inline-flex items-center border border-line bg-app px-4 py-2 text-xs font-bold text-ink transition-colors hover:bg-tint"
                >
                  Browse dishes
                </Link>
              </div>
            )}
          </section>
        ) : null}

        {stage === "ready" ? (
          <section
            aria-labelledby="last-order-heading"
            className="mt-6 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8"
          >
            <p className="text-xs font-bold text-muted">Previous order</p>
            <h2 id="last-order-heading" className="mt-1 text-2xl font-extrabold tracking-tight sm:text-3xl">
              Last Order Details
            </h2>

            {lastOrder ? (
              <div className="mt-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-bold text-ink">#{lastOrder.id}</p>
                    <p className="mt-0.5 text-xs text-muted">{formatOrderTime(lastOrder.createdAt)}</p>
                  </div>
                  <span className={`shrink-0 rounded-full px-3 py-1 text-xs font-bold ${statusTone(lastOrder.status)}`}>
                    {statusLabel(lastOrder.status)}
                  </span>
                </div>
                <div className="mt-5 grid gap-5 lg:grid-cols-[1.15fr_0.85fr]">
                  <div>
                    <h3 className="text-sm font-extrabold text-ink">Items</h3>
                    <div className="mt-3">
                      <OrderItems order={lastOrder} />
                    </div>
                  </div>
                  <div className="rounded-2xl bg-tint p-4 sm:p-5">
                    <OrderMeta order={lastOrder} />
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 rounded-2xl bg-tint p-5">
                <p className="text-sm font-extrabold text-ink">No previous orders yet</p>
                <p className="mt-1 text-sm leading-6 text-muted">
                  Once you place an order, its details stay here the next time you visit.
                </p>
              </div>
            )}

            {olderOrders.length > 0 ? (
              <div className="mt-6 border-t border-line pt-5">
                <h3 className="text-sm font-extrabold text-ink">Older orders</h3>
                <ul className="mt-3 space-y-2">
                  {olderOrders.map((order) => (
                    <li
                      key={order.id}
                      className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-2xl border border-line bg-app px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-ink">#{order.id}</p>
                        <p className="mt-0.5 text-xs leading-5 text-muted">
                          {order.items.map((item) => `${item.name} × ${item.qty}`).join(", ")}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                        <span>{formatOrderTime(order.createdAt)}</span>
                        <span>·</span>
                        <span>
                          {orderItemCount(order)} {orderItemCount(order) === 1 ? "item" : "items"}
                        </span>
                        <span>·</span>
                        <span className="font-bold text-ink tabular-nums">₹{order.total}</span>
                        <span className={`rounded-full px-2.5 py-0.5 font-bold ${statusTone(order.status)}`}>
                          {statusLabel(order.status)}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>

      <footer className="shrink-0 border-t border-line bg-surface px-4 py-3 sm:px-6">
        <p className="mx-auto w-full max-w-5xl text-xs text-muted">
          Twiggy Genie · Prices in Indian rupees (INR)
        </p>
      </footer>
    </main>
  );
}
