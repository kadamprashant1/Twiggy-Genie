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

  return `${name}${inputText ? `(${inputText})` : "()"}${outputText ? ` → ${outputText}` : ""}`;
}

export default function ChatApp() {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState("Vegetarian · no peanuts · Mumbai · budget ₹500");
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

  return (
    <main className="flex min-h-screen flex-col bg-stone-100 text-stone-900 lg:flex-row">
      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between border-b border-stone-200 bg-white px-5 py-4">
          <div>
            <p className="text-lg font-bold tracking-tight">Twiggy Genie</p>
            <p className="mt-0.5 text-xs text-stone-500">{profile}</p>
          </div>
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
            ● Agent online
          </span>
        </header>

        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-4">
          <div className="flex-1 space-y-5 overflow-y-auto py-6">
            {messages.length === 0 ? (
              <div className="mx-auto max-w-xl pt-12 text-center">
                <div className="mx-auto mb-4 grid size-14 place-items-center rounded-full bg-orange-500 text-2xl text-white">✦</div>
                <h1 className="text-2xl font-semibold">What should we get?</h1>
                <p className="mt-2 text-sm text-stone-500">
                  Try: “Find something spicy under ₹300 that arrives in 30 minutes.”
                </p>
                <button
                  type="button"
                  onClick={() => setInput("Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian")}
                  className="mt-5 rounded-full border border-orange-200 bg-orange-50 px-4 py-2 text-sm font-medium text-orange-700"
                >
                  Use example request
                </button>
              </div>
            ) : null}

            {messages.map((message) => (
              <div key={message.id} className={message.role === "user" ? "flex justify-end" : "space-y-2"}>
                {message.parts.map((part, index) => {
                  if (part.type === "text" && part.text) {
                    return (
                      <div
                        key={index}
                        className={
                          message.role === "user"
                            ? "max-w-[82%] rounded-2xl rounded-br-md bg-stone-900 px-4 py-3 text-sm text-white"
                            : "max-w-[85%] rounded-2xl rounded-bl-md border border-stone-200 bg-white px-4 py-3 text-sm leading-6"
                        }
                      >
                        {part.text}
                      </div>
                    );
                  }
                  if (isToolUIPart(part)) {
                    return (
                      <details key={index} className="max-w-[85%] rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600">
                        <summary className="cursor-pointer font-medium">Tool · {toolSummary(part)}</summary>
                        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap">
                          {JSON.stringify(part, null, 2)}
                        </pre>
                      </details>
                    );
                  }
                  return null;
                })}
              </div>
            ))}

            {(error || authError) ? (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {authError || error?.message}
              </div>
            ) : null}
          </div>

          <form onSubmit={submit} className="border-t border-stone-200 py-4">
            <div className="flex gap-2 rounded-2xl border border-stone-300 bg-white p-2 shadow-sm focus-within:border-orange-400">
              <input
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder={token ? "Ask Genie what to order…" : "Connecting to demo account…"}
                disabled={!token || status !== "ready"}
                className="min-w-0 flex-1 bg-transparent px-3 text-sm outline-none disabled:text-stone-400"
              />
              <button
                type="submit"
                disabled={!token || status !== "ready" || !input.trim()}
                className="rounded-xl bg-orange-500 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Send
              </button>
            </div>
          </form>
        </div>
      </section>

      <CartPanel token={token} refreshKey={refreshKey} />
    </main>
  );
}
