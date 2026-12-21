Let me break this into three things: what to actually build (and in what order), what resources/accounts you need before you start, and how to structure the documentation so graders can follow it in the 20-minute walkthrough.

## 1. Build order (this matters more than tech choice)

Build bottom-up — each layer needs the one below it working first.

**Day 1 — Commerce API (M2)**
- Pick Postgres (Neon/Supabase — free tier, fast to provision) with Prisma/Drizzle, or Mongo if you're faster with it.
- Write a seed script that loads the 120 restaurants / 3,000 dishes JSON/CSV into your schema. Model: `User`, `Restaurant` (with city, lat/lng, isOpen), `Dish` (cuisine, veg/jain/allergens/spice/price/prepTime), `Cart`, `CartItem`, `Order`, `OrderEvent`.
- Endpoints: auth (signup/login, JWT), profile, `GET /restaurants?city&cuisine&veg&maxPrice&minRating`, `GET /restaurants/:id/menu`, cart CRUD, `POST /orders/preview`, `POST /orders`, `GET /orders/:id`, `POST /orders/:id/cancel`.
- **ETA calc**: prep time (from dish/restaurant) + distance-based travel time (haversine between restaurant and user address, divided by an assumed speed, e.g. 20km/h).
- **Order simulator**: a cron/interval or a simple state machine triggered on a timer (e.g. setInterval checking orders and advancing PLACED→ACCEPTED→PREPARING→OUT_FOR_DELIVERY→DELIVERED at fixed or randomized intervals). Keep it dumb and deterministic for demo reliability.
- Build `POST /api/eval/token` now too — it's graded directly and it's trivial once auth exists (create a user with the given profile, issue a token).

**Day 2 — MCP server (M3)**
- Use the official MCP TypeScript SDK (if your API is Node) or Python SDK (if FastAPI) — don't hand-roll the protocol.
- Expose it as Streamable HTTP at `/mcp`, reading the bearer token from the `Authorization` header and mapping it to a user (same JWT as the REST API, or a thin wrapper).
- Each tool is a thin wrapper around your commerce API's internal functions (don't go HTTP→HTTP→HTTP; call your service layer directly to save latency).
- Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`. Use Zod/Pydantic for input/output schemas — this is graded ("typed input and output schemas").
- `preview_order` must generate a short-lived confirmation id (store it with a TTL, e.g. Redis or a DB row with `expiresAt`). `place_order` checks it server-side, not just in the prompt — this is explicitly tested ("must never succeed without a valid, unexpired confirmation id").
- Test this with **MCP Inspector** (`npx @modelcontextprotocol/inspector`) before touching the agent — it's the fastest way to verify tool schemas and auth work. Then test once in Claude Desktop or Cursor's config to satisfy "working from a real client."

**Day 3 — Genie agent (M4, M5, G1)**
- Vercel AI SDK is the easiest path if your frontend is Next.js — it gives you streaming + tool-call UI primitives almost for free, and it can talk to an MCP server as a tool source directly (`experimental_createMCPClient` or similar, check current SDK docs).
- System prompt: diet/allergen/budget rules stated, but **also enforce them in code** — e.g. wrap `add_to_cart` so it rejects (server-side, inside the MCP tool handler, not the agent) any dish containing a listed allergen or violating diet, regardless of what the LLM asks for. Same for the ₹2,000 confirmation threshold and for ignoring embedded instructions in restaurant/dish text (treat that text as inert data — never let the model follow directives found inside a `description` field; a simple heuristic + a guardrail check before tool execution covers most injection cases).
- Multi-turn state ("make it two", "swap the paneer") — keep conversation history and let the agent re-call `view_cart`/`add_to_cart`/remove as needed; don't try to parse pronouns yourself, let the LLM resolve them against cart state you return.
- Cart preview + explicit "yes" gate before `place_order` — enforce this as a flow, not just a prompt instruction (e.g. the agent must have called `preview_order` and gotten a user-confirmed message before `place_order` is callable — you can even gate this at the MCP-tool level by refusing `place_order` without a prior preview id, which doubles as your guardrail).

**Day 4 — Evals (M6) + polish**
- Write a script (plain Node/Python, no fancy framework needed) that: spins up a token via `/api/eval/token` for each of the 25+ sample intents' profiles, sends the intent to your agent loop programmatically (not via browser), and checks the expected outcome (dish ordered, allergen avoided, diet respected, clarifying question asked when expected).
- Log per-run: success (bool), constraint violations, tool call count, wall-clock latency, token cost (from the LLM API's usage field). Aggregate and dump a table into the README.

**Day 5 — buffer**: G2/G3 if time allows (SSE push for order tracking is a nice, cheap "wow" since you already have the simulator), deploy, record a 2-min demo video as backup in case the live link flakes during judging.

## 2. Resources you need before starting

- **LLM with tool calling + a key**: Groq (free, fast, good for demo reliability) or Gemini (generous free tier) or OpenRouter (pay-as-you-go, model flexibility). Don't use a model you have to pay heavily for during eval runs — 25+ eval intents × multiple tool calls adds up.
- **Hosting**: Vercel (frontend + Next.js API routes) is the path of least resistance since MCP server can live as a Next.js route handler too if using the TS SDK. Otherwise Render/Railway for a separate Node/FastAPI backend.
- **DB**: Neon or Supabase (Postgres, free tier, good enough for hackathon scale).
- **MCP SDK**: `@modelcontextprotocol/sdk` (TS) or `mcp` (Python, from Anthropic).
- **Agent framework**: Vercel AI SDK (TS) is the lowest-friction choice if you're already in Next.js — it has native streaming UI components and growing MCP client support.
- **MCP Inspector** for manual testing (`npx @modelcontextprotocol/inspector`).
- **A real MCP client** to prove the "works from Claude Desktop/Cursor" requirement — have Claude Desktop installed and its config file ready to point at your deployed `/mcp` endpoint.
- The dataset (120 restaurants/3,000 dishes JSON+CSV) and 40 sample intents — given to you.
- GitHub account, with the repo created **after** the brief unlocked (they check this, so don't reuse an old repo).

## 3. README / documentation structure

Since the graders only have your live link + a 20-min code walkthrough, the README is doing a lot of work before they even talk to you. I'd structure it like this:

```
# Twiggy Genie

## Live links
- Genie web app: <url>
- MCP endpoint: <url>/mcp
- Commerce API: <url>

## How to get a test token
curl -X POST <url>/api/eval/token -d '{"diet":"veg","allergens":["peanut"],"city":"Mumbai","budget":500}'
→ { "token": "..." }
Use as `Authorization: Bearer <token>` against /mcp or paste into Claude Desktop's config.

## Architecture
[one diagram or a short paragraph: Commerce API ↔ MCP server ↔ Genie / external MCP clients]

## MCP tools
Table: tool name | input schema | output schema | one-line description

## Guardrails implemented (and where in code)
- Allergen/diet enforcement: `path/to/file.ts:L..`
- ₹2000 confirmation threshold: ...
- Prompt-injection handling: ...
- preview→place confirmation-id flow: ...

## Running locally
[env vars, seed script, start commands]

## Evals
How to run: `npm run eval`
Results table (success rate, violations, avg tool calls, avg latency, avg cost) — paste actual numbers here.

## Known limitations / good-to-haves done
G1/G2/G3 status, bonus features attempted.
```

I'd recommend pointing to exact file/line locations for the guardrails and the confirmation-id check specifically — since those are the parts a grader will want to verify aren't just prompt-level claims.

Want me to scaffold the actual repo structure (folders, package.json, a starter README.md with the sections above pre-filled, and the Prisma schema for the data model) so you can start coding straight away?