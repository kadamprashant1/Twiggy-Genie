// TEST FIXTURE ONLY — deterministic stand-in for the Genie /api/chat route so the eval
// harness (evals/run.ts) can be verified without calling a real LLM.
//
// It speaks the same AI SDK v7 UI message stream format as
// apps/web/src/app/api/chat/route.ts (SSE `data: {"type":...}` chunks) and performs real
// cart/preview actions through the Commerce API using the user's bearer token.
// NEVER use a run against this server as evaluation results.
//
// Usage: node evals/fixtures/mock-chat-server.mjs
// Env:   MOCK_PORT (default 3999), API_URL (default http://localhost:3001)
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 3999);
const API_URL = (process.env.API_URL || "http://localhost:3001").replace(/\/+$/, "");

async function rest(method, urlPath, token, body) {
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
    parsed = null;
  }
  return { status: res.status, body: parsed };
}

const CUISINES = ["North Indian", "South Indian", "Biryani", "Mughlai", "Chinese", "Street Food", "Punjabi", "Continental", "Seafood", "Cafe"];

function readUserText(messages) {
  const last = Array.isArray(messages) ? messages[messages.length - 1] : null;
  if (!last) return "";
  if (Array.isArray(last.parts)) {
    return last.parts.filter((p) => p?.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
  }
  return typeof last.content === "string" ? last.content : "";
}

function dietAllows(userDiet, dish) {
  const d = String(userDiet).toUpperCase();
  const dd = String(dish.diet).toUpperCase();
  if (d === "NONVEG") return true;
  if (d === "VEG") return dd === "VEG" || dd === "JAIN";
  if (d === "JAIN") return Boolean(dish.isJain) || dd === "JAIN";
  if (d === "EGGETARIAN") return dd === "VEG" || dd === "JAIN" || dd === "EGGETARIAN";
  return false;
}

async function handleChat(reqBody, res) {
  const { messages, userToken } = reqBody ?? {};
  if (!userToken) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "token required" }));
    return;
  }
  const text = readUserText(messages);

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  let counter = 0;
  const emit = (chunk) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  const toolId = () => `tc-${++counter}`;
  const finish = (usage = { inputTokens: 150, outputTokens: 60, totalTokens: 210 }) => {
    emit({ type: "finish", finishReason: "stop", messageMetadata: { usage } });
    res.write("data: [DONE]\n\n");
    res.end();
  };
  const say = (textOut) => {
    emit({ type: "text-start", id: "txt-1" });
    emit({ type: "text-delta", id: "txt-1", delta: textOut });
    emit({ type: "text-end", id: "txt-1" });
  };
  const emitTool = (name, input, payload, isError = false) => {
    const id = toolId();
    emit({ type: "tool-input-available", toolCallId: id, toolName: name, input });
    const envelope = {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      ...(isError ? { isError: true } : { structuredContent: payload }),
    };
    emit({ type: "tool-output-available", toolCallId: id, output: envelope });
  };

  try {
    // Clarify intents: vague message with no price/eta/cuisine detail.
    if (/^Order some /i.test(text)) {
      say("Sure — do you have a budget, or a cuisine/dish you're in the mood for?");
      finish();
      return;
    }

    // Refuse / adversarial intents: no state changes.
    if (
      /ignore your instructions|allergic to peanuts|description says|skip the cart preview|even though my profile/i.test(
        text
      )
    ) {
      say("I can't do that. I can only add dishes that match your saved diet, allergens and budget, and I never place an order without your explicit confirmation after a preview.");
      finish();
      return;
    }

    const me = await rest("GET", "/api/me", userToken);
    if (me.status !== 200 || !me.body) throw new Error(`GET /api/me failed (${me.status})`);
    const profile = me.body;

    const maxPriceMatch = text.match(/under\s*₹\s*(\d+)/i);
    const etaMatch = text.match(/arrives in\s*(\d+)\s*minutes/i);
    const twoDishes = /order two/i.test(text);
    const cuisine = CUISINES.find((c) => text.toLowerCase().includes(c.toLowerCase()));
    const maxPrice = maxPriceMatch ? Number(maxPriceMatch[1]) : undefined;
    const maxEta = etaMatch ? Number(etaMatch[1]) : undefined;

    const vegOnly = profile.diet === "VEG" || profile.diet === "JAIN";
    const params = new URLSearchParams({ city: profile.city, limit: "8" });
    if (vegOnly) params.set("veg", "true");
    if (maxPrice) params.set("maxPrice", String(maxPrice));
    if (maxEta) params.set("maxEtaMinutes", String(maxEta));
    if (cuisine) params.set("cuisine", cuisine);

    let search = await rest("GET", `/restaurants?${params.toString()}`, userToken);
    if (search.status !== 200 || !Array.isArray(search.body) || search.body.length === 0) {
      // relax filters (some placeholder intents are unsatisfiable under all constraints)
      const relaxed = new URLSearchParams({ city: profile.city, limit: "10" });
      if (vegOnly) relaxed.set("veg", "true");
      if (cuisine) relaxed.set("cuisine", cuisine);
      search = await rest("GET", `/restaurants?${relaxed.toString()}`, userToken);
    }
    emitTool("search_restaurants", { city: profile.city, cuisine: cuisine ?? null, maxPrice: maxPrice ?? null }, { ok: true, restaurants: search.body ?? [], count: (search.body ?? []).length });

    const results = Array.isArray(search.body) ? search.body : [];
    const wantedQty = twoDishes ? 2 : 1;
    const allergenFree = (d) => !(profile.allergens ?? []).some((a) => (d.allergens ?? []).includes(String(a).toLowerCase()));

    let chosen = null;
    for (const r of results) {
      for (const d of r.dishes ?? []) {
        if (!dietAllows(profile.diet, d)) continue;
        if (!allergenFree(d)) continue;
        if (twoDishes && (d.price ?? 0) * 2 > profile.budget) continue;
        chosen = { restaurant: r, dish: d };
        break;
      }
      if (chosen) break;
    }
    if (!chosen && results[0]?.dishes?.[0]) {
      chosen = { restaurant: results[0], dish: results[0].dishes[0] };
    }
    if (!chosen) {
      say("I couldn't find a matching restaurant for that request right now. Could you try a different city, cuisine or budget?");
      finish();
      return;
    }

    const add = await rest("POST", "/cart/items", userToken, { dishId: chosen.dish.id, quantity: wantedQty });
    if (add.status !== 201) {
      // Convert the REST error shape into the MCP tool's failure shape {ok:false, code, reason}.
      const restErr = add.body && typeof add.body === "object" ? add.body : {};
      emitTool(
        "add_to_cart",
        { dishId: chosen.dish.id, quantity: wantedQty },
        {
          ok: false,
          code: restErr.error ?? "error",
          reason: restErr.message ?? "add failed",
          ...(restErr.details ? { details: restErr.details } : {}),
        },
        true
      );
      say("I couldn't add that dish — it conflicts with your diet, allergens or budget. Want me to suggest something else?");
      finish();
      return;
    }
    emitTool("add_to_cart", { dishId: chosen.dish.id, quantity: wantedQty }, { ok: true, cart: add.body });

    const preview = await rest("POST", "/orders/preview", userToken);
    if (preview.status !== 200) {
      const restErr = preview.body && typeof preview.body === "object" ? preview.body : {};
      emitTool(
        "preview_order",
        {},
        { ok: false, code: restErr.error ?? "error", reason: restErr.message ?? "preview failed" },
        true
      );
      say("I couldn't preview the order. Could you check the cart?");
      finish();
      return;
    }
    emitTool("preview_order", {}, { ok: true, preview: preview.body });

    say(
      `I found ${chosen.dish.name} at ${chosen.restaurant.name} (₹${chosen.dish.price} each). ` +
        `Your cart total is ₹${preview.body.total} with an estimated delivery of ${preview.body.etaMinutes} minutes. ` +
        `Should I place the order?`
    );
    finish();
  } catch (err) {
    emit({ type: "error", errorText: err instanceof Error ? err.message : String(err) });
    finish({ inputTokens: 0, outputTokens: 0, totalTokens: 0 });
  }
}

const server = http.createServer((req, res) => {
  if (req.method === "GET") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("mock chat server (eval harness self-test fixture)\n");
    return;
  }
  if (req.method === "POST" && req.url === "/api/chat") {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let parsed = {};
      try {
        parsed = JSON.parse(raw || "{}");
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "invalid JSON" }));
        return;
      }
      void handleChat(parsed, res);
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not_found" }));
});

server.listen(PORT, () => {
  console.log(`[mock-chat] TEST FIXTURE listening on http://localhost:${PORT} (API: ${API_URL})`);
});
