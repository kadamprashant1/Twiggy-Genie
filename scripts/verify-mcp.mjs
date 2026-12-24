// Verifies a deployed Twiggy API + MCP server from this machine without touching the database.
// Usage: npm run verify:mcp -- https://your-service.onrender.com
// Checks: /health, /api/eval/token, unauthenticated 401, MCP tools/list, search_restaurants, view_cart.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const rawUrl = process.argv[2] || process.env.API_URL;
if (!rawUrl) {
  console.error("Usage: npm run verify:mcp -- https://your-service.onrender.com");
  process.exit(1);
}
const API_URL = rawUrl.replace(/\/+$/, "");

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

let passed = 0;
const failures = [];

function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ""}`);
  }
}

function parseToolPayload(result) {
  if (result?.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent;
  }
  const textItem = result?.content?.find((item) => item.type === "text");
  if (!textItem?.text) return {};
  try {
    return JSON.parse(textItem.text);
  } catch {
    return {};
  }
}

async function main() {
  console.log(`Verifying ${API_URL}`);

  const healthRes = await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(90_000) });
  const health = await healthRes.json().catch(() => ({}));
  check("GET /health", healthRes.ok && health.status === "ok", `HTTP ${healthRes.status}`);

  const tokenRes = await fetch(`${API_URL}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ city: "Mumbai", diet: "veg", allergens: ["peanut"], budget: 500 }),
    signal: AbortSignal.timeout(30_000),
  });
  const tokenBody = await tokenRes.json().catch(() => ({}));
  const token = typeof tokenBody.token === "string" ? tokenBody.token : "";
  check("POST /api/eval/token", tokenRes.ok && token.split(".").length === 3, `HTTP ${tokenRes.status}`);
  if (!token) {
    console.log("\nCannot continue without a token.");
    process.exit(1);
  }

  const unauth = await fetch(`${API_URL}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    signal: AbortSignal.timeout(30_000),
  });
  check("POST /mcp without bearer token is rejected", unauth.status === 401, `HTTP ${unauth.status}`);

  const transport = new StreamableHTTPClientTransport(new URL(`${API_URL}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-deploy-verify", version: "1.0.0" });

  try {
    await client.connect(transport);
    check("MCP connect (Streamable HTTP + bearer token)", true);

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    const missing = REQUIRED_TOOLS.filter((name) => !names.includes(name));
    check("tools/list exposes all 8 required tools", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : `${names.length} tools`);
    check(
      "No tool input schema accepts userId",
      tools.every((tool) => !tool.inputSchema?.properties || !("userId" in tool.inputSchema.properties))
    );

    const search = await client.callTool({
      name: "search_restaurants",
      arguments: { city: "Mumbai", veg: true, maxPrice: 300, limit: 2 },
    });
    const searchPayload = parseToolPayload(search);
    const restaurantCount = Array.isArray(searchPayload.restaurants) ? searchPayload.restaurants.length : 0;
    const firstNames = Array.isArray(searchPayload.restaurants)
      ? searchPayload.restaurants.map((r) => r.name).slice(0, 2).join(", ")
      : "";
    check(
      "search_restaurants returns data",
      !search.isError && searchPayload.ok === true && restaurantCount > 0,
      `count ${restaurantCount}${firstNames ? `: ${firstNames}` : ""}`
    );
    check(
      "Descriptions are labelled as untrusted data",
      Array.isArray(searchPayload.restaurants) &&
        searchPayload.restaurants.every(
          (r) => typeof r.description !== "string" || r.description.includes("UNTRUSTED DATA")
        )
    );

    const cart = await client.callTool({ name: "view_cart", arguments: {} });
    const cartPayload = parseToolPayload(cart);
    check("view_cart works", !cart.isError && cartPayload.ok === true && typeof cartPayload.cart === "object");
  } finally {
    await client.close().catch(() => {});
  }

  console.log(`\n${failures.length === 0 ? "MCP VERIFY PASSED" : "MCP VERIFY FAILED"}: ${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`\nVerification error: ${error instanceof Error ? error.message : String(error)}`);
  console.error("If this is a new Render service, the first request can take 30-60 seconds to wake it up; retry once.");
  process.exit(1);
});
