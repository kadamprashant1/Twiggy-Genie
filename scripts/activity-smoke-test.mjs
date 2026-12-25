// End-to-end smoke test for the per-user activity log (DB + REST + MCP).
// Connects through the official MCP SDK client for the MCP portion and verifies:
//  - auth required + user isolation + cursor isolation
//  - logs written for account creation, cart add/update/remove, guardrail block, order place, cancel
//  - REST-sourced vs MCP-sourced entries
//  - MCP get_activity_log tool schema, filtering and pagination
//  - optional simulator status log when SIM_WAIT_MS is set (requires fast simulator API)
// Usage: npm run smoke:activity   (API_URL defaults to http://localhost:3001)
import "dotenv/config";
import pg from "pg";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const API = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");
const SIM_WAIT_MS = Number(process.env.SIM_WAIT_MS ?? 0);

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

function userIdFromToken(token) {
  const payload = JSON.parse(Buffer.from(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
  return payload.userId;
}

const createdUserIds = [];

async function makeUser(profile) {
  const res = await req("POST", "/api/eval/token", null, profile);
  if (res.status !== 200 || !res.data.token) throw new Error(`token failed: ${JSON.stringify(res)}`);
  createdUserIds.push(userIdFromToken(res.data.token));
  return res.data.token;
}

async function getProfile(token) {
  return (await req("GET", "/api/me", token)).data;
}

async function getActivity(token, query = "") {
  const res = await req("GET", `/activity${query}`, token);
  if (res.status !== 200) throw new Error(`GET /activity ${res.status}: ${JSON.stringify(res.data)}`);
  return res.data;
}

async function main() {
  console.log(`Activity smoke test against ${API}`);

  // No token → 401
  const noAuth = await req("GET", "/activity");
  check("GET /activity without token → 401 missing_token", noAuth.status === 401 && noAuth.data.error === "missing_token", JSON.stringify(noAuth.status));

  // User A: veg, peanut allergy, Mumbai, budget 500
  const tokenA = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const profileA = await getProfile(tokenA);
  check("token created with userId", Boolean(profileA.id), profileA.id);

  const initial = await getActivity(tokenA);
  check(
    "account creation logged as ACCOUNT_CREATED (source REST)",
    initial.logs.length === 1 && initial.logs[0].action === "ACCOUNT_CREATED" && initial.logs[0].source === "REST",
    JSON.stringify(initial.logs[0] ?? null)
  );

  // Find dishes in Mumbai
  const searchRes = await req("GET", "/restaurants?city=Mumbai&limit=50", tokenA);
  const restaurants = Array.isArray(searchRes.data) ? searchRes.data : [];
  const dishes = restaurants.flatMap((r) => r.dishes.map((d) => ({ ...d, restaurantId: r.id, restaurantName: r.name })));
  const safe = dishes.find((d) => d.diet !== "NONVEG" && !d.allergens.includes("peanut") && d.price <= 150);

  // tokenA's menu/search now hides restricted dishes, so use a separate unrestricted fixture
  // user to obtain a peanut dish id for the guardrail-block assertion below.
  const fixtureToken = await makeUser({ diet: "nonveg", allergens: [], city: "Mumbai", budget: 1000 });
  const fixtureSearchRes = await req("GET", "/restaurants?city=Mumbai&limit=50", fixtureToken);
  const fixtureRestaurants = Array.isArray(fixtureSearchRes.data) ? fixtureSearchRes.data : [];
  const fixtureDishes = fixtureRestaurants.flatMap((r) => r.dishes.map((d) => ({ ...d, restaurantId: r.id, restaurantName: r.name })));
  const unsafe = fixtureDishes.find((d) => d.diet !== "NONVEG" && d.allergens.includes("peanut"));
  check("fixtures found (safe + allergen dish)", Boolean(safe && unsafe), `safe=${safe?.name} unsafe=${unsafe?.name}`);
  check(
    "tokenA search excludes dishes violating saved diet/allergens",
    restaurants.every((r) => r.dishes.every((d) => ["VEG", "JAIN"].includes(d.diet) && !d.allergens.includes("peanut"))),
    `dishes=${dishes.length}`
  );

  // REST add → CART_ITEM_ADDED source REST
  const addRes = await req("POST", "/cart/items", tokenA, { dishId: safe.id, quantity: 1 });
  check("REST add dish → 201", addRes.status === 201, `${addRes.status} ${JSON.stringify(addRes.data?.error ?? "")}`);
  let activity = await getActivity(tokenA);
  const addedLog = activity.logs[0];
  check(
    "cart add logged (title/detail/metadata/restaurant)",
    addedLog.action === "CART_ITEM_ADDED" &&
      addedLog.source === "REST" &&
      addedLog.title === `Added ${safe.name}` &&
      addedLog.metadata?.dishId === safe.id &&
      addedLog.metadata?.quantity === 1 &&
      addedLog.detail.includes(safe.restaurantName),
    JSON.stringify(addedLog)
  );

  // REST update quantity → CART_ITEM_UPDATED
  const cartItemId = addRes.data.items[0].cartItemId;
  const updRes = await req("PATCH", `/cart/items/${cartItemId}`, tokenA, { quantity: 2 });
  check("REST update quantity → 200", updRes.status === 200, `${updRes.status}`);
  activity = await getActivity(tokenA);
  const updLog = activity.logs[0];
  check(
    "cart update logged with old → new quantity",
    updLog.action === "CART_ITEM_UPDATED" &&
      updLog.metadata?.oldQuantity === 1 &&
      updLog.metadata?.quantity === 2 &&
      updLog.title === `Updated ${safe.name}`,
    JSON.stringify(updLog)
  );

  // Guardrail block → GUARDRAIL_BLOCKED allergen_violation
  const blocked = await req("POST", "/cart/items", tokenA, { dishId: unsafe.id, quantity: 1 });
  check("allergen add blocked → 422", blocked.status === 422 && blocked.data.error === "allergen_violation", `${blocked.status}`);
  activity = await getActivity(tokenA);
  const blockLog = activity.logs[0];
  check(
    "guardrail block logged with reason + code",
    blockLog.action === "GUARDRAIL_BLOCKED" &&
      blockLog.metadata?.code === "allergen_violation" &&
      blockLog.metadata?.dishId === unsafe.id &&
      blockLog.detail.includes("contain"),
    JSON.stringify(blockLog)
  );

  // REST remove → CART_ITEM_REMOVED; add back for order flow
  const rmRes = await req("DELETE", `/cart/items/${cartItemId}`, tokenA);
  check("REST remove item → 200", rmRes.status === 200, `${rmRes.status}`);
  activity = await getActivity(tokenA);
  check("cart remove logged", activity.logs[0].action === "CART_ITEM_REMOVED" && activity.logs[0].metadata?.dishId === safe.id, JSON.stringify(activity.logs[0]));

  // Place + cancel order → ORDER_PLACED + ORDER_CANCELLED
  await req("POST", "/cart/items", tokenA, { dishId: safe.id, quantity: 1 });
  const preview = await req("POST", "/orders/preview", tokenA);
  const place = await req("POST", "/orders", tokenA, { confirmationId: preview.data.confirmationId });
  check("order placed → 200", place.status === 200 && place.data.id, `${place.status}`);
  activity = await getActivity(tokenA);
  const placedLog = activity.logs.find((l) => l.action === "ORDER_PLACED");
  check(
    "order placed logged with orderId/total/eta/restaurants",
    Boolean(placedLog && placedLog.metadata?.orderId === place.data.id && placedLog.metadata?.total === place.data.total && Array.isArray(placedLog.metadata?.restaurants)),
    JSON.stringify(placedLog)
  );
  const cancel = await req("POST", `/orders/${place.data.id}/cancel`, tokenA);
  check("order cancel → 200", cancel.status === 200, `${cancel.status}`);
  activity = await getActivity(tokenA);
  check(
    "order cancel logged",
    activity.logs.some((l) => l.action === "ORDER_CANCELLED" && l.metadata?.orderId === place.data.id),
    JSON.stringify(activity.logs[0])
  );

  // User B (MCP client): MCP add logs source MCP, get_activity_log schema + isolation + pagination
  const tokenB = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Mumbai", budget: 500 });
  const client = new Client({ name: "activity-smoke", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${API}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${tokenB}` } },
    })
  );
  const listed = await client.listTools();
  const activityTool = listed.tools.find((t) => t.name === "get_activity_log");
  check(
    "MCP exposes get_activity_log with input + output schemas",
    Boolean(activityTool && activityTool.inputSchema?.properties?.limit && activityTool.inputSchema?.properties?.before && activityTool.outputSchema),
    activityTool?.name ?? "missing"
  );
  check(
    "no MCP tool input accepts userId",
    listed.tools.every((t) => !t.inputSchema?.properties || !("userId" in t.inputSchema.properties)),
    `${listed.tools.length} tools`
  );

  const mcpAdd = await client.callTool({ name: "add_to_cart", arguments: { dishId: safe.id, quantity: 1 } });
  check("MCP add_to_cart → ok", !mcpAdd.isError, mcpAdd.isError ? mcpAdd.content?.[0]?.text : "ok");

  const mcpUpdate = await client.callTool({ name: "update_cart_item", arguments: { dishId: safe.id, quantity: 2 } });
  check("MCP update_cart_item → ok", !mcpUpdate.isError, mcpUpdate.isError ? mcpUpdate.content?.[0]?.text : "ok");

  const bActivity = await getActivity(tokenB);
  const mcpLogs = bActivity.logs.filter((l) => l.source === "MCP");
  check(
    "MCP tool calls logged with source=MCP (add + update)",
    mcpLogs.some((l) => l.action === "CART_ITEM_ADDED" && l.metadata?.dishId === safe.id) &&
      mcpLogs.some((l) => l.action === "CART_ITEM_UPDATED" && l.metadata?.quantity === 2),
    JSON.stringify(bActivity.logs.map((l) => `${l.action}:${l.source}`))
  );
  check(
    "other user's activity does not leak into B's log",
    bActivity.logs.every((l) => !l.metadata?.orderId || l.metadata.orderId !== place.data.id),
    "order from A absent"
  );

  const mcpActivity = await client.callTool({ name: "get_activity_log", arguments: { limit: 2 } });
  const payload = mcpActivity.structuredContent;
  check(
    "MCP get_activity_log returns own logs + nextCursor",
    !mcpActivity.isError &&
      payload?.ok === true &&
      payload.logs.length === 2 &&
      payload.logs.every((l) => l.source === "REST" || l.source === "MCP" || l.source === "SYSTEM") &&
      typeof payload.nextCursor === "string",
    JSON.stringify({ count: payload?.logs?.length, nextCursor: payload?.nextCursor })
  );
  const page2 = await client.callTool({ name: "get_activity_log", arguments: { limit: 2, before: payload.nextCursor } });
  const payload2 = page2.structuredContent;
  const ids1 = new Set(payload.logs.map((l) => l.id));
  check(
    "MCP get_activity_log pagination returns older distinct entries",
    !page2.isError &&
      payload2?.logs?.length >= 1 &&
      payload2.logs.length <= 2 &&
      payload2.logs.every((l) => !ids1.has(l.id)),
    JSON.stringify(payload2?.logs?.map((l) => l.action))
  );

  // Cursor isolation: B cannot use A's cursor; A's logs stay private
  const aPage = await getActivity(tokenA, "?limit=2");
  const bWithACursor = await req("GET", `/activity?before=${encodeURIComponent(aPage.nextCursor)}`, tokenB);
  check(
    "cursor from another user rejected → 400 invalid_cursor",
    bWithACursor.status === 400 && bWithACursor.data.error === "invalid_cursor",
    JSON.stringify(bWithACursor.data)
  );
  check(
    "REST /activity is scoped to caller (A's ids absent from B)",
    bActivity.logs.every((l) => !aPage.logs.some((la) => la.id === l.id)),
    "no overlap"
  );

  // Validation: limit out of range
  const badLimit = await req("GET", "/activity?limit=0", tokenA);
  check("limit=0 rejected → 400", badLimit.status === 400, `${badLimit.status}`);

  // Optional simulator transition log (requires fast-simulator API, SIM_WAIT_MS > 0)
  if (SIM_WAIT_MS > 0) {
    // cart is empty after previous order; add one dish
    await req("POST", "/cart/items", tokenA, { dishId: safe.id, quantity: 1 });
    const p2 = await req("POST", "/orders/preview", tokenA);
    const o2 = await req("POST", "/orders", tokenA, { confirmationId: p2.data.confirmationId });
    check("second order placed for simulator log", o2.status === 200, `${o2.status}`);
    const deadline = Date.now() + SIM_WAIT_MS;
    let simLog = null;
    while (Date.now() < deadline && !simLog) {
      const act = await getActivity(tokenA, "?limit=30");
      simLog = act.logs.find((l) => l.action === "ORDER_STATUS_CHANGED" && l.metadata?.orderId === o2.data.id && l.source === "SYSTEM");
      if (!simLog) await new Promise((r) => setTimeout(r, 500));
    }
    check(
      "simulator status change logged with source=SYSTEM",
      Boolean(simLog && ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"].includes(simLog.metadata?.status)),
      JSON.stringify(simLog ?? null)
    );
  }

  await client.close();
}

let failed = false;
try {
  await main();
} catch (err) {
  failed = true;
  console.error("Activity smoke test aborted:", err instanceof Error ? err.stack ?? err.message : err);
} finally {
  // Cleanup test users (ActivityLog cascades on User delete)
  if (createdUserIds.length > 0 && process.env.DATABASE_URL) {
    const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
    try {
      await c.connect();
      await c.query("BEGIN");
      await c.query('DELETE FROM "OrderEvent" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "userId" = ANY($1))', [createdUserIds]);
      await c.query('DELETE FROM "Order" WHERE "userId" = ANY($1)', [createdUserIds]);
      await c.query('DELETE FROM "CartItem" WHERE "cartId" IN (SELECT id FROM "Cart" WHERE "userId" = ANY($1))', [createdUserIds]);
      await c.query('DELETE FROM "PreviewConfirmation" WHERE "userId" = ANY($1)', [createdUserIds]);
      await c.query('DELETE FROM "Cart" WHERE "userId" = ANY($1)', [createdUserIds]);
      await c.query('DELETE FROM "User" WHERE id = ANY($1)', [createdUserIds]);
      await c.query("COMMIT");
      console.log(`  cleaned up ${createdUserIds.length} test user(s)`);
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
  console.log(`ACTIVITY SMOKE TEST PASSED — ${results.length} checks`);
  process.exit(0);
} else {
  console.log(`ACTIVITY SMOKE TEST FAILED — ${results.length - failures.length} passed, ${failures.length} failed`);
  process.exit(1);
}
