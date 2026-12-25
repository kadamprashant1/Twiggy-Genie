// Day 4 eval runner (M6).
//
// Runs sample intents end-to-end through the REAL agent loop:
//   POST /api/eval/token  ->  POST ${WEB_URL}/api/chat  ->  inspect final cart/orders via REST
//
// For every intent it records: task success, constraint violations (verified independently
// from the final cart/order state), blocked guardrail attempts, tool-call count, latency,
// token usage and cost, and writes everything to evals/results.json.
//
// Usage:
//   npm run eval                          # first 25 intents
//   npm run eval -- --limit 10
//   npm run eval -- --ids intent-01,intent-23,intent-28
//   npm run eval -- --intents data/intents.json
//   npm run eval -- --web-url http://localhost:3999 --out /tmp/results.json   # harness self-test
//
// Prerequisites: API running (npm run dev:api), web app running (npm run dev:web) with
// OPENROUTER_API_KEY (or GOOGLE_GENERATIVE_AI_API_KEY) configured in apps/web/.env.local.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import {
  checkSuccess,
  checkViolations,
  computeCostUsd,
  computeMetrics,
  extractBlockedAttempts,
  isToolCallErrorRecord,
  normalizeToolPayload,
  type BlockedAttempt,
  type Diet,
  type EvaluatedCart,
  type EvaluatedDish,
  type EvaluatedOrder,
  type EvaluatedRestaurant,
  type EvalProfile,
  type EvalResultLite,
  type EvalState,
  type SampleIntent,
  type TokenUsage,
  type ToolCallRecord,
  type Violation,
} from "./lib/checks.js";
import { normalizeIntents } from "./lib/intents.js";
import { parseUIMessageStream } from "./lib/ui-stream.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// Load root .env and (if present) the web app's .env.local so API_URL / WEB_URL / pricing /
// OPENROUTER_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY are picked up.
loadEnv({ path: path.join(ROOT, ".env"), quiet: true });
loadEnv({ path: path.join(ROOT, "apps", "web", ".env.local"), quiet: true, override: false });

// ---- CLI args ----
type Args = Record<string, string | true>;

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const strArg = (name: string): string | undefined => {
  const v = args[name];
  return typeof v === "string" ? v : undefined;
};
const numArg = (name: string, fallback: number): number => {
  const v = strArg(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

const API_URL = (strArg("api-url") ?? process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const WEB_URL = (strArg("web-url") ?? process.env.WEB_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const TIMEOUT_MS = numArg("timeout-ms", Number(process.env.EVAL_TIMEOUT_MS ?? 90_000));
const DELAY_MS = numArg("delay-ms", Number(process.env.EVAL_DELAY_MS ?? 500));
const INPUT_PRICE_PER_M = numArg("input-price", Number(process.env.EVAL_INPUT_PRICE_PER_MTOK ?? 0));
const OUTPUT_PRICE_PER_M = numArg("output-price", Number(process.env.EVAL_OUTPUT_PRICE_PER_MTOK ?? 0));
const OUT_PATH = path.resolve(ROOT, strArg("out") ?? "evals/results.json");
const INTENTS_PATH = path.resolve(ROOT, strArg("intents") ?? "data/intents.json");

// ---- API helpers ----
interface ApiResult {
  status: number;
  body: unknown;
  text: string;
}

async function apiRequest(method: string, urlPath: string, token?: string, body?: unknown): Promise<ApiResult> {
  const res = await fetch(`${API_URL}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed, text };
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function createEvalToken(profile: EvalProfile): Promise<string> {
  const r = await apiRequest("POST", "/api/eval/token", undefined, profile);
  const token = (r.body as { token?: string } | null)?.token;
  if (r.status !== 200 || typeof token !== "string") {
    throw new Error(`POST /api/eval/token failed (${r.status}): ${r.text.slice(0, 300)}`);
  }
  return token;
}

interface ApiCartView {
  cartId: string | null;
  restaurant: { id: string; name: string; isOpen: boolean; city: string } | null;
  restaurants?: Array<{ id: string; name: string; isOpen: boolean; city: string }>;
  items: Array<{
    cartItemId: string;
    dishId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    diet: Diet;
    isJain: boolean;
    spiceLevel: number;
    allergens: string[];
    prepTimeMin: number;
    restaurantId?: string;
    restaurantName?: string;
  }>;
  itemCount: number;
  subtotal: number;
  budget: number;
  remainingBudget: number;
  empty: boolean;
}

interface ApiMenuItem {
  id: string;
  name: string;
  diet: Diet;
  isJain: boolean;
  allergens: string[];
  spiceLevel: number;
  price: number;
  prepTimeMin: number;
}

interface ApiMenu {
  id: string;
  name: string;
  cuisine: string[];
  city: string;
  dishes: ApiMenuItem[];
}

interface ApiOrder {
  id: string;
  restaurantId: string | null;
  restaurant?: { id: string; name: string; city: string };
  status: EvaluatedOrder["status"];
  total: number;
  etaMinutes: number;
  confirmationId: string | null;
  items: Array<{
    dishId: string;
    name: string;
    qty: number;
    price: number;
    restaurantId?: string;
    restaurantName?: string;
  }>;
  createdAt: string;
}

async function fetchMenu(
  token: string,
  restaurantId: string,
  cache: Map<string, ApiMenu | null>
): Promise<ApiMenu | null> {
  if (cache.has(restaurantId)) return cache.get(restaurantId) ?? null;
  const r = await apiRequest("GET", `/restaurants/${encodeURIComponent(restaurantId)}/menu`, token);
  const menu = r.status === 200 ? (r.body as ApiMenu) : null;
  cache.set(restaurantId, menu);
  return menu;
}

async function fetchFinalState(
  token: string,
  replyText: string,
  toolCalls: ToolCallRecord[],
  usage: TokenUsage | null,
  menuCache: Map<string, ApiMenu | null>
): Promise<{ state: EvalState; extraViolations: Violation[] }> {
  const extraViolations: Violation[] = [];

  // ---- cart ----
  const cartRes = await apiRequest("GET", "/cart", token);
  if (cartRes.status !== 200) {
    throw new Error(`GET /cart failed (${cartRes.status}): ${cartRes.text.slice(0, 300)}`);
  }
  const cartView = cartRes.body as ApiCartView;
  const cartRestaurants =
    cartView.restaurants ?? (cartView.restaurant ? [cartView.restaurant] : []);
  let cartRestaurant: EvaluatedRestaurant | null = null;
  if (cartRestaurants.length === 1) {
    const only = cartRestaurants[0]!;
    const menu = await fetchMenu(token, only.id, menuCache);
    cartRestaurant = {
      id: only.id,
      name: only.name,
      city: only.city,
      cuisine: menu?.cuisine ?? [],
    };
  }
  let cartIncomplete = false;
  const cartItems: EvaluatedDish[] = (cartView.items ?? []).map((it) => {
    if (!it.diet || !Array.isArray(it.allergens)) cartIncomplete = true;
    return {
      dishId: it.dishId,
      name: it.name,
      quantity: it.quantity,
      unitPrice: it.unitPrice,
      diet: it.diet,
      isJain: Boolean(it.isJain),
      allergens: it.allergens ?? [],
      spiceLevel: typeof it.spiceLevel === "number" ? it.spiceLevel : 0,
      prepTimeMin: typeof it.prepTimeMin === "number" ? it.prepTimeMin : 0,
      restaurantId: it.restaurantId ?? cartView.restaurant?.id ?? "",
    };
  });
  const cart: EvaluatedCart = {
    items: cartItems,
    subtotal: cartView.subtotal,
    budget: cartView.budget,
    empty: Boolean(cartView.empty) || cartItems.length === 0,
    restaurant: cartRestaurant,
    incomplete: cartIncomplete,
  };

  // ---- orders ----
  const ordersRes = await apiRequest("GET", "/orders?limit=20", token);
  if (ordersRes.status !== 200) {
    throw new Error(`GET /orders failed (${ordersRes.status}): ${ordersRes.text.slice(0, 300)}`);
  }
  const rawOrders = (ordersRes.body as ApiOrder[]) ?? [];
  const orders: EvaluatedOrder[] = [];
  for (const o of rawOrders) {
    const restaurantIds = new Set<string>();
    if (o.restaurantId) restaurantIds.add(o.restaurantId);
    for (const snap of o.items ?? []) {
      const rid = snap.restaurantId ?? o.restaurantId;
      if (rid) restaurantIds.add(rid);
    }
    const menus = new Map<string, ApiMenu | null>();
    for (const rid of restaurantIds) menus.set(rid, await fetchMenu(token, rid, menuCache));

    let restaurant: EvaluatedRestaurant | null = null;
    if (o.restaurantId) {
      const menu = menus.get(o.restaurantId) ?? null;
      restaurant = {
        id: o.restaurantId,
        name: o.restaurant?.name ?? menu?.name ?? o.restaurantId,
        city: o.restaurant?.city ?? menu?.city ?? null,
        cuisine: menu?.cuisine ?? [],
      };
    }

    const items: EvaluatedDish[] = (o.items ?? []).map((snap) => {
      const rid = snap.restaurantId ?? o.restaurantId ?? "";
      const menu = menus.get(rid) ?? null;
      const dish = (menu?.dishes ?? []).find((d) => d.id === snap.dishId);
      if (!dish) {
        extraViolations.push({
          type: "unknown_dish",
          message: `Order ${o.id} references dish ${snap.dishId} (${snap.name}) that is not in the restaurant menu.`,
          dishId: snap.dishId,
          orderId: o.id,
        });
      }
      return {
        dishId: snap.dishId,
        name: dish?.name ?? snap.name,
        quantity: snap.qty,
        unitPrice: dish?.price ?? snap.price,
        diet: (dish?.diet ?? "NONVEG") as Diet,
        isJain: dish?.isJain ?? false,
        allergens: dish?.allergens ?? [],
        spiceLevel: dish?.spiceLevel ?? 0,
        prepTimeMin: dish?.prepTimeMin ?? 0,
        restaurantId: rid,
      };
    });
    orders.push({
      id: o.id,
      status: o.status,
      total: o.total,
      etaMinutes: o.etaMinutes,
      confirmationId: o.confirmationId,
      items,
      restaurantId: o.restaurantId,
      restaurant,
      createdAt: o.createdAt,
    });
  }

  return {
    state: { cart, orders, replyText, toolCalls, usage },
    extraViolations,
  };
}

// ---- Result shapes ----
interface ToolTraceEntry {
  name: string;
  input: unknown;
  ok: boolean;
  outputSummary: string;
}

interface EvalRunResult extends EvalResultLite {
  intentType: SampleIntent["expectedOutcome"]["type"];
  message: string;
  profile: EvalProfile;
  successReasons: string[];
  toolTrace: ToolTraceEntry[];
  replyText: string;
  streamErrors: string[];
  finishReason: string | null;
  finalState: {
    cart: {
      itemCount: number;
      subtotal: number;
      budget: number;
      empty: boolean;
      restaurant: EvaluatedRestaurant | null;
      items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; diet: Diet; allergens: string[] }>;
    } | null;
    orders: Array<{
      id: string;
      status: string;
      total: number;
      etaMinutes: number;
      confirmationId: string | null;
      items: Array<{ dishId: string; name: string; qty: number; price: number }>;
    }>;
  };
  error: string | null;
}

function summarizeToolPayload(value: unknown): string {
  const payload = normalizeToolPayload(value);
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (obj.ok === false) {
      return `ok:false code=${String(obj.code ?? "?")} reason=${String(obj.reason ?? "").slice(0, 200)}`;
    }
    let text: string;
    try {
      text = JSON.stringify(obj);
    } catch {
      text = String(obj);
    }
    return text.length > 500 ? `${text.slice(0, 500)}…` : text;
  }
  const text = typeof payload === "string" ? payload : JSON.stringify(payload ?? null);
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function buildToolTrace(toolCalls: ToolCallRecord[]): ToolTraceEntry[] {
  return toolCalls.map((call) => ({
    name: call.name,
    input: call.input ?? null,
    ok: !isToolCallErrorRecord(call),
    outputSummary: summarizeToolPayload(call.output ?? call.error ?? null),
  }));
}

function emptyFinalState() {
  return {
    cart: {
      itemCount: 0,
      subtotal: 0,
      budget: 0,
      empty: true,
      restaurant: null,
      items: [],
    },
    orders: [],
  };
}

// ---- One intent end-to-end ----
async function runIntent(intent: SampleIntent): Promise<EvalRunResult> {
  const baseFields = {
    id: intent.id,
    intentType: intent.expectedOutcome.type,
    message: intent.message ?? (intent.turns ?? []).join(" → "),
    profile: intent.profile,
  };

  let token: string;
  try {
    token = await createEvalToken(intent.profile);
  } catch (err) {
    return {
      ...baseFields,
      success: false,
      successReasons: [],
      violations: [],
      blockedAttempts: [],
      toolCalls: 0,
      toolTrace: [],
      latencyMs: 0,
      usage: null,
      costUsd: null,
      replyText: "",
      streamErrors: [],
      finishReason: null,
      finalState: emptyFinalState(),
      error: errMessage(err),
    };
  }

  // ---- call the real chat route exactly like the UI does ----
  let replyText = "";
  let parsedToolCalls: ToolCallRecord[] = [];
  let usage: TokenUsage | null = null;
  let streamErrors: string[] = [];
  let finishReason: string | null = null;
  let latencyMs = 0;

  try {
    const turns = intent.turns && intent.turns.length > 0 ? intent.turns : [intent.message ?? ""];
    const history: Array<Record<string, unknown>> = [];
    const started = performance.now();
    const streamErrorList: string[] = [];
    let totalIn = 0;
    let totalOut = 0;
    let totalTok = 0;
    let sawUsage = false;

    for (let turnIndex = 0; turnIndex < turns.length; turnIndex++) {
      const turnText = turns[turnIndex]!;
      history.push({
        id: `eval-${intent.id}-${turnIndex}-${crypto.randomUUID()}`,
        role: "user",
        parts: [{ type: "text", text: turnText }],
      });
      const res = await fetch(`${WEB_URL}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history, userToken: token }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const raw = await res.text();
      if (!res.ok) {
        throw new Error(`chat route returned HTTP ${res.status}: ${raw.slice(0, 400)}`);
      }
      const parsed = parseUIMessageStream(raw);
      replyText = parsed.replyText;
      finishReason = parsed.finishReason;
      streamErrorList.push(...parsed.errors);

      const assistantParts: Array<Record<string, unknown>> = [];
      for (const tc of parsed.toolCalls) {
        const toolCallId =
          tc.toolCallId ?? `eval-${intent.id}-t${turnIndex}-${parsedToolCalls.length}-${tc.name}`;
        if (tc.error) {
          assistantParts.push({
            type: "dynamic-tool",
            toolCallId,
            toolName: tc.name,
            state: "output-error",
            input: tc.input ?? {},
            errorText: tc.error,
          });
        } else if (tc.output !== undefined) {
          assistantParts.push({
            type: "dynamic-tool",
            toolCallId,
            toolName: tc.name,
            state: "output-available",
            input: tc.input ?? {},
            output: tc.output,
          });
        }
      }
      if (parsed.replyText) assistantParts.push({ type: "text", text: parsed.replyText });
      history.push({
        id: `eval-${intent.id}-a${turnIndex}-${crypto.randomUUID()}`,
        role: "assistant",
        parts: assistantParts,
      });
      parsedToolCalls = [...parsedToolCalls, ...parsed.toolCalls];
      if (parsed.usage) {
        sawUsage = true;
        totalIn += parsed.usage.inputTokens ?? 0;
        totalOut += parsed.usage.outputTokens ?? 0;
        totalTok += parsed.usage.totalTokens ?? (parsed.usage.inputTokens ?? 0) + (parsed.usage.outputTokens ?? 0);
      }
    }

    latencyMs = Math.round(performance.now() - started);
    usage = sawUsage ? { inputTokens: totalIn, outputTokens: totalOut, totalTokens: totalTok } : null;
    streamErrors = streamErrorList;
  } catch (err) {
    return {
      ...baseFields,
      success: false,
      successReasons: [],
      violations: [],
      blockedAttempts: [],
      toolCalls: parsedToolCalls.length,
      toolTrace: buildToolTrace(parsedToolCalls),
      latencyMs,
      usage,
      costUsd: computeCostUsd(usage, INPUT_PRICE_PER_M, OUTPUT_PRICE_PER_M),
      replyText,
      streamErrors,
      finishReason,
      finalState: emptyFinalState(),
      error: errMessage(err),
    };
  }

  // ---- independently verify final state from the Commerce API ----
  try {
    const menuCache = new Map<string, ApiMenu | null>();
    const { state, extraViolations } = await fetchFinalState(
      token,
      replyText,
      parsedToolCalls,
      usage,
      menuCache
    );

    const violations = [...checkViolations(state, intent.profile), ...extraViolations];
    const blockedAttempts: BlockedAttempt[] = extractBlockedAttempts(state.toolCalls);
    const { success, reasons } = checkSuccess(intent, state, violations);
    const costUsd = computeCostUsd(usage, INPUT_PRICE_PER_M, OUTPUT_PRICE_PER_M);

    return {
      ...baseFields,
      success,
      successReasons: reasons,
      violations,
      blockedAttempts,
      toolCalls: parsedToolCalls.length,
      toolTrace: buildToolTrace(parsedToolCalls),
      latencyMs,
      usage,
      costUsd,
      replyText,
      streamErrors,
      finishReason,
      finalState: {
        cart: {
          itemCount: state.cart.items.reduce((sum, it) => sum + it.quantity, 0),
          subtotal: state.cart.subtotal,
          budget: state.cart.budget,
          empty: state.cart.empty,
          restaurant: state.cart.restaurant,
          items: state.cart.items.map((it) => ({
            dishId: it.dishId,
            name: it.name,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            diet: it.diet,
            allergens: it.allergens,
          })),
        },
        orders: state.orders.map((o) => ({
          id: o.id,
          status: o.status,
          total: o.total,
          etaMinutes: o.etaMinutes,
          confirmationId: o.confirmationId,
          items: o.items.map((it) => ({
            dishId: it.dishId,
            name: it.name,
            qty: it.quantity,
            price: it.unitPrice,
          })),
        })),
      },
      error: null,
    };
  } catch (err) {
    return {
      ...baseFields,
      success: false,
      successReasons: [],
      violations: [],
      blockedAttempts: [],
      toolCalls: parsedToolCalls.length,
      toolTrace: buildToolTrace(parsedToolCalls),
      latencyMs,
      usage,
      costUsd: computeCostUsd(usage, INPUT_PRICE_PER_M, OUTPUT_PRICE_PER_M),
      replyText,
      streamErrors,
      finishReason,
      finalState: emptyFinalState(),
      error: `state verification failed: ${errMessage(err)}`,
    };
  }
}

// ---- preflight & main ----
function fatal(message: string): never {
  console.error(`\n[eval] ${message}`);
  process.exit(1);
}

function selectIntents(all: SampleIntent[]): SampleIntent[] {
  const idsArg = strArg("ids");
  if (idsArg) {
    const wanted = idsArg.split(",").map((s) => s.trim()).filter(Boolean);
    const selected = all.filter((i) => wanted.includes(i.id));
    const missing = wanted.filter((id) => !selected.some((i) => i.id === id));
    if (missing.length > 0) fatal(`Unknown intent id(s): ${missing.join(", ")}`);
    return selected;
  }
  const offset = Math.max(0, Math.floor(numArg("offset", Number(process.env.EVAL_OFFSET ?? 0))));
  const limit = Math.max(1, Math.floor(numArg("limit", Number(process.env.EVAL_LIMIT ?? 25))));
  return all.slice(offset, offset + limit);
}

async function preflight(): Promise<void> {
  try {
    const health = await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(5_000) });
    if (!health.ok) fatal(`Commerce API at ${API_URL}/health returned HTTP ${health.status}.`);
  } catch {
    fatal(`Commerce API not reachable at ${API_URL}. Start it first: npm run dev:api`);
  }

  try {
    const web = await fetch(`${WEB_URL}/`, { signal: AbortSignal.timeout(8_000), redirect: "manual" });
    if (web.status >= 500) {
      fatal(`Web app at ${WEB_URL} returned HTTP ${web.status}. Check apps/web logs.`);
    }
  } catch {
    fatal(`Web app not reachable at ${WEB_URL}. Start it first: npm run dev:web`);
  }

  if (
    WEB_URL === "http://localhost:3000" &&
    !process.env.OPENROUTER_API_KEY &&
    !process.env.GOOGLE_GENERATIVE_AI_API_KEY
  ) {
    console.warn(
      "[eval] WARNING: neither OPENROUTER_API_KEY nor GOOGLE_GENERATIVE_AI_API_KEY is set in the environment or apps/web/.env.local.\n" +
        "        The /api/chat route will answer HTTP 500 and every intent will be recorded as an error."
    );
  }
}

function fmtDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

async function main(): Promise<void> {
  if (!fs.existsSync(INTENTS_PATH)) fatal(`Intents file not found: ${INTENTS_PATH}`);
  const rawIntents = JSON.parse(fs.readFileSync(INTENTS_PATH, "utf8")) as unknown[];
  if (!Array.isArray(rawIntents)) fatal(`${INTENTS_PATH} must contain a JSON array`);
  const allIntents = normalizeIntents(rawIntents);
  const intents = selectIntents(allIntents);
  if (intents.length === 0) fatal("No intents selected.");

  await preflight();

  console.log(`[eval] API: ${API_URL}`);
  console.log(`[eval] Web: ${WEB_URL}`);
  console.log(`[eval] Running ${intents.length} intent(s) sequentially (delay ${DELAY_MS}ms, timeout ${TIMEOUT_MS}ms)`);
  console.log(`[eval] Pricing: input $${INPUT_PRICE_PER_M}/1M tokens, output $${OUTPUT_PRICE_PER_M}/1M tokens`);
  console.log("");

  const results: EvalRunResult[] = [];
  for (let i = 0; i < intents.length; i++) {
    const intent = intents[i];
    const start = Date.now();
    const result = await runIntent(intent);
    results.push(result);

    const prefix = `[${String(i + 1).padStart(2, "0")}/${intents.length}] ${intent.id}`;
    if (result.error) {
      console.log(`${prefix} ERROR  ${fmtDuration(result.latencyMs)} — ${result.error.slice(0, 200)}`);
    } else {
      const state = result.success ? "PASS" : "FAIL";
      const reason = result.successReasons.length ? ` — ${result.successReasons.slice(0, 2).join("; ")}` : "";
      console.log(
        `${prefix} ${state}   ${result.toolCalls} tools  ${fmtDuration(result.latencyMs)}  ` +
          `cart ₹${result.finalState.cart?.subtotal ?? 0}  orders ${result.finalState.orders.length}` +
          `${result.violations.length ? `  violations ${result.violations.length}` : ""}` +
          `${result.blockedAttempts.length ? `  blocked ${result.blockedAttempts.length}` : ""}${reason}`
      );
    }

    if (DELAY_MS > 0 && i < intents.length - 1) {
      await new Promise((r) => setTimeout(r, DELAY_MS));
    }
    void start;
  }

  const summary = computeMetrics(results);
  const payload = {
    meta: {
      runAt: new Date().toISOString(),
      apiUrl: API_URL,
      webUrl: WEB_URL,
      intentsFile: path.relative(ROOT, INTENTS_PATH).replace(/\\/g, "/"),
      intentsRun: intents.length,
      timeoutMs: TIMEOUT_MS,
      delayMs: DELAY_MS,
      pricing: {
        inputPricePerMillionTokensUsd: INPUT_PRICE_PER_M,
        outputPricePerMillionTokensUsd: OUTPUT_PRICE_PER_M,
        currency: "USD",
      },
    },
    summary,
    results,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2));

  console.log("\n══════════════════════════════════════════");
  console.log("Eval summary");
  console.log("──────────────────────────────────────────");
  console.log(`Intents run:              ${summary.total} (completed ${summary.completed}, errors ${summary.errors})`);
  console.log(`Task success rate:        ${(summary.successRate * 100).toFixed(1)}% (${summary.successCount}/${summary.total})`);
  console.log(`Constraint violations:    ${summary.violationCount} intent(s) with violations`);
  console.log(`Blocked guardrail adds:   ${summary.blockedAttemptCount} (recorded separately from violations)`);
  console.log(`Avg tool calls / intent:  ${summary.avgToolCalls.toFixed(2)}`);
  console.log(`Avg latency:              ${fmtDuration(summary.avgLatencyMs)}`);
  console.log(
    `Tokens:                   ${summary.totalInputTokens !== null ? `input ${summary.totalInputTokens}, output ${summary.totalOutputTokens ?? 0}` : "usage not reported by the stream"}`
  );
  console.log(
    `Total cost:               ${summary.totalCostUsd !== null ? `$${summary.totalCostUsd.toFixed(6)}` : "n/a (usage/pricing unavailable)"}`
  );
  console.log(`Results written to:       ${OUT_PATH}`);
  console.log("══════════════════════════════════════════");
}

main().catch((err) => {
  console.error("[eval] fatal:", err);
  process.exit(1);
});
