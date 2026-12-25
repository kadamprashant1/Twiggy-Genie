// End-to-end smoke test for real user accounts in the web/API:
// signup, login, /api/me, PATCH /api/me, profile validation, cart-conflict protection,
// per-user cart/activity isolation, and profile-update activity logs.
// Usage: npm run smoke:auth   (API_URL defaults to http://localhost:3001)
import "dotenv/config";
import pg from "pg";

const API = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  if (ok) console.log(`  PASS  ${name}`);
  else console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
}

async function req(method, path, token, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

const createdUsers = [];
const unique = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function signup(overrides = {}) {
  const email = overrides.email ?? `auth-smoke-${unique}-${createdUsers.length}@example.com`;
  const res = await req("POST", "/api/auth/signup", null, {
    email,
    password: "password123",
    name: "Auth Smoke",
    city: "Mumbai",
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
    ...overrides,
  });
  if (res.status === 201 && res.data?.user?.id) createdUsers.push(res.data.user.id);
  return { ...res, email };
}

async function main() {
  console.log(`Auth smoke test against ${API}`);

  // 1. Signup + validation
  const weak = await signup({ password: "short" });
  check("weak password signup → 400", weak.status === 400, `${weak.status}`);
  const badCity = await signup({ city: "Atlantis" });
  check("unknown city signup → 400 unknown_city", badCity.status === 400 && badCity.data.error === "unknown_city", `${badCity.status} ${badCity.data.error}`);

  const a = await signup({ name: "Asha Rao", city: "Mumbai", diet: "veg", allergens: ["peanut"], budget: 500 });
  const tokenA = a.data.token;
  check(
    "signup → 201 token + public user without password",
    a.status === 201 &&
      typeof tokenA === "string" &&
      a.data.user?.id &&
      !("password" in a.data.user) &&
      a.data.user.email === a.email.toLowerCase() &&
      a.data.user.city === "Mumbai" &&
      a.data.user.diet === "VEG" &&
      a.data.user.isEvalUser === false,
    JSON.stringify({ status: a.status, user: a.data.user })
  );
  const dup = await signup({ email: a.email.toUpperCase() });
  check("duplicate email signup (case-insensitive) → 409 email_taken", dup.status === 409 && dup.data.error === "email_taken", `${dup.status}`);

  // 2. Me + profile update
  const noAuthMe = await req("GET", "/api/me");
  check("GET /api/me without token → 401", noAuthMe.status === 401 && noAuthMe.data.error === "missing_token", `${noAuthMe.status}`);
  const meA = await req("GET", "/api/me", tokenA);
  check("GET /api/me → profile without password", meA.status === 200 && meA.data.id === a.data.user.id && !("password" in meA.data), `${meA.status}`);

  const noUpdate = await req("PATCH", "/api/me", tokenA, {});
  check("PATCH /api/me empty body → 400", noUpdate.status === 400, `${noUpdate.status}`);

  const unknownField = await req("PATCH", "/api/me", tokenA, { password: "newpassword123" });
  check("PATCH /api/me rejects unknown fields (no password change) → 400", unknownField.status === 400, `${unknownField.status}`);

  const badUpdateCity = await req("PATCH", "/api/me", tokenA, { city: "Atlantis" });
  check("PATCH /api/me unknown city → 400 unknown_city", badUpdateCity.status === 400 && badUpdateCity.data.error === "unknown_city", `${badUpdateCity.status}`);

  const updateA = await req("PATCH", "/api/me", tokenA, {
    name: "Asha R",
    address: "12 FC Road",
    city: "Pune",
    diet: "jain",
    allergens: ["peanut", "dairy"],
    budget: 900,
  });
  check(
    "PATCH /api/me updates own name/address/city/diet/allergens/budget",
    updateA.status === 200 &&
      updateA.data.name === "Asha R" &&
      updateA.data.address === "12 FC Road" &&
      updateA.data.city === "Pune" &&
      updateA.data.diet === "JAIN" &&
      Array.isArray(updateA.data.allergens) &&
      updateA.data.allergens.includes("dairy") &&
      updateA.data.budget === 900,
    JSON.stringify(updateA.data)
  );
  const meAfter = await req("GET", "/api/me", tokenA);
  check("profile update persisted for subsequent /api/me", meAfter.data.city === "Pune" && meAfter.data.diet === "JAIN" && meAfter.data.budget === 900, JSON.stringify(meAfter.data));

  const activityA = await req("GET", "/activity", tokenA);
  const profileLog = activityA.data.logs?.find((l) => l.action === "PROFILE_UPDATED");
  check(
    "profile update written to user's activity log",
    Boolean(profileLog && profileLog.title === "Profile updated" && profileLog.metadata?.fields?.includes("city")),
    JSON.stringify(profileLog)
  );

  // 3. Login
  const badLogin = await req("POST", "/api/auth/login", null, { email: a.email, password: "wrong-password" });
  check("wrong password login → 401 invalid_credentials", badLogin.status === 401 && badLogin.data.error === "invalid_credentials", `${badLogin.status}`);
  const loginA = await req("POST", "/api/auth/login", null, { email: a.email.toUpperCase(), password: "password123" });
  const tokenA2 = loginA.data.token;
  check("login (case-insensitive email) → 200 token for same user", loginA.status === 200 && loginA.data.user?.id === a.data.user.id && typeof tokenA2 === "string", `${loginA.status}`);
  const activityLogin = await req("GET", "/activity", tokenA2);
  check("login written to activity log", activityLogin.data.logs?.some((l) => l.action === "LOGIN"), JSON.stringify(activityLogin.data.logs?.map((l) => l.action)));

  // 4. User B isolation
  const b = await signup({ name: "Bilal Khan", city: "Delhi", diet: "nonveg", allergens: [], budget: 1200 });
  const tokenB = b.data.token;
  const updateB = await req("PATCH", "/api/me", tokenB, { budget: 1500, city: "Chennai" });
  check("user B can update own profile", updateB.status === 200 && updateB.data.budget === 1500 && updateB.data.city === "Chennai", `${updateB.status}`);
  const meA2 = await req("GET", "/api/me", tokenA2);
  check("user B's profile change does not affect user A", meA2.data.city === "Pune" && meA2.data.budget === 900, JSON.stringify(meA2.data));
  const activityB = await req("GET", "/activity", tokenB);
  check(
    "user B activity contains only B's entries (no A profile/log ids)",
    activityB.status === 200 &&
      activityB.data.logs.every((l) => !activityA.data.logs.some((la) => la.id === l.id)) &&
      activityB.data.logs.some((l) => l.action === "PROFILE_UPDATED"),
    JSON.stringify(activityB.data.logs?.map((l) => l.action))
  );

  // 5. Cart-conflict protection when changing profile
  const c = await signup({ name: "Chitra", city: "Mumbai", diet: "veg", allergens: [], budget: 500 });
  const tokenC = c.data.token;
  const search = await req("GET", "/restaurants?city=Mumbai&limit=50", tokenC);
  const restaurants = Array.isArray(search.data) ? search.data : [];
  const dishes = restaurants.flatMap((r) => r.dishes ?? []);
  const vegOK = (d) => d.diet === "VEG" || d.diet === "JAIN";
  const dairyDish = dishes.find((d) => vegOK(d) && d.allergens?.includes("dairy") && d.price <= 300);
  const safeDish = dishes.find((d) => vegOK(d) && d.allergens?.length === 0 && d.price > 50 && d.price <= 300);
  check("fixtures found (dairy + safe dish)", Boolean(dairyDish && safeDish), `${dairyDish?.name} / ${safeDish?.name}`);
  const addDairy = await req("POST", "/cart/items", tokenC, { dishId: dairyDish.id, quantity: 1 });
  check("user C adds dairy dish under veg profile → 201", addDairy.status === 201, `${addDairy.status}`);
  const conflict = await req("PATCH", "/api/me", tokenC, { diet: "vegan" });
  check(
    "diet change that conflicts with cart → 409 cart_conflict (cart preserved)",
    conflict.status === 409 && conflict.data.error === "cart_conflict" && Boolean(conflict.data.details?.conflictingDishes?.length),
    JSON.stringify(conflict.data)
  );
  const meC = await req("GET", "/api/me", tokenC);
  check("rejected profile change leaves diet unchanged (VEG)", meC.data.diet === "VEG", meC.data.diet);
  const cartItemId = addDairy.data.items[0].cartItemId;
  await req("DELETE", `/cart/items/${cartItemId}`, tokenC);
  const veganNow = await req("PATCH", "/api/me", tokenC, { diet: "vegan" });
  check("diet change succeeds once cart is cleared", veganNow.status === 200 && veganNow.data.diet === "VEGAN", `${veganNow.status} ${veganNow.data.diet}`);
  const addDairyAgain = await req("POST", "/cart/items", tokenC, { dishId: dairyDish.id, quantity: 1 });
  check("vegan user is now blocked from adding dairy dish → 422 diet_violation", addDairyAgain.status === 422 && addDairyAgain.data.error === "diet_violation", `${addDairyAgain.status} ${addDairyAgain.data.error}`);

  // Budget conflict protection on cart
  const c2 = await signup({ name: "Dev", city: "Mumbai", diet: "veg", allergens: [], budget: 500 });
  const tokenD = c2.data.token;
  const addSafe = await req("POST", "/cart/items", tokenD, { dishId: safeDish.id, quantity: 1 });
  await req("PATCH", "/api/me", tokenD, { budget: 600 });
  const budgetConflict = await req("PATCH", "/api/me", tokenD, { budget: 50 });
  check("budget cut below cart subtotal → 409 cart_conflict", budgetConflict.status === 409 && budgetConflict.data.error === "cart_conflict", `${budgetConflict.status} ${JSON.stringify(budgetConflict.data?.error ?? budgetConflict.data)}`);
  void addSafe;
}

let failed = false;
try {
  await main();
} catch (err) {
  failed = true;
  console.error("Auth smoke test aborted:", err instanceof Error ? err.stack ?? err.message : err);
} finally {
  if (createdUsers.length > 0 && process.env.DATABASE_URL) {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    try {
      await c.connect();
      await c.query("BEGIN");
      await c.query('DELETE FROM "OrderEvent" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" = ANY($1))', [createdUsers]);
      await c.query('DELETE FROM "Order" WHERE "userId" = ANY($1)', [createdUsers]);
      await c.query('DELETE FROM "CartItem" WHERE "cartId" IN (SELECT id FROM "Cart" WHERE "userId" = ANY($1))', [createdUsers]);
      await c.query('DELETE FROM "PreviewConfirmation" WHERE "userId" = ANY($1)', [createdUsers]);
      await c.query('DELETE FROM "Cart" WHERE "userId" = ANY($1)', [createdUsers]);
      await c.query('DELETE FROM "User" WHERE id = ANY($1)', [createdUsers]);
      await c.query("COMMIT");
      console.log(`  cleaned up ${createdUsers.length} test user(s)`);
    } catch (err) {
      console.error("cleanup failed:", err instanceof Error ? err.message : err);
      failed = true;
    } finally {
      await c.end().catch(() => {});
    }
  }
}

const failures = results.filter((r) => !r.ok);
console.log("\n──────────────────────────────────────────");
if (failures.length === 0 && !failed) {
  console.log(`AUTH SMOKE TEST PASSED — ${results.length} checks`);
  process.exit(0);
} else {
  console.log(`AUTH SMOKE TEST FAILED — ${results.length - failures.length} passed, ${failures.length} failed`);
  process.exit(1);
}
