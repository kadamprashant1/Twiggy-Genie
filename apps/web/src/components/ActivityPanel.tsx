"use client";

import { memo, useCallback, useEffect, useState } from "react";

type ActivitySource = "REST" | "MCP" | "SYSTEM";

type ActivityEntry = {
  id: string;
  action: string;
  source: ActivitySource;
  title: string;
  detail: string | null;
  createdAt: string;
};

type ActivityResponse = {
  logs: ActivityEntry[];
  nextCursor: string | null;
};

const SOURCE_LABEL: Record<ActivitySource, string> = {
  REST: "Web",
  MCP: "MCP",
  SYSTEM: "Auto",
};

const WHEN_FORMATTER = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

function dotTone(action: string): string {
  if (action === "GUARDRAIL_BLOCKED" || action === "ORDER_CANCELLED") return "bg-tomato";
  if (action === "ORDER_PLACED" || action === "ORDER_STATUS_CHANGED") return "bg-green";
  return "bg-field";
}

export const ActivityPanel = memo(function ActivityPanel({
  token,
  refreshKey,
}: {
  token: string | null;
  refreshKey: number;
}) {
  const [logs, setLogs] = useState<ActivityEntry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

  const refresh = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${apiUrl}/activity?limit=12`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`Activity request failed (${response.status})`);
      const data = (await response.json()) as ActivityResponse;
      setLogs(data.logs);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load activity");
    } finally {
      setLoading(false);
    }
  }, [apiUrl, token]);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  useEffect(() => {
    if (!token) return;
    const onCartChange = () => void refresh();
    window.addEventListener("twiggy-cart-changed", onCartChange);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 20000);
    return () => {
      window.removeEventListener("twiggy-cart-changed", onCartChange);
      window.clearInterval(timer);
    };
  }, [refresh, token]);

  return (
    <aside
      aria-label="Recent activity"
      className="flex w-full flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-card"
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-line px-5 py-4">
        <div>
          <h2 className="text-xl font-extrabold tracking-tight">Recent activity</h2>
          <p className="mt-1 text-xs font-semibold text-muted">Your last actions and order updates</p>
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

      <div aria-live="polite" className="px-5 py-4">
        {error ? (
          <p
            role="alert"
            className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
          >
            {error}
          </p>
        ) : logs === null ? (
          <p className="py-6 text-center text-sm font-semibold text-muted">
            {loading ? "Loading activity..." : "No activity yet."}
          </p>
        ) : logs.length === 0 ? (
          <div className="rounded-3xl bg-tint p-5">
            <p className="text-sm font-extrabold text-ink">No activity yet</p>
            <p className="mt-1.5 text-sm leading-6 text-muted">
              Add a dish or ask Genie to order. Cart changes, orders and blocked requests will show up here.
            </p>
          </div>
        ) : (
          <ol className="max-h-80 space-y-0 overflow-y-auto">
            {logs.map((entry) => (
              <li key={entry.id} className="flex gap-3 border-b border-line py-3 first:pt-0 last:border-b-0 last:pb-0">
                <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dotTone(entry.action)}`} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold leading-5 text-ink">{entry.title}</p>
                  {entry.detail ? <p className="mt-0.5 text-xs leading-5 text-muted">{entry.detail}</p> : null}
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-muted">
                    <time dateTime={entry.createdAt}>{WHEN_FORMATTER.format(new Date(entry.createdAt))}</time>
                    <span aria-hidden="true">·</span>
                    <span className="rounded-full border border-line bg-tint px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide">
                      {SOURCE_LABEL[entry.source] ?? entry.source}
                    </span>
                  </p>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <p className="shrink-0 border-t border-line bg-tint px-5 py-2.5 text-[11px] font-semibold text-muted">
        Stored per account. Only you can see these entries.
      </p>
    </aside>
  );
});
