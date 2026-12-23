"use client";

import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  getToolName,
  isToolUIPart,
  type UIMessage,
} from "ai/ui";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { CartPanel } from "./CartPanel";

function toolSummary(part: Parameters<typeof getToolName>[0]): string {
  const name = getToolName(part);
  const input = "input" in part ? part.input : undefined;
  const inputText =
    input && typeof input === "object"
      ? Object.entries(input as Record<string, unknown>)
          .map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`)
          .join(", ")
      : "";

  const output = "output" in part ? part.output : undefined;
  let outputText = "";
  if (output && typeof output === "object") {
    const result = output as Record<string, unknown>;
    if (typeof result.results === "number") outputText = `${result.results} results`;
    else if (typeof result.ok === "boolean") outputText = result.ok ? "success" : "blocked";
    else if (typeof result.total === "number") outputText = `₹${result.total}`;
  }

  return `${name}${inputText ? `(${inputText})` : "()"}${outputText ? ` · ${outputText}` : ""}`;
}

export default function ChatApp() {
  const [token, setToken] = useState<string | null>(null);
  const [profile] = useState("");
  const [authError, setAuthError] = useState("");
  const [input, setInput] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

  useEffect(() => {
    const existing = window.localStorage.getItem("twiggy-demo-token");
    if (existing) {
      setToken(existing);
      return;
    }
    void fetch(`${apiUrl}/api/eval/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        city: "Mumbai",
        diet: "veg",
        allergens: ["peanuts"],
        budget: 500,
      }),
    })
      .then(async (response) => {
        const data = (await response.json()) as { token?: string; error?: string };
        if (!response.ok || !data.token) throw new Error(data.error ?? "Could not create demo user");
        window.localStorage.setItem("twiggy-demo-token", data.token);
        setToken(data.token);
      })
      .catch((error) => setAuthError(error instanceof Error ? error.message : "Could not create demo user"));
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
    setInput("");
    await sendMessage({ text });
    setRefreshKey((value) => value + 1);
  }

  useEffect(() => {
    if (status === "ready") setRefreshKey((value) => value + 1);
  }, [status]);

  const isWorking = status === "submitted" || status === "streaming";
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

          <div className="flex flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-5">
            <div className={`w-full space-y-4 ${messages.length === 0 ? "my-auto" : ""}`}>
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

              {messages.map((message) => (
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
                          {part.text}
                        </div>
                      );
                    }
                    if (isToolUIPart(part)) {
                      return (
                        <details
                          key={index}
                          className="max-w-[92%] rounded-2xl border border-line bg-app px-3.5 py-2 text-xs text-ink sm:max-w-[85%]"
                        >
                          <summary className="min-h-11 cursor-pointer select-none py-2.5 text-xs font-bold sm:min-h-0 sm:py-1">
                            Order step · {toolSummary(part)}
                          </summary>
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface p-3 font-mono text-[11px] leading-5">
                            {JSON.stringify(part, null, 2)}
                          </pre>
                        </details>
                      );
                    }
                    return null;
                  })}
                </div>
              ))}

              {isWorking ? (
                <p
                  role="status"
                  className="inline-flex items-center rounded-full bg-tint px-3 py-1.5 text-xs font-semibold text-muted"
                >
                  Genie is checking the menu...
                </p>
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
