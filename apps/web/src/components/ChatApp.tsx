"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai/ui";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EMPTY_MENU_SELECTION, getMenuSelectionForMessage, type MenuSelection } from "@/lib/chat-menu";
import { CartPanel } from "./CartPanel";
import { CookingLoader } from "./CookingLoader";
import { Markdown } from "./Markdown";
import { MenuCards } from "./MenuCards";
import { MenuFallback, shouldShowMenuFallback } from "./MenuFallback";

export default function ChatApp() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState("");
  const [authError, setAuthError] = useState("");
  const [input, setInput] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const fallbackSelections = useRef<Record<string, MenuSelection>>({});

  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

  useEffect(() => {
    let cancelled = false;

    async function loadProfile(jwt: string): Promise<string> {
      try {
        const res = await fetch(`${apiUrl}/api/me`, {
          headers: { Authorization: `Bearer ${jwt}` },
          cache: "no-store",
        });
        if (!res.ok) return "";
        const user = (await res.json()) as {
          city?: string;
          diet?: string;
          allergens?: string[];
          budget?: number;
        };
        const dietLabel: Record<string, string> = {
          VEG: "Vegetarian",
          JAIN: "Jain",
          VEGAN: "Vegan",
          EGGETARIAN: "Eggetarian",
          NONVEG: "Non-veg",
        };
        const tags = [
          user.city,
          user.diet ? dietLabel[user.diet] ?? user.diet : null,
          user.allergens && user.allergens.length > 0 ? `No ${user.allergens.join(", ")}` : null,
          typeof user.budget === "number" ? `Budget ₹${user.budget}` : null,
        ].filter(Boolean);
        return tags.join(" · ");
      } catch {
        return "";
      }
    }

    async function mintDemoToken(): Promise<void> {
      const response = await fetch(`${apiUrl}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          city: "Mumbai",
          diet: "veg",
          allergens: ["peanut"],
          budget: 500,
        }),
      });
      const data = (await response.json()) as { token?: string; error?: string };
      if (!response.ok || !data.token) throw new Error(data.error ?? "Could not create demo user");
      window.localStorage.setItem("twiggy-demo-token", data.token);
      if (cancelled) return;
      setToken(data.token);
      const label = await loadProfile(data.token);
      if (!cancelled && label) setProfile(label);
    }

    async function restoreOrCreate(): Promise<void> {
      const existing = window.localStorage.getItem("twiggy-demo-token");
      if (existing) {
        // Validate the stored token; if the demo/eval user was deleted or expired, mint a new one.
        try {
          const res = await fetch(`${apiUrl}/api/me`, {
            headers: { Authorization: `Bearer ${existing}` },
            cache: "no-store",
          });
          if (res.ok) {
            if (!cancelled) setToken(existing);
            const label = await loadProfile(existing);
            if (!cancelled && label) setProfile(label);
            return;
          }
        } catch {
          // Fall through to mint a fresh demo token.
        }
        window.localStorage.removeItem("twiggy-demo-token");
      }
      await mintDemoToken();
    }

    void restoreOrCreate().catch((error) => {
      if (!cancelled) setAuthError(error instanceof Error ? error.message : "Could not create demo user");
    });
    return () => {
      cancelled = true;
    };
  }, [apiUrl]);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        api: "/api/chat",
        body: { userToken: token },
      }),
    [token],
  );

  const { messages, sendMessage, status, error } = useChat<UIMessage>({
    transport,
  });

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || !token || status !== "ready") return;
    stickToBottom.current = true;
    setInput("");
    await sendMessage({ text });
    setRefreshKey((value) => value + 1);
  }

  useEffect(() => {
    if (status === "ready") setRefreshKey((value) => value + 1);
  }, [status]);

  const isWorking = status === "submitted" || status === "streaming";

  // Keep the chat pinned to the newest content (messages, cards and fallback menus).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottom.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, isWorking]);

  useEffect(() => {
    const onContent = () => {
      const el = scrollRef.current;
      if (!el || !stickToBottom.current) return;
      el.scrollTop = el.scrollHeight;
    };
    window.addEventListener("twiggy-chat-content", onContent);
    return () => window.removeEventListener("twiggy-chat-content", onContent);
  }, []);

  useEffect(() => {
    const content = contentRef.current;
    const scroller = scrollRef.current;
    if (!content || !scroller || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  function handleChatScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  const addDish = useCallback(
    async (dishId: string): Promise<{ ok: boolean; reason?: string }> => {
      if (!token) return { ok: false, reason: "Demo account is still connecting. Try again in a moment." };
      try {
        const response = await fetch(`${apiUrl}/cart/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ dishId, quantity: 1 }),
        });
        const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
        if (!response.ok) {
          return { ok: false, reason: data.message ?? data.error ?? `Could not add dish (${response.status}).` };
        }
        setRefreshKey((value) => value + 1);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : "Could not add dish." };
      }
    },
    [apiUrl, token],
  );

  const deskLabel = authError ? "Desk offline" : token ? "Order desk open" : "Waking the desk...";
  const deskTone = authError
    ? "border-tomato/30 bg-tomato-tint text-tomato"
    : token
      ? "border-green/20 bg-green-tint text-green"
      : "border-line bg-tint text-muted";
  const profileTags = profile.split(" · ").filter(Boolean);
  const quickPicks = [
    "Spicy veg dinner under ₹300",
    "Jain meal in Mumbai under ₹500",
    "Veg lunch that arrives in 30 minutes",
  ];

  return (
    <main className="flex min-h-screen flex-col text-ink lg:h-screen lg:overflow-hidden">
      <header className="shrink-0 border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">
            Twiggy <span className="text-tomato">Genie</span>
          </h1>
          <p
            role="status"
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold ${deskTone}`}
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
            {deskLabel}
          </p>
        </div>
        <div className="border-t border-line">
          <ul
            aria-label="Your ordering profile"
            className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-2 px-4 py-2 sm:px-6"
          >
            {profileTags.map((tag) => (
              <li
                key={tag}
                className="whitespace-nowrap rounded-full bg-tint px-3 py-1 text-xs font-semibold text-muted first-letter:uppercase"
              >
                {tag}
              </li>
            ))}
          </ul>
        </div>
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5 lg:flex-row lg:gap-5">
        <section
          aria-label="Order with Genie"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-card"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3">
            <p className="text-sm font-extrabold">Order with Genie</p>
            <p className="hidden text-xs text-muted sm:block">
              Diet, allergens and budget are checked before a dish is added.
            </p>
          </div>

          <div
            ref={scrollRef}
            data-chat-scroll
            onScroll={handleChatScroll}
            className="flex flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-5"
          >
            <div ref={contentRef} className={`w-full space-y-4 ${messages.length === 0 ? "my-auto" : ""}`}>
              {messages.length === 0 ? (
                <div className="rounded-3xl bg-tomato-tint p-6 sm:p-8">
                  <p className="text-xs font-bold text-tomato">Order in plain words</p>
                  <h2 className="mt-2 text-2xl font-extrabold leading-tight tracking-tight text-ink sm:text-[2rem]">
                    What are you craving today?
                  </h2>
                  <p className="mt-3 max-w-lg text-sm leading-6 text-muted sm:text-base sm:leading-7">
                    Tell Genie the dish, your budget, how spicy, how fast, and anything you cannot eat. Genie checks diet
                    and allergens before a dish reaches your cart.
                  </p>
                  <button
                    type="button"
                    onClick={() => setInput("Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian")}
                    className="mt-5 inline-flex min-h-11 items-center rounded-full bg-tomato px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.98]"
                  >
                    Try a sample order
                  </button>
                  <p className="mt-5 text-xs font-semibold text-muted">Or start with one of these</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    {quickPicks.map((pick) => (
                      <button
                        key={pick}
                        type="button"
                        onClick={() => setInput(pick)}
                        className="min-h-11 w-full rounded-full border border-line bg-surface px-4 py-2 text-center text-sm font-semibold text-ink transition-colors hover:bg-tint"
                      >
                        {pick}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {(() => {
                let previousMenuSelection = EMPTY_MENU_SELECTION;
                return messages.map((message, messageIndex) => {
                const precedingUserText =
                  message.role === "assistant"
                    ? messages
                        .slice(0, messageIndex)
                        .reverse()
                        .find((item) => item.role === "user")
                        ?.parts.filter((part) => part.type === "text")
                        .map((part) => part.text)
                        .join(" ")
                    : undefined;
                const menuSelection =
                  message.role === "assistant"
                    ? getMenuSelectionForMessage(message, precedingUserText)
                    : EMPTY_MENU_SELECTION;
                const assistantText =
                  message.role === "assistant"
                    ? message.parts
                        .filter((part) => part.type === "text")
                        .map((part) => part.text)
                        .join(" ")
                    : "";
                const previousForThisMessage = previousMenuSelection;
                if (menuSelection.groups.length > 0) previousMenuSelection = menuSelection;
                const showFallback =
                  message.role === "assistant" &&
                  menuSelection.groups.length === 0 &&
                  shouldShowMenuFallback(precedingUserText, assistantText);
                const cachedFallback = fallbackSelections.current[message.id];
                if (menuSelection.groups.length === 0 && cachedFallback && cachedFallback.groups.length > 0) {
                  previousMenuSelection = cachedFallback;
                }
                return (
                  <div
                    key={message.id}
                    className={`bubble-in ${message.role === "user" ? "flex justify-end" : "space-y-2"}`}
                  >
                    {message.parts.map((part, index) => {
                    if (part.type === "text" && part.text) {
                      return (
                        <div
                          key={index}
                          className={
                            message.role === "user"
                              ? "max-w-[85%] rounded-2xl rounded-br-md bg-tomato px-4 py-2.5 text-sm leading-6 text-white sm:max-w-[75%]"
                              : "max-w-[92%] rounded-2xl rounded-bl-md border border-line bg-tint px-4 py-3 text-sm leading-7 text-ink sm:max-w-[85%]"
                          }
                        >
                          {message.role === "user" ? (
                            <span className="whitespace-pre-wrap">{part.text}</span>
                          ) : (
                            <Markdown text={part.text} />
                          )}
                        </div>
                      );
                    }
                      return null;
                    })}

                    {menuSelection.groups.length > 0 ? (
                      <MenuCards selection={menuSelection} onAdd={addDish} />
                    ) : showFallback && precedingUserText ? (
                      <MenuFallback
                        token={token}
                        apiUrl={apiUrl}
                        userText={precedingUserText}
                        previous={previousForThisMessage}
                        onAdd={addDish}
                        onSelection={(selection) => {
                          fallbackSelections.current[message.id] = selection;
                        }}
                      />
                    ) : null}
                  </div>
                );
              });
              })()}

              {isWorking ? (
                <div
                  role="status"
                  className="flex items-center gap-3 rounded-2xl border border-line bg-app px-4 py-3"
                >
                  <CookingLoader />
                  <div>
                    <p className="text-sm font-extrabold text-ink">Cooking up options...</p>
                    <p className="text-xs text-muted">Genie is checking restaurants, menus and your cart.</p>
                  </div>
                </div>
              ) : null}

              {error || authError ? (
                <div
                  role="alert"
                  className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
                >
                  {authError || error?.message}
                </div>
              ) : null}
            </div>
          </div>

          <form onSubmit={submit} className="shrink-0 border-t border-line bg-surface px-4 py-4 sm:px-5">
            <label htmlFor="genie-message" className="mb-2 block text-sm font-bold text-ink">
              What do you want to eat?
            </label>
            <div className="composer flex items-stretch gap-2 rounded-2xl border border-field bg-app p-1.5">
              <input
                id="genie-message"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder={token ? "Ask Genie what to order..." : "Connecting to demo account..."}
                disabled={!token || status !== "ready"}
                className="genie-input min-w-0 flex-1 rounded-xl bg-transparent px-3 py-2 text-base text-ink placeholder:text-muted disabled:text-muted disabled:opacity-70"
              />
              <button
                type="submit"
                disabled={!token || status !== "ready" || !input.trim()}
                className="min-h-11 shrink-0 rounded-full bg-tomato px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-line disabled:text-muted disabled:hover:bg-line disabled:active:scale-100"
              >
                Send
              </button>
            </div>
          </form>
        </section>

        <CartPanel token={token} refreshKey={refreshKey} />
      </div>

      <footer className="shrink-0 border-t border-line bg-surface px-4 py-2.5 sm:px-6">
        <p className="mx-auto w-full max-w-6xl text-xs text-muted">
          Twiggy Genie · Prices in Indian rupees (INR)
        </p>
      </footer>
    </main>
  );
}
