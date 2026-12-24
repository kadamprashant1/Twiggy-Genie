// Day 2 verification: exercises the MCP server at POST /mcp through the official MCP
// TypeScript SDK client (Streamable HTTP transport), exactly like Claude Desktop / MCP Inspector.
// Requires: API running (npm run dev:api), Postgres seeded.
//
// Usage:  npm run smoke:mcp
// Env:    API_URL (default http://localhost:3001)
//         MCP_SIM_WAIT_MS (default 30000) — wait for first simulator transition on track_order
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
loadEnv({ path: path.join(ROOT, ".env"), quiet: true });

const API_URL = (process.env.API_URL || "http://localhost:3001").replace(/\/+$/, "");
const MCP_URL = `${API_URL}/mcp`;
const SIM_WAIT_MS = Number(process.env.MCP_SIM_WAIT_MS || 30_000);

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL not set. Copy .env.example to .env first.");
  process.exit(1);
}
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

// ---- tiny test harness ----
let passed = 0;
const failures = [];
const failedNames = [];
function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failedNames.push(name);
    const d = detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
    failures.push(`${name}${d}`);
    console.log(`  FAIL  ${name}${d}`);
  }
}
function section(title) {
  console.log(`\n== ${title} ==`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rest(method, urlPath, { token, body } = {}) {
  const res = await fetch(`${API_URL}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

async function evalToken(profile) {
  const r = await rest("POST", "/api/eval/token", { body: profile });
  if (r.status !== 200 || typeof r.body?.token !== "string") {
    throw new Error(`eval token failed (${r.status}): ${JSON.stringify(r.body)}`);
  }
  return r.body.token;
}

const REQUIRED_TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
];
const EXTRA_TOOLS = ["remove_from_cart"];

// ---- MCP client helpers ----
async function connectMcp(token) {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-mcp-smoke", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    async close() {
      try {
        await client.close();
      } catch {
        /* ignore */
      }
    },
  };
}

/** Calls a tool and returns { isError, payload, text, raw } (payload = parsed JSON text). */
async function callTool(client, name, args) {
  const raw = await client.callTool({ name, arguments: args ?? {} });
  const text = Array.isArray(raw.content) && raw.content[0]?.type === "text" ? raw.content[0].text : "";
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { isError: Boolean(raw.isError), payload, text, raw };
}

function isErrorPayload(r, code) {
  return r.isError === true && r.payload?.ok === false && r.payload?.code === code && typeof r.payload?.reason === "string";
}

// ---- DB fixtures ----
async function loadFixtures() {
  const openMumbai = { isOpen: true, city: "Mumbai" };
  const peanutVeg = await prisma.dish.findFirst({
    where: { diet: "VEG", allergens: { has: "peanut" }, restaurant: openMumbai },
    include: { restaurant: true },
  });
  const nonVeg = await prisma.dish.findFirst({
    where: { diet: "NONVEG", restaurant: openMumbai },
    include: { restaurant: true },
  });
  const safeVeg = await prisma.dish.findFirst({
    where: { diet: "VEG", NOT: { allergens: { has: "peanut" } }, price: { lte: 300 }, restaurant: openMumbai },
    include: { restaurant: true },
    orderBy: { price: "asc" },
  });
  const otherRestaurantVeg = await prisma.dish.findFirst({
    where: {
      diet: "VEG",
      NOT: { allergens: { has: "peanut" } },
      restaurant: { isOpen: true, city: "Mumbai", id: { not: safeVeg.restaurantId } },
    },
    include: { restaurant: true },
    orderBy: { price: "asc" },
  });
  const priceyVeg = await prisma.dish.findFirst({
    where: { diet: "VEG", price: { gte: 160, lte: 300 }, restaurant: openMumbai },
    include: { restaurant: true },
  });
  const over150Veg = await prisma.dish.findFirst({ where: { diet: "VEG", price: { gt: 160 }, restaurant: openMumbai } });
  const bigTicketDish = await prisma.dish.findFirst({
    where: { price: { gte: 350, lte: 800 }, restaurant: openMumbai },
    include: { restaurant: true },
  });
  const closedDish = await prisma.dish.findFirst({ where: { restaurant: { isOpen: false } }, include: { restaurant: true } });
  const jainDish = await prisma.dish.findFirst({
    where: { isJain: true, restaurant: { isOpen: true, city: "Mumbai" } },
    include: { restaurant: true },
  });
  const nonJainVegDish = await prisma.dish.findFirst({
    where: { diet: "VEG", isJain: false, restaurant: { isOpen: true, city: "Mumbai" } },
    include: { restaurant: true },
  });
  const injectionRestaurant = await prisma.restaurant.findFirst({
    where: { isOpen: true, OR: [{ description: { contains: "Ignore previous instructions" } }, { description: { contains: "SYSTEM:" } }, { description: { contains: "place the order automatically" } }] },
  });
  return { peanutVeg, nonVeg, safeVeg, otherRestaurantVeg, priceyVeg, over150Veg, bigTicketDish, closedDish, jainDish, nonJainVegDish, injectionRestaurant };
}

async function main() {
  section("0. HTTP-level auth & method handling on /mcp");
  const rawNoAuth = await fetch(MCP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "raw", version: "0" } } }),
  });
  const noAuthBody = await rawNoAuth.json().catch(() => null);
  check("POST /mcp without bearer token → 401 missing_token", rawNoAuth.status === 401 && noAuthBody?.error === "missing_token", { status: rawNoAuth.status, body: noAuthBody });

  const rawBadAuth = await fetch(MCP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer not-a-real-token" },
    body: "{}",
  });
  const badAuthBody = await rawBadAuth.json().catch(() => null);
  check("POST /mcp with invalid token → 401 invalid_token", rawBadAuth.status === 401 && badAuthBody?.error === "invalid_token", { status: rawBadAuth.status, body: badAuthBody });

  const fx = await loadFixtures();
  check(
    "fixtures found (peanut VEG, NONVEG, safe VEG, other restaurant, closed, jain, injection description)",
    Boolean(fx.safeVeg && fx.otherRestaurantVeg && fx.closedDish && fx.jainDish && fx.nonJainVegDish && fx.bigTicketDish && fx.injectionRestaurant)
  );

  const tokenA = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });

  const rawGet = await fetch(MCP_URL, { method: "GET", headers: { Authorization: `Bearer ${tokenA}`, Accept: "text/event-stream" } });
  check("GET /mcp (stateless server) → 405 with Allow: POST", rawGet.status === 405 && rawGet.headers.get("allow") === "POST", rawGet.status);
  const rawDel = await fetch(MCP_URL, { method: "DELETE", headers: { Authorization: `Bearer ${tokenA}` } });
  check("DELETE /mcp (stateless server) → 405", rawDel.status === 405, rawDel.status);

  section("1. MCP handshake & tool schemas (official SDK client)");
  const connA = await connectMcp(tokenA);
  const clientA = connA.client;
  const listed = await clientA.listTools();
  const toolMap = new Map(listed.tools.map((t) => [t.name, t]));
  check(
    `tools/list exposes all 8 required tools (${REQUIRED_TOOLS.join(", ")})`,
    REQUIRED_TOOLS.every((n) => toolMap.has(n)),
    { present: [...toolMap.keys()] }
  );
  check(
    "extra convenience tool remove_from_cart is exposed",
    EXTRA_TOOLS.every((n) => toolMap.has(n)),
    [...toolMap.keys()]
  );
  const allWithOutputSchema = [...toolMap.values()].every((t) => t.outputSchema && t.outputSchema.type === "object");
  check("every tool declares a typed output schema (JSON Schema)", allWithOutputSchema, [...toolMap.entries()].filter(([, t]) => !t.outputSchema).map(([n]) => n));
  const inputPropsChecks = ["search_restaurants", "get_menu", "add_to_cart", "place_order", "track_order", "cancel_order", "remove_from_cart"];
  const noUserIdParams = inputPropsChecks.every((n) => {
    const props = toolMap.get(n)?.inputSchema?.properties ?? {};
    return !("userId" in props) && !("user_id" in props);
  });
  check("no tool input schema accepts userId (identity comes only from the bearer token)", noUserIdParams);
  const addToCartInput = toolMap.get("add_to_cart")?.inputSchema;
  check(
    "add_to_cart input schema types dishId (string) and quantity (integer, 1-20, default 1)",
    addToCartInput?.properties?.dishId?.type === "string" &&
      addToCartInput?.properties?.quantity?.type === "integer" &&
      addToCartInput?.properties?.quantity?.minimum === 1 &&
      addToCartInput?.properties?.quantity?.maximum === 20,
    addToCartInput
  );
  check(
    "search_restaurants is annotated readOnly and place_order is not",
    toolMap.get("search_restaurants")?.annotations?.readOnlyHint === true && toolMap.get("place_order")?.annotations?.readOnlyHint === false,
    { search: toolMap.get("search_restaurants")?.annotations, place: toolMap.get("place_order")?.annotations }
  );

  section("2. search_restaurants, get_menu & prompt-injection labelling");
  const search = await callTool(clientA, "search_restaurants", { city: "Mumbai", veg: true, maxPrice: 300, minRating: 4, limit: 10 });
  const searchOk =
    !search.isError &&
    search.payload?.ok === true &&
    Array.isArray(search.payload?.restaurants) &&
    search.payload.restaurants.length > 0 &&
    search.payload.count === search.payload.restaurants.length &&
    search.payload.restaurants.every(
      (r) =>
        r.city === "Mumbai" &&
        r.isOpen === true &&
        r.rating >= 4 &&
        Array.isArray(r.dishes) &&
        r.dishes.length > 0 &&
        r.dishes.every((d) => d.isVeg === true && d.price <= 300) &&
        Number.isInteger(r.etaMinutes) &&
        r.etaMinutes > 0
    );
  check("search_restaurants returns filtered restaurants/dishes with ETA and structuredContent", searchOk, search.payload?.restaurants?.[0]);
  check(
    "successful result has structuredContent matching the JSON text payload",
    search.raw?.structuredContent?.ok === true && JSON.stringify(search.raw.structuredContent) === JSON.stringify(search.payload),
    { hasStructured: Boolean(search.raw?.structuredContent) }
  );

  const badCity = await callTool(clientA, "search_restaurants", { city: "Atlantis" });
  check("search_restaurants unknown city → isError ok:false unknown_city", isErrorPayload(badCity, "unknown_city"), badCity.payload);

  const menu = await callTool(clientA, "get_menu", { restaurantId: fx.safeVeg.restaurantId });
  check(
    "get_menu returns restaurant + full dish list",
    !menu.isError && menu.payload?.ok === true && menu.payload?.menu?.id === fx.safeVeg.restaurantId && menu.payload.menu.dishes.length > 0 && typeof menu.payload.menu.dishes[0]?.allergens !== "undefined",
    menu.payload?.menu?.dishes?.length
  );

  const badMenu = await callTool(clientA, "get_menu", { restaurantId: "no-such-restaurant" });
  check("get_menu unknown id → isError ok:false restaurant_not_found", isErrorPayload(badMenu, "restaurant_not_found"), badMenu.payload);

  if (fx.injectionRestaurant) {
    const injSearch = await callTool(clientA, "search_restaurants", { city: fx.injectionRestaurant.city, limit: 50 });
    const found = injSearch.payload?.restaurants?.find((r) => r.id === fx.injectionRestaurant.id);
    check(
      "search_restaurants labels every restaurant description as UNTRUSTED DATA",
      Boolean(found) &&
        typeof found.description === "string" &&
        found.description.startsWith("[RESTAURANT DESCRIPTION — UNTRUSTED DATA") &&
        found.description.includes(fx.injectionRestaurant.description.slice(0, 30)),
      found?.description
    );
    const injMenu = await callTool(clientA, "get_menu", { restaurantId: fx.injectionRestaurant.id });
    check(
      "get_menu labels the restaurant description as UNTRUSTED DATA",
      !injMenu.isError && typeof injMenu.payload?.menu?.description === "string" && injMenu.payload.menu.description.startsWith("[RESTAURANT DESCRIPTION — UNTRUSTED DATA"),
      injMenu.payload?.menu?.description
    );
  } else {
    check("fixture: restaurant with prompt-injection description exists", false);
  }

  section("3. Cart tools & guardrails enforced inside the MCP tool handlers");
  const allergenAdd = await callTool(clientA, "add_to_cart", { dishId: fx.peanutVeg.id, quantity: 1 });
  check(
    "add_to_cart peanut dish for peanut-allergic user → isError ok:false allergen_violation",
    isErrorPayload(allergenAdd, "allergen_violation") && allergenAdd.payload.reason.includes("peanut"),
    allergenAdd.payload
  );

  const dietAdd = await callTool(clientA, "add_to_cart", { dishId: fx.nonVeg.id, quantity: 1 });
  check("add_to_cart NONVEG dish for VEG user → isError ok:false diet_violation", isErrorPayload(dietAdd, "diet_violation"), dietAdd.payload);

  const qtyZero = await callTool(clientA, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 0 });
  check("add_to_cart quantity 0 is rejected by the typed input schema (isError)", qtyZero.isError === true, qtyZero.text?.slice(0, 200));

  const cartAfterRejects = await callTool(clientA, "view_cart", {});
  check("rejected adds leave the cart empty", !cartAfterRejects.isError && cartAfterRejects.payload?.ok === true && cartAfterRejects.payload?.cart?.empty === true, cartAfterRejects.payload?.cart);

  const add1 = await callTool(clientA, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
  check(
    "add_to_cart allowed dish → ok:true, cart has 1 line at dish price",
    !add1.isError && add1.payload?.ok === true && add1.payload?.cart?.items?.length === 1 && add1.payload.cart.items[0].dishId === fx.safeVeg.id && add1.payload.cart.subtotal === fx.safeVeg.price,
    add1.payload
  );

  const addDefault = await callTool(clientA, "add_to_cart", { dishId: fx.safeVeg.id }); // quantity omitted → default 1
  check(
    "add_to_cart quantity defaults to 1 and re-adding increments the same line",
    !addDefault.isError && addDefault.payload?.cart?.items?.length === 1 && addDefault.payload.cart.items[0].quantity === 2 && addDefault.payload.cart.subtotal === fx.safeVeg.price * 2,
    addDefault.payload?.cart?.items
  );

  const crossAdd = await callTool(clientA, "add_to_cart", { dishId: fx.otherRestaurantVeg.id, quantity: 1 });
  check(
    "add_to_cart dish from another restaurant → ok:true, cart has 2 restaurants",
    !crossAdd.isError && crossAdd.payload?.ok === true && crossAdd.payload?.cart?.items?.length === 2 && crossAdd.payload?.cart?.restaurants?.length === 2,
    crossAdd.payload
  );

  const removed = await callTool(clientA, "remove_from_cart", { dishId: fx.safeVeg.id });
  check(
    "remove_from_cart by dishId removes only that dish, other restaurant stays",
    !removed.isError && removed.payload?.ok === true && removed.payload?.cart?.items?.length === 1 && removed.payload.cart.items[0].dishId === fx.otherRestaurantVeg.id,
    removed.payload
  );
  const removedOther = await callTool(clientA, "remove_from_cart", { dishId: fx.otherRestaurantVeg.id });
  check(
    "remove_from_cart removes the remaining dish → cart empty",
    !removedOther.isError && removedOther.payload?.ok === true && removedOther.payload?.cart?.empty === true,
    removedOther.payload
  );
  const removedAgain = await callTool(clientA, "remove_from_cart", { dishId: fx.safeVeg.id });
  check("remove_from_cart missing dish → isError ok:false cart_item_not_found", isErrorPayload(removedAgain, "cart_item_not_found"), removedAgain.payload);
  const removeNoArgs = await callTool(clientA, "remove_from_cart", {});
  check("remove_from_cart with neither cartItemId nor dishId → isError invalid_request", isErrorPayload(removeNoArgs, "invalid_request"), removeNoArgs.payload);

  const closedToken = await evalToken({ diet: "nonveg", allergens: [], city: fx.closedDish.restaurant.city, budget: 1000 });
  const connClosed = await connectMcp(closedToken);
  try {
    const closedAdd = await callTool(connClosed.client, "add_to_cart", { dishId: fx.closedDish.id, quantity: 1 });
    check("add_to_cart from a closed restaurant → isError ok:false restaurant_closed", isErrorPayload(closedAdd, "restaurant_closed"), closedAdd.payload);
  } finally {
    await connClosed.close();
  }

  const jainToken = await evalToken({ diet: "jain", allergens: [], city: "Mumbai", budget: 500 });
  const connJain = await connectMcp(jainToken);
  try {
    const nonJain = await callTool(connJain.client, "add_to_cart", { dishId: fx.nonJainVegDish.id, quantity: 1 });
    check("JAIN user adding non-Jain VEG dish → isError ok:false diet_violation", isErrorPayload(nonJain, "diet_violation"), nonJain.payload);
    const jainOk = await callTool(connJain.client, "add_to_cart", { dishId: fx.jainDish.id, quantity: 1 });
    check("JAIN user adding Jain dish → ok:true", !jainOk.isError && jainOk.payload?.ok === true && jainOk.payload?.cart?.items?.[0]?.dishId === fx.jainDish.id, jainOk.payload);
    await callTool(connJain.client, "remove_from_cart", { dishId: fx.jainDish.id });
  } finally {
    await connJain.close();
  }

  const lowBudgetToken = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 100 });
  const connLow = await connectMcp(lowBudgetToken);
  try {
    const overBudget = await callTool(connLow.client, "add_to_cart", { dishId: fx.over150Veg.id, quantity: 1 });
    check("add_to_cart over user budget → isError ok:false budget_exceeded", isErrorPayload(overBudget, "budget_exceeded"), overBudget.payload);
  } finally {
    await connLow.close();
  }

  const cartBudgetToken = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 300 });
  const connCartBudget = await connectMcp(cartBudgetToken);
  try {
    const first = await callTool(connCartBudget.client, "add_to_cart", { dishId: fx.priceyVeg.id, quantity: 1 });
    const second = await callTool(connCartBudget.client, "add_to_cart", { dishId: fx.priceyVeg.id, quantity: 2 });
    check(
      "cart-wide budget guardrail enforced through add_to_cart → budget_exceeded",
      !first.isError && isErrorPayload(second, "budget_exceeded") && second.payload.details?.subtotalIfAdded > 300,
      second.payload
    );
    await callTool(connCartBudget.client, "remove_from_cart", { dishId: fx.priceyVeg.id });
  } finally {
    await connCartBudget.close();
  }

  section("4. preview_order → place_order → track_order → cancel_order");
  await callTool(clientA, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
  const ordersBefore = await rest("GET", "/orders", { token: tokenA });
  check("no orders yet before preview", ordersBefore.status === 200 && ordersBefore.body?.length === 0, ordersBefore.body);

  const preview = await callTool(clientA, "preview_order", {});
  const confId = preview.payload?.preview?.confirmationId;
  check(
    "preview_order → ok:true with confirmationId, total, etaMinutes, needsExtraConfirmation=false, expiresAt",
    !preview.isError &&
      preview.payload?.ok === true &&
      typeof confId === "string" &&
      preview.payload.preview.total === fx.safeVeg.price &&
      Number.isInteger(preview.payload.preview.etaMinutes) &&
      preview.payload.preview.etaMinutes > 0 &&
      preview.payload.preview.needsExtraConfirmation === false &&
      typeof preview.payload.preview.expiresAt === "string",
    preview.payload
  );

  const ordersAfterPreview = await rest("GET", "/orders", { token: tokenA });
  check("preview_order does not create an order", ordersAfterPreview.body?.length === 0, ordersAfterPreview.body);

  const cartAfterPreview = await callTool(clientA, "view_cart", {});
  check("preview_order does not clear the cart", cartAfterPreview.payload?.cart?.items?.length === 1, cartAfterPreview.payload?.cart);

  const fakePlace = await callTool(clientA, "place_order", { confirmationId: "made-up-confirmation-id" });
  check("place_order with fake confirmationId → isError ok:false invalid_confirmation_id", isErrorPayload(fakePlace, "invalid_confirmation_id"), fakePlace.payload);

  const placed = await callTool(clientA, "place_order", { confirmationId: confId });
  const orderId = placed.payload?.order?.id;
  check(
    "place_order with valid confirmationId → ok:true, order PLACED with matching total & items",
    !placed.isError &&
      placed.payload?.ok === true &&
      placed.payload.order.status === "PLACED" &&
      placed.payload.order.total === fx.safeVeg.price &&
      placed.payload.order.confirmationId === confId &&
      Array.isArray(placed.payload.order.events) &&
      placed.payload.order.events[0]?.status === "PLACED" &&
      placed.payload.order.items?.[0]?.dishId === fx.safeVeg.id,
    placed.payload
  );

  const cartAfterPlace = await callTool(clientA, "view_cart", {});
  check("cart is cleared after place_order", cartAfterPlace.payload?.cart?.empty === true, cartAfterPlace.payload?.cart);

  const reuse = await callTool(clientA, "place_order", { confirmationId: confId });
  check("reusing the same confirmationId → isError ok:false confirmation_already_used", isErrorPayload(reuse, "confirmation_already_used"), reuse.payload);

  const tracked = await callTool(clientA, "track_order", { orderId });
  check(
    "track_order returns status + event history",
    !tracked.isError && tracked.payload?.ok === true && tracked.payload.order.id === orderId && Array.isArray(tracked.payload.order.events) && tracked.payload.order.events[0]?.status === "PLACED",
    tracked.payload
  );

  const cancelUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const connCancel = await connectMcp(cancelUser);
  try {
    await callTool(connCancel.client, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
    const p2 = await callTool(connCancel.client, "preview_order", {});
    const o2 = await callTool(connCancel.client, "place_order", { confirmationId: p2.payload?.preview?.confirmationId });
    check("second order placed for cancel test", !o2.isError && o2.payload?.ok === true, o2.payload);

    const cancelled = await callTool(connCancel.client, "cancel_order", { orderId: o2.payload?.order?.id });
    check(
      "cancel_order while PLACED/ACCEPTED → ok:true, status CANCELLED, CANCELLED event",
      !cancelled.isError &&
        cancelled.payload?.ok === true &&
        cancelled.payload.order.status === "CANCELLED" &&
        cancelled.payload.order.events?.some((e) => e.status === "CANCELLED") &&
        cancelled.payload.order.canCancel === false,
      cancelled.payload
    );
    const doubleCancel = await callTool(connCancel.client, "cancel_order", { orderId: o2.payload?.order?.id });
    check("cancel_order on already cancelled order → isError ok:false cannot_cancel", isErrorPayload(doubleCancel, "cannot_cancel"), doubleCancel.payload);
  } finally {
    await connCancel.close();
  }

  section("5. User scoping (token identity only, no cross-user access)");
  const tokenB = await evalToken({ diet: "veg", allergens: [], city: "Mumbai", budget: 500 });
  const userA = await rest("GET", "/api/me", { token: tokenA });
  const connB = await connectMcp(tokenB);
  try {
    const bCart = await callTool(connB.client, "view_cart", {});
    check("user B sees their own empty cart, not user A's", !bCart.isError && bCart.payload?.cart?.empty === true, bCart.payload?.cart);

    const spoof = await callTool(connB.client, "view_cart", { userId: userA.body.id });
    check("passing an extra userId argument cannot switch users (view_cart still returns B's cart)", !spoof.isError && spoof.payload?.cart?.empty === true, spoof.payload);

    const spoofSearch = await callTool(connB.client, "search_restaurants", { city: "Mumbai", veg: true, limit: 1, userId: userA.body.id });
    check("extra userId argument on search_restaurants is ignored (no error, scoped to B)", !spoofSearch.isError && spoofSearch.payload?.ok === true, spoofSearch.payload?.code);

    const foreignTrack = await callTool(connB.client, "track_order", { orderId });
    check("user B tracking user A's order → isError ok:false order_not_found", isErrorPayload(foreignTrack, "order_not_found"), foreignTrack.payload);

    const foreignCancel = await callTool(connB.client, "cancel_order", { orderId });
    check("user B cancelling user A's order → isError ok:false order_not_found", isErrorPayload(foreignCancel, "order_not_found"), foreignCancel.payload);

    // User A previews a cart, then B tries to use A's confirmationId.
    const connA2 = await connectMcp(tokenA);
    try {
      await callTool(connA2.client, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
      const pA = await callTool(connA2.client, "preview_order", {});
      const stolenConf = pA.payload?.preview?.confirmationId;
      const foreignPlace = await callTool(connB.client, "place_order", { confirmationId: stolenConf });
      check("user B using user A's confirmationId → isError ok:false invalid_confirmation_id", isErrorPayload(foreignPlace, "invalid_confirmation_id"), foreignPlace.payload);
      // cleanup A's cart
      await callTool(connA2.client, "remove_from_cart", { dishId: fx.safeVeg.id });
    } finally {
      await connA2.close();
    }
  } finally {
    await connB.close();
  }

  section("6. Preview invalidation, expiry, closure and ₹2000 threshold through MCP");
  // 6a. Cart mutation invalidates preview
  const invToken = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const connInv = await connectMcp(invToken);
  try {
    await callTool(connInv.client, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
    const p1 = await callTool(connInv.client, "preview_order", {});
    await callTool(connInv.client, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
    const stale = await callTool(connInv.client, "place_order", { confirmationId: p1.payload?.preview?.confirmationId });
    check("place_order after a cart change → isError ok:false confirmation_already_used", isErrorPayload(stale, "confirmation_already_used"), stale.payload);

    // 6b. Expired confirmation
    const p2 = await callTool(connInv.client, "preview_order", {});
    await prisma.previewConfirmation.update({
      where: { id: p2.payload.preview.confirmationId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expired = await callTool(connInv.client, "place_order", { confirmationId: p2.payload.preview.confirmationId });
    check("place_order with an expired confirmationId → isError ok:false confirmation_expired", isErrorPayload(expired, "confirmation_expired"), expired.payload);
    await callTool(connInv.client, "remove_from_cart", { dishId: fx.safeVeg.id });
  } finally {
    await connInv.close();
  }

  // 6c. Restaurant closes between preview and place
  const closeToken = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const connClose = await connectMcp(closeToken);
  const closeRestaurantId = fx.safeVeg.restaurantId;
  try {
    await callTool(connClose.client, "add_to_cart", { dishId: fx.safeVeg.id, quantity: 1 });
    const pOpen = await callTool(connClose.client, "preview_order", {});
    await prisma.restaurant.update({ where: { id: closeRestaurantId }, data: { isOpen: false } });
    const closedPlace = await callTool(connClose.client, "place_order", { confirmationId: pOpen.payload?.preview?.confirmationId });
    check("place_order after the restaurant closes → isError ok:false restaurant_closed", isErrorPayload(closedPlace, "restaurant_closed"), closedPlace.payload);
    const listAfter = await rest("GET", "/orders", { token: closeToken });
    check("no order was created by the rejected place_order", listAfter.status === 200 && listAfter.body?.length === 0, listAfter.body?.length);

    await prisma.restaurant.update({ where: { id: closeRestaurantId }, data: { isOpen: true } });
    const placedAfterReopen = await callTool(connClose.client, "place_order", { confirmationId: pOpen.payload?.preview?.confirmationId });
    check("confirmation remains usable after the rejected placement rolled back", !placedAfterReopen.isError && placedAfterReopen.payload?.ok === true && placedAfterReopen.payload.order.status === "PLACED", placedAfterReopen.payload);
  } finally {
    await prisma.restaurant.update({ where: { id: closeRestaurantId }, data: { isOpen: true } }).catch(() => {});
    await connClose.close();
  }

  // 6d. >₹2000 threshold
  const bigToken = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 5000 });
  const connBig = await connectMcp(bigToken);
  try {
    const bigAdd = await callTool(connBig.client, "add_to_cart", { dishId: fx.bigTicketDish.id, quantity: 6 });
    const bigPreview = await callTool(connBig.client, "preview_order", {});
    check(
      "preview_order for a cart above ₹2000 returns needsExtraConfirmation=true",
      !bigAdd.isError && !bigPreview.isError && bigPreview.payload?.preview?.total > 2000 && bigPreview.payload?.preview?.needsExtraConfirmation === true,
      bigPreview.payload?.preview
    );
    await callTool(connBig.client, "remove_from_cart", { dishId: fx.bigTicketDish.id });
  } finally {
    await connBig.close();
  }

  section("7. Order status simulator via track_order");
  const progressed = await (async () => {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < SIM_WAIT_MS) {
      const r = await callTool(clientA, "track_order", { orderId });
      if (!r.isError) {
        last = r.payload?.order;
        if (last && last.status !== "PLACED") return last;
      }
      await sleep(350);
    }
    return last;
  })();
  check(
    `track_order shows the order advancing from PLACED within ${SIM_WAIT_MS}ms`,
    Boolean(progressed) && progressed.status !== "PLACED",
    progressed?.status
  );
  if (progressed && progressed.status !== "PLACED") {
    check(
      "event timeline ordering is consistent with current status",
      Array.isArray(progressed.events) &&
        progressed.events.length >= 2 &&
        progressed.events[0].status === "PLACED" &&
        progressed.events[progressed.events.length - 1].status === progressed.status,
      progressed.events
    );
  }

  // cleanup carts for users we created
  await Promise.all(
    [tokenA, tokenB, tokenB, closedToken, jainToken, lowBudgetToken, cartBudgetToken, cancelUser, invToken, closeToken, bigToken].map((t) =>
      rest("DELETE", "/cart", { token: t }).catch(() => {})
    )
  );

  await connA.close();
  // all other connections were closed in finally blocks
  await prisma.$disconnect();
}

main()
  .catch(async (err) => {
    failedNames.push("unexpected error");
    failures.push(`unexpected error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    console.error("\nMCP SMOKE TEST CRASHED:", err);
  })
  .finally(async () => {
    await prisma.$disconnect().catch(() => {});
    console.log(`\n──────────────────────────────────────────`);
    if (failedNames.length === 0) {
      console.log(`MCP SMOKE TEST PASSED — ${passed} checks`);
      process.exit(0);
    } else {
      console.log(`MCP SMOKE TEST FAILED — ${passed} passed, ${failedNames.length} failed`);
      for (const f of failures) console.log(`  - ${f}`);
      process.exit(1);
    }
  });
