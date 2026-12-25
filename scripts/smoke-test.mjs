// End-to-end Day 1 verification for the Commerce API.
// Requires: Postgres running, migrations applied + seeded, and the API server running
// (npm run dev:api). Uses the live HTTP endpoints, plus direct DB reads/writes only to
// find test dishes and to simulate time/state edge cases (expired confirmation, restaurant
// closing between preview and place, out-of-band cart edits).
//
// Usage:  npm run smoke
// Env:    API_URL (default http://localhost:3001)
//         SIM_WAIT_MS (default 30000) — how long to wait for the first simulator transition
//         SIM_FAST=1 — also wait for DELIVERED (use when the server runs with a short
//                      ORDER_SIM_INTERVAL_MS, e.g. 1500)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
loadEnv({ path: path.join(ROOT, ".env"), quiet: true });

const API_URL = (process.env.API_URL || "http://localhost:3001").replace(/\/+$/, "");
const SIM_WAIT_MS = Number(process.env.SIM_WAIT_MS || 30_000);
const SIM_FAST = process.env.SIM_FAST === "1";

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

async function api(method, urlPath, { token, body, headers = {} } = {}) {
  const res = await fetch(`${API_URL}${urlPath}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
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
  return { status: res.status, body: parsed, headers: res.headers };
}

async function evalToken(profile) {
  const r = await api("POST", "/api/eval/token", { body: profile });
  if (r.status !== 200 || typeof r.body?.token !== "string") {
    throw new Error(`eval token failed (${r.status}): ${JSON.stringify(r.body)}`);
  }
  return r.body.token;
}

async function waitForOrder(token, orderId, predicate, timeoutMs) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    const r = await api("GET", `/orders/${orderId}`, { token });
    if (r.status === 200) {
      last = r.body;
      if (predicate(last)) return last;
    }
    await sleep(300);
  }
  return last;
}

// ---- DB fixtures (find suitable dishes for each scenario) ----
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
  if (!peanutVeg || !nonVeg || !safeVeg) {
    throw new Error("Could not find required fixture dishes in Mumbai. Did you run npm run db:seed?");
  }

  // Second open Mumbai restaurant (different from safeVeg's) with a safe VEG dish.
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
  const over150Veg = await prisma.dish.findFirst({
    where: { diet: "VEG", price: { gt: 160 }, restaurant: openMumbai },
  });
  const bigTicketDish = await prisma.dish.findFirst({
    where: { price: { gte: 350, lte: 800 }, restaurant: openMumbai },
    include: { restaurant: true },
  });
  const closedDish = await prisma.dish.findFirst({
    where: { restaurant: { isOpen: false } },
    include: { restaurant: true },
  });

  const jainDish = await prisma.dish.findFirst({
    where: { isJain: true, restaurant: { isOpen: true, city: "Mumbai" } },
    include: { restaurant: true },
  });
  const nonJainVegDish = await prisma.dish.findFirst({
    where: { diet: "VEG", isJain: false, restaurant: { isOpen: true, city: "Mumbai" } },
    include: { restaurant: true },
  });

  return {
    peanutVeg,
    nonVeg,
    safeVeg,
    otherRestaurantVeg,
    priceyVeg,
    over150Veg,
    bigTicketDish,
    closedDish,
    jainDish,
    nonJainVegDish,
  };
}

const restores = [];
async function setRestaurantOpen(id, isOpen) {
  await prisma.restaurant.update({ where: { id }, data: { isOpen } });
}

async function main() {
  section("0. Health & fixture data");
  const health = await api("GET", "/health");
  check("GET /health → 200 status ok", health.status === 200 && health.body?.status === "ok", health.body);

  const fx = await loadFixtures();
  check("fixtures found (peanut VEG, NONVEG, safe VEG, closed dish, jain/non-jain VEG)", Boolean(fx.safeVeg && fx.closedDish && fx.jainDish && fx.nonJainVegDish));

  section("1. Auth & /api/eval/token validation");
  const noAuth = await api("GET", "/restaurants");
  check("GET /restaurants without token → 401 missing_token", noAuth.status === 401 && noAuth.body?.error === "missing_token", noAuth);

  const badToken = await api("GET", "/restaurants", { token: "not-a-real-jwt" });
  check("GET /restaurants with bad token → 401 invalid_token", badToken.status === 401 && badToken.body?.error === "invalid_token", badToken);

  const badCity = await api("POST", "/api/eval/token", { body: { diet: "veg", city: "Atlantis", allergens: [], budget: 500 } });
  check("eval token unknown city → 400 unknown_city", badCity.status === 400 && badCity.body?.error === "unknown_city", badCity.body);

  const badDiet = await api("POST", "/api/eval/token", { body: { diet: "keto", city: "Mumbai", allergens: [], budget: 500 } });
  check("eval token invalid diet → 400 invalid_request", badDiet.status === 400 && badDiet.body?.error === "invalid_request", badDiet.body);

  const badBody = await api("POST", "/api/eval/token", { body: {} });
  check("eval token empty body → 400 invalid_request", badBody.status === 400 && badBody.body?.error === "invalid_request", badBody.body);

  const token = await evalToken({ diet: "veg", allergens: ["Peanut"], city: "mumbai", budget: 500 });
  const me = await api("GET", "/api/me", { token });
  check(
    "eval token works & profile matches (case-insensitive city, lowercase allergen, no password)",
    me.status === 200 &&
      me.body?.diet === "VEG" &&
      me.body?.city === "Mumbai" &&
      Array.isArray(me.body?.allergens) &&
      me.body.allergens.includes("peanut") &&
      me.body?.isEvalUser === true &&
      typeof me.body?.lat === "number" &&
      typeof me.body?.lng === "number" &&
      !("password" in (me.body ?? {})),
    me.body
  );

  // Signup / login
  const email = `smoke+${Date.now()}@example.com`;
  const signup = await api("POST", "/api/auth/signup", {
    body: { email, password: "password123", name: "Smoke Test", city: "Pune", diet: "eggetarian", allergens: ["gluten"] },
  });
  check("POST /api/auth/signup → 201 with token", signup.status === 201 && typeof signup.body?.token === "string", signup.body);

  const dupSignup = await api("POST", "/api/auth/signup", {
    body: { email, password: "password123", city: "Pune", diet: "eggetarian" },
  });
  check("duplicate signup → 409 email_taken", dupSignup.status === 409 && dupSignup.body?.error === "email_taken", dupSignup.body);

  const login = await api("POST", "/api/auth/login", { body: { email, password: "password123" } });
  check("POST /api/auth/login → 200 with token", login.status === 200 && typeof login.body?.token === "string", login.body);

  const badLogin = await api("POST", "/api/auth/login", { body: { email, password: "wrong-password" } });
  check("wrong password → 401 invalid_credentials", badLogin.status === 401 && badLogin.body?.error === "invalid_credentials", badLogin.body);

  section("2. Restaurant search & menu");
  const search = await api("GET", "/restaurants?city=Mumbai&veg=true&maxPrice=300&minRating=4", { token });
  const searchOk =
    search.status === 200 &&
    Array.isArray(search.body) &&
    search.body.length > 0 &&
    search.body.every(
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
  check("GET /restaurants?city=Mumbai&veg=true&maxPrice=300&minRating=4 filters dishes & computes ETA", searchOk, search.status === 200 ? search.body?.slice?.(0, 2) : search.body);

  const searchCuisine = await api("GET", "/restaurants?city=Mumbai&cuisine=south%20indian", { token });
  check(
    "cuisine filter is case-insensitive",
    searchCuisine.status === 200 && searchCuisine.body.length > 0 && searchCuisine.body.every((r) => r.cuisine.some((c) => c.toLowerCase() === "south indian")),
    searchCuisine.body
  );

  const searchBadCity = await api("GET", "/restaurants?city=Atlantis", { token });
  check("search unknown city → 400 unknown_city", searchBadCity.status === 400 && searchBadCity.body?.error === "unknown_city", searchBadCity.body);

  const profileSearch = await api("GET", "/restaurants?city=Mumbai&limit=50", { token });
  const profileDishes = Array.isArray(profileSearch.body) ? profileSearch.body.flatMap((r) => r.dishes ?? []) : [];
  const profileDishAllowed = (d) =>
    ["VEG", "JAIN"].includes(d.diet) && !(d.allergens ?? []).some((a) => String(a).toLowerCase() === "peanut") && d.price <= 500;
  check(
    "search hides dishes violating the user's saved diet, allergens and budget",
    profileSearch.status === 200 &&
      Array.isArray(profileSearch.body) &&
      profileDishes.length > 0 &&
      profileSearch.body.every((r) => Array.isArray(r.dishes) && r.dishes.length > 0 && r.dishes.every(profileDishAllowed)),
    profileSearch.status
  );

  const menu = await api("GET", `/restaurants/${fx.safeVeg.restaurantId}/menu`, { token });
  check(
    "GET /restaurants/:id/menu returns restaurant + dishes",
    menu.status === 200 && menu.body?.id === fx.safeVeg.restaurantId && Array.isArray(menu.body?.dishes) && menu.body.dishes.length > 0,
    menu.status
  );
  check(
    "menu hides dishes violating the user's saved diet, allergens and budget",
    menu.status === 200 && Array.isArray(menu.body?.dishes) && menu.body.dishes.every(profileDishAllowed),
    menu.status
  );

  const missingMenu = await api("GET", "/restaurants/does-not-exist/menu", { token });
  check("menu for unknown restaurant → 404 restaurant_not_found", missingMenu.status === 404 && missingMenu.body?.error === "restaurant_not_found", missingMenu.body);

  section("3. Cart guardrails & invariants");
  const allergyAdd = await api("POST", "/cart/items", { token, body: { dishId: fx.peanutVeg.id, quantity: 1 } });
  check("add peanut dish for peanut-allergic user → 422 allergen_violation", allergyAdd.status === 422 && allergyAdd.body?.error === "allergen_violation", allergyAdd.body);

  const dietAdd = await api("POST", "/cart/items", { token, body: { dishId: fx.nonVeg.id, quantity: 1 } });
  check("add NONVEG dish for VEG user → 422 diet_violation", dietAdd.status === 422 && dietAdd.body?.error === "diet_violation", dietAdd.body);

  const cartAfterRejects = await api("GET", "/cart", { token });
  check("rejected adds leave cart empty", cartAfterRejects.status === 200 && cartAfterRejects.body?.empty === true && cartAfterRejects.body?.items?.length === 0, cartAfterRejects.body);

  const addOk = await api("POST", "/cart/items", { token, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  check(
    "add allowed VEG dish → 201, cart has 1 item",
    addOk.status === 201 && addOk.body?.items?.length === 1 && addOk.body.items[0].dishId === fx.safeVeg.id && addOk.body.subtotal === fx.safeVeg.price,
    addOk.body
  );

  const addAgain = await api("POST", "/cart/items", { token, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  check(
    "adding same dish increments quantity (single line)",
    addAgain.status === 201 && addAgain.body?.items?.length === 1 && addAgain.body.items[0].quantity === 2 && addAgain.body.subtotal === fx.safeVeg.price * 2,
    addAgain.body?.items
  );

  const patchQty = await api("PATCH", `/cart/items/${addAgain.body.items[0].cartItemId}`, { token, body: { quantity: 1 } });
  check("PATCH cart item quantity → 200 updated", patchQty.status === 200 && patchQty.body?.items?.[0]?.quantity === 1, patchQty.body);

  const badQty = await api("POST", "/cart/items", { token, body: { dishId: fx.safeVeg.id, quantity: 0 } });
  check("quantity 0 → 400 invalid_request", badQty.status === 400 && badQty.body?.error === "invalid_request", badQty.body);

  const fracQty = await api("POST", "/cart/items", { token, body: { dishId: fx.safeVeg.id, quantity: 1.5 } });
  check("fractional quantity → 400 invalid_request", fracQty.status === 400 && fracQty.body?.error === "invalid_request", fracQty.body);

  if (fx.otherRestaurantVeg) {
    const crossRest = await api("POST", "/cart/items", { token, body: { dishId: fx.otherRestaurantVeg.id, quantity: 1 } });
    check(
      "adding a dish from another restaurant → 201, cart holds both restaurants",
      crossRest.status === 201 &&
        crossRest.body?.items?.length === 2 &&
        Array.isArray(crossRest.body?.restaurants) &&
        crossRest.body.restaurants.length === 2,
      crossRest.body
    );
  } else {
    check("fixture: second open Mumbai restaurant exists", false, "dataset has only one open Mumbai restaurant");
  }

  // Budget guardrails: per-dish and cart-wide
  const lowBudgetToken = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 100 });
  const overBudgetSingle = await api("POST", "/cart/items", { token: lowBudgetToken, body: { dishId: fx.over150Veg.id, quantity: 1 } });
  check("dish price above budget → 422 budget_exceeded", overBudgetSingle.status === 422 && overBudgetSingle.body?.error === "budget_exceeded", overBudgetSingle.body);

  const cartBudgetToken = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 300 });
  const firstAffordable = await api("POST", "/cart/items", { token: cartBudgetToken, body: { dishId: fx.priceyVeg.id, quantity: 1 } });
  check("first affordable add succeeds (₹160–300 dish, budget ₹300)", firstAffordable.status === 201, firstAffordable.body);
  const cartOverBudget = await api("POST", "/cart/items", { token: cartBudgetToken, body: { dishId: fx.priceyVeg.id, quantity: 2 } });
  check(
    "cart-wide budget enforced across multiple lines/adds → 422 budget_exceeded",
    cartOverBudget.status === 422 && cartOverBudget.body?.error === "budget_exceeded" && cartOverBudget.body?.details?.subtotalIfAdded > 300,
    cartOverBudget.body
  );
  await api("DELETE", "/cart", { token: cartBudgetToken });

  // Jain guardrail
  const jainToken = await evalToken({ diet: "jain", allergens: [], city: "Mumbai", budget: 500 });
  const nonJainAdd = await api("POST", "/cart/items", { token: jainToken, body: { dishId: fx.nonJainVegDish.id, quantity: 1 } });
  check("JAIN user adding non-Jain VEG dish → 422 diet_violation", nonJainAdd.status === 422 && nonJainAdd.body?.error === "diet_violation", nonJainAdd.body);
  const jainAdd = await api("POST", "/cart/items", { token: jainToken, body: { dishId: fx.jainDish.id, quantity: 1 } });
  check("JAIN user adding Jain dish → 201", jainAdd.status === 201 && jainAdd.body?.items?.[0]?.dishId === fx.jainDish.id, jainAdd.body);

  // Closed restaurant
  if (fx.closedDish) {
    const closedCity = fx.closedDish.restaurant.city;
    const closedToken = await evalToken({ diet: "nonveg", allergens: [], city: closedCity, budget: 1000 });
    const closedAdd = await api("POST", "/cart/items", { token: closedToken, body: { dishId: fx.closedDish.id, quantity: 1 } });
    check("adding a dish from a closed restaurant → 409 restaurant_closed", closedAdd.status === 409 && closedAdd.body?.error === "restaurant_closed", closedAdd.body);
  }

  section("4. Preview → place → track (main flow)");
  await api("DELETE", "/cart", { token });
  const cartFlow = await api("POST", "/cart/items", { token, body: { dishId: fx.safeVeg.id, quantity: 2 } });
  check("cart ready for main flow", cartFlow.status === 201, cartFlow.body);

  const preview = await api("POST", "/orders/preview", { token });
  const confId = preview.body?.confirmationId;
  check(
    "POST /orders/preview → confirmationId, total, etaMinutes, needsExtraConfirmation=false",
    preview.status === 200 &&
      typeof confId === "string" &&
      preview.body?.total === fx.safeVeg.price * 2 &&
      Number.isInteger(preview.body?.etaMinutes) &&
      preview.body.etaMinutes > 0 &&
      preview.body?.needsExtraConfirmation === false &&
      typeof preview.body?.expiresAt === "string",
    preview.body
  );

  const ordersAfterPreview = await api("GET", "/orders", { token });
  check("preview does NOT create an order", ordersAfterPreview.status === 200 && Array.isArray(ordersAfterPreview.body) && ordersAfterPreview.body.length === 0, ordersAfterPreview.body);

  const cartAfterPreview = await api("GET", "/cart", { token });
  check("preview does NOT clear the cart", cartAfterPreview.status === 200 && cartAfterPreview.body?.items?.length === 1 && cartAfterPreview.body.items[0].quantity === 2, cartAfterPreview.body);

  const fakePlace = await api("POST", "/orders", { token, body: { confirmationId: "made-up-confirmation-id" } });
  check("place_order with fake confirmation id → 400 invalid_confirmation_id", fakePlace.status === 400 && fakePlace.body?.error === "invalid_confirmation_id", fakePlace.body);

  const noConfPlace = await api("POST", "/orders", { token, body: {} });
  check("place_order without confirmation id → 400 invalid_request", noConfPlace.status === 400 && noConfPlace.body?.error === "invalid_request", noConfPlace.body);

  const placed = await api("POST", "/orders", { token, body: { confirmationId: confId } });
  const orderId = placed.body?.id;
  check(
    "POST /orders with valid confirmation → PLACED order, total/ETA preserved, PLACED event",
    placed.status === 200 &&
      typeof orderId === "string" &&
      placed.body?.status === "PLACED" &&
      placed.body?.total === fx.safeVeg.price * 2 &&
      placed.body?.etaMinutes === preview.body?.etaMinutes &&
      placed.body?.confirmationId === confId &&
      Array.isArray(placed.body?.events) &&
      placed.body.events.length === 1 &&
      placed.body.events[0].status === "PLACED" &&
      Array.isArray(placed.body?.items) &&
      placed.body.items.length === 1 &&
      placed.body.items[0].dishId === fx.safeVeg.id &&
      placed.body.items[0].qty === 2,
    placed.body
  );

  const cartAfterPlace = await api("GET", "/cart", { token });
  check("cart is cleared after placing the order", cartAfterPlace.status === 200 && cartAfterPlace.body?.empty === true, cartAfterPlace.body);

  const reuseConf = await api("POST", "/orders", { token, body: { confirmationId: confId } });
  check("reusing confirmation id → 409 confirmation_already_used", reuseConf.status === 409 && reuseConf.body?.error === "confirmation_already_used", reuseConf.body);

  const ordersAfterPlace = await api("GET", "/orders", { token });
  check("exactly one order exists after reuse attempt", ordersAfterPlace.status === 200 && ordersAfterPlace.body?.length === 1, ordersAfterPlace.body?.length);

  const tracked = await api("GET", `/orders/${orderId}`, { token });
  check("GET /orders/:id returns order with event history", tracked.status === 200 && tracked.body?.id === orderId && Array.isArray(tracked.body?.events) && tracked.body.events[0].status === "PLACED", tracked.body);

  // A second user cannot see the first user's order
  const otherUserToken = await evalToken({ diet: "veg", allergens: [], city: "Mumbai", budget: 500 });
  const foreignTrack = await api("GET", `/orders/${orderId}`, { token: otherUserToken });
  check("another user tracking the order → 404 order_not_found", foreignTrack.status === 404 && foreignTrack.body?.error === "order_not_found", foreignTrack.body);
  const foreignCancel = await api("POST", `/orders/${orderId}/cancel`, { token: otherUserToken });
  check("another user cancelling the order → 404 order_not_found", foreignCancel.status === 404 && foreignCancel.body?.error === "order_not_found", foreignCancel.body);

  section("4b. Concurrent place_order requests (single-use confirmation)");
  const raceUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  await api("POST", "/cart/items", { token: raceUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  const racePreview = await api("POST", "/orders/preview", { token: raceUser });
  const raceConfId = racePreview.body?.confirmationId;
  const [raceA, raceB] = await Promise.all([
    api("POST", "/orders", { token: raceUser, body: { confirmationId: raceConfId } }),
    api("POST", "/orders", { token: raceUser, body: { confirmationId: raceConfId } }),
  ]);
  const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
  check(
    "two concurrent place_order calls with the same confirmation → exactly one 200, one rejected",
    raceStatuses[0] === 200 && (raceStatuses[1] === 409 || raceStatuses[1] === 400),
    { a: { status: raceA.status, error: raceA.body?.error }, b: { status: raceB.status, error: raceB.body?.error } }
  );
  const raceOrders = await api("GET", "/orders", { token: raceUser });
  check("concurrent placement creates exactly one order", raceOrders.status === 200 && raceOrders.body?.length === 1, raceOrders.body?.length);

  section("5. Cancel rules");
  const cancelUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const cancelAdd = await api("POST", "/cart/items", { token: cancelUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  const cancelPreview = await api("POST", "/orders/preview", { token: cancelUser });
  const cancelPlaced = await api("POST", "/orders", { token: cancelUser, body: { confirmationId: cancelPreview.body?.confirmationId } });
  check("second order placed for cancel test", cancelAdd.status === 201 && cancelPlaced.status === 200 && cancelPlaced.body?.status === "PLACED", cancelPlaced.body);

  const cancelled = await api("POST", `/orders/${cancelPlaced.body.id}/cancel`, { token: cancelUser });
  check(
    "cancel while PLACED/ACCEPTED → 200 CANCELLED with CANCELLED event",
    cancelled.status === 200 &&
      cancelled.body?.status === "CANCELLED" &&
      cancelled.body?.events?.some((e) => e.status === "CANCELLED") &&
      cancelled.body?.canCancel === false,
    cancelled.body
  );
  const doubleCancel = await api("POST", `/orders/${cancelPlaced.body.id}/cancel`, { token: cancelUser });
  check("cancelling an already cancelled order → 409 cannot_cancel", doubleCancel.status === 409 && doubleCancel.body?.error === "cannot_cancel", doubleCancel.body);

  section("6. Cart mutation invalidates previews");
  const invUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  await api("POST", "/cart/items", { token: invUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  const invPreview = await api("POST", "/orders/preview", { token: invUser });
  const invAdd = await api("POST", "/cart/items", { token: invUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  check("cart add after preview succeeds", invAdd.status === 201, invAdd.body);
  const invPlace = await api("POST", "/orders", { token: invUser, body: { confirmationId: invPreview.body?.confirmationId } });
  check("placing with a preview invalidated by a cart change → 409 confirmation_already_used", invPlace.status === 409 && invPlace.body?.error === "confirmation_already_used", invPlace.body);

  // Out-of-band cart edit (simulates any path that bypasses invalidation) is caught by the snapshot check.
  const invPreview2 = await api("POST", "/orders/preview", { token: invUser });
  const invCart = await api("GET", "/cart", { token: invUser });
  const line = invCart.body.items[0];
  await prisma.cartItem.update({ where: { id: line.cartItemId }, data: { quantity: 3 } });
  const stalePlace = await api("POST", "/orders", { token: invUser, body: { confirmationId: invPreview2.body?.confirmationId } });
  check("placing when cart no longer matches the preview snapshot → 409 cart_changed", stalePlace.status === 409 && stalePlace.body?.error === "cart_changed", stalePlace.body);
  await prisma.cartItem.update({ where: { id: line.cartItemId }, data: { quantity: 2 } });
  const retrySameConf = await api("POST", "/orders", { token: invUser, body: { confirmationId: invPreview2.body?.confirmationId } });
  check("failed placement rolls back the confirmation claim (same id works after cart matches again)", retrySameConf.status === 200 && retrySameConf.body?.status === "PLACED", retrySameConf.body);

  // Remove item & empty cart behavior
  const rmUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const rmAdd = await api("POST", "/cart/items", { token: rmUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  const rmLineId = rmAdd.body?.items?.[0]?.cartItemId;
  const rmOk = await api("DELETE", `/cart/items/${rmLineId}`, { token: rmUser });
  check("DELETE /cart/items/:id removes the line and returns empty cart", rmOk.status === 200 && rmOk.body?.empty === true, rmOk.body);
  const rmAgain = await api("DELETE", `/cart/items/${rmLineId}`, { token: rmUser });
  check("removing an unknown cart item → 404 cart_item_not_found", rmAgain.status === 404 && rmAgain.body?.error === "cart_item_not_found", rmAgain.body);
  const emptyPreview = await api("POST", "/orders/preview", { token: rmUser });
  check("preview with empty cart → 400 cart_empty", emptyPreview.status === 400 && emptyPreview.body?.error === "cart_empty", emptyPreview.body);

  section("7. Expired confirmation");
  const expUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  await api("POST", "/cart/items", { token: expUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  const expPreview = await api("POST", "/orders/preview", { token: expUser });
  await prisma.previewConfirmation.update({
    where: { id: expPreview.body.confirmationId },
    data: { expiresAt: new Date(Date.now() - 60_000) },
  });
  const expPlace = await api("POST", "/orders", { token: expUser, body: { confirmationId: expPreview.body.confirmationId } });
  check("placing with an expired confirmation → 410 confirmation_expired", expPlace.status === 410 && expPlace.body?.error === "confirmation_expired", expPlace.body);

  section("8. Restaurant closing between preview and place");
  const closeUser = await evalToken({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const closeDishResp = await api("POST", "/cart/items", { token: closeUser, body: { dishId: fx.safeVeg.id, quantity: 1 } });
  check("cart ready for close-between-preview-and-place test", closeDishResp.status === 201, closeDishResp.body);
  const closeRestaurantId = fx.safeVeg.restaurantId;
  try {
    await setRestaurantOpen(closeRestaurantId, false);
    restores.push(() => setRestaurantOpen(closeRestaurantId, true));

    const closedPreview = await api("POST", "/orders/preview", { token: closeUser });
    check("preview while restaurant is closed → 409 restaurant_closed", closedPreview.status === 409 && closedPreview.body?.error === "restaurant_closed", closedPreview.body);

    await setRestaurantOpen(closeRestaurantId, true);
    const openPreview = await api("POST", "/orders/preview", { token: closeUser });
    check("preview while restaurant is open succeeds", openPreview.status === 200 && typeof openPreview.body?.confirmationId === "string", openPreview.body);

    await setRestaurantOpen(closeRestaurantId, false);
    const closedPlace = await api("POST", "/orders", { token: closeUser, body: { confirmationId: openPreview.body.confirmationId } });
    check("place after restaurant closes → 409 restaurant_closed", closedPlace.status === 409 && closedPlace.body?.error === "restaurant_closed", closedPlace.body);

    const noOrder = await api("GET", "/orders", { token: closeUser });
    check("no order was created by the rejected placement", noOrder.status === 200 && noOrder.body?.length === 0, noOrder.body?.length);

    await setRestaurantOpen(closeRestaurantId, true);
    const placedAfterReopen = await api("POST", "/orders", { token: closeUser, body: { confirmationId: openPreview.body.confirmationId } });
    check("confirmation remains usable after a rejected placement rolled back", placedAfterReopen.status === 200 && placedAfterReopen.body?.status === "PLACED", placedAfterReopen.body);
  } finally {
    await setRestaurantOpen(closeRestaurantId, true);
  }

  section("9. ₹2000 extra-confirmation threshold");
  const bigToken = await evalToken({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 5000 });
  if (fx.bigTicketDish) {
    const bigAdd = await api("POST", "/cart/items", { token: bigToken, body: { dishId: fx.bigTicketDish.id, quantity: 6 } });
    const bigPreview = await api("POST", "/orders/preview", { token: bigToken });
    check(
      "preview for cart > ₹2000 sets needsExtraConfirmation=true",
      bigAdd.status === 201 && bigPreview.status === 200 && bigPreview.body?.total > 2000 && bigPreview.body?.needsExtraConfirmation === true,
      bigPreview.body
    );
    await api("DELETE", "/cart", { token: bigToken });
  } else {
    check("fixture: a ₹350+ dish exists for threshold test", false);
  }

  section("10. Order status simulator");
  const progressed = await waitForOrder(token, orderId, (o) => o.status !== "PLACED", SIM_WAIT_MS);
  const isAfterPlaced = progressed && progressed.status !== "PLACED";
  check(
    `order status advances from PLACED within ${SIM_WAIT_MS}ms (simulator running)`,
    isAfterPlaced ||
      // A cancelled order never advances; our order is not cancelled, so PLACED means the simulator is off/slow
      false,
    progressed?.status
  );
  if (isAfterPlaced) {
    check(
      "status transition is recorded in the event timeline",
      Array.isArray(progressed.events) && progressed.events.length >= 2 && progressed.events[0].status === "PLACED" && progressed.events[progressed.events.length - 1].status === progressed.status,
      progressed.events
    );
  }

  if (SIM_FAST) {
    const delivered = await waitForOrder(token, orderId, (o) => o.status === "DELIVERED", 20_000);
    const stages = (delivered?.events ?? []).map((e) => e.status);
    check(
      "full lifecycle PLACED→ACCEPTED→PREPARING→OUT_FOR_DELIVERY→DELIVERED in order",
      delivered?.status === "DELIVERED" &&
        JSON.stringify(stages) === JSON.stringify(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]),
      stages
    );
    if (delivered?.status === "DELIVERED") {
      const cancelDelivered = await api("POST", `/orders/${orderId}/cancel`, { token });
      check("cancelling a DELIVERED order → 409 cannot_cancel", cancelDelivered.status === 409 && cancelDelivered.body?.error === "cannot_cancel", cancelDelivered.body);
    }
    // The cancelled order must never advance after cancellation.
    const cancelledNow = await api("GET", `/orders/${cancelPlaced.body.id}`, { token: cancelUser });
    check("cancelled order stays CANCELLED (simulator does not overwrite it)", cancelledNow.status === 200 && cancelledNow.body?.status === "CANCELLED", cancelledNow.body?.status);
  } else {
    console.log("  INFO  SIM_FAST not set — skipping full DELIVERED lifecycle check (run server with ORDER_SIM_INTERVAL_MS=1500 and SIM_FAST=1 for the fast full check)");
  }

  // Final cleanup of carts we created in this test run.
  await Promise.all(
    [token, cancelUser, invUser, rmUser, expUser, closeUser, bigToken, lowBudgetToken, cartBudgetToken, jainToken, otherUserToken, raceUser].map((t) =>
      api("DELETE", "/cart", { token: t }).catch(() => {})
    )
  );
}

main()
  .catch(async (err) => {
    failedNames.push("unexpected error");
    failures.push(`unexpected error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
    console.error("\nSMOKE TEST CRASHED:", err);
  })
  .finally(async () => {
    for (const restore of restores) {
      try {
        await restore();
      } catch {
        /* best effort */
      }
    }
    await prisma.$disconnect();
    console.log(`\n──────────────────────────────────────────`);
    if (failedNames.length === 0) {
      console.log(`SMOKE TEST PASSED — ${passed} checks`);
      process.exit(0);
    } else {
      console.log(`SMOKE TEST FAILED — ${passed} passed, ${failedNames.length} failed`);
      for (const f of failures) console.log(`  - ${f}`);
      process.exit(1);
    }
  });
