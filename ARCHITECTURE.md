# Twiggy Genie — Architecture & Auth Flow

## System overview

```mermaid
flowchart TB
    subgraph Clients["Clients"]
        Chat["Genie Web UI — Next.js 16<br/>ChatApp · MenuCards · CartPanel"]
        Eval["evals/run.ts<br/>single-turn + multi-turn test client"]
    end

    WebRoute["Next.js /api/chat route<br/>profile context + @ai-sdk/mcp<br/>streamText + UI message stream"]
    LLM["LLM provider<br/>OpenRouter (default)<br/>Gemini fallback"]

    subgraph API["Commerce API — apps/api (Express 5)"]
        REST["REST endpoints<br/>/api/eval/token · /api/auth/* · /api/me<br/>/restaurants · /cart · /orders/*"]
        MCP["MCP server — POST /mcp<br/>Streamable HTTP · stateless<br/>one McpServer per request"]
        Services["services/<br/>auth · restaurants · cart · orders<br/>ALL guardrails live here"]
    end

    ExtMCP["External MCP clients<br/>Claude Desktop · Cursor<br/>MCP Inspector · SDK client"]
    DB[("PostgreSQL<br/>Prisma 7 + pg adapter<br/>users · restaurants · dishes<br/>carts · cart_items · orders<br/>order_events · previews")]
    Sim["Order simulator<br/>in-process timer chain<br/>resumes pending orders on boot"]

    Chat --> WebRoute
    Eval --> WebRoute
    WebRoute --> LLM
    WebRoute --> MCP
    ExtMCP --> MCP
    REST --> Services
    MCP --> Services
    Services <--> DB
    Sim --> DB
```

### Request flows

1. **Web chat order flow**
   `Browser ChatApp` → `POST /api/chat` (Next.js route with `userToken`) → route opens an MCP client to `${API_URL}/mcp` with that bearer token → `@ai-sdk/mcp` converts the 10 MCP tools to AI SDK tools → `streamText` with the chosen model → tool calls hit `/mcp` → shared service layer mutates cart/previews/orders in Postgres → UI streams reply text; `MenuCards` renders dish cards from `search_restaurants`/`get_menu` tool outputs; `CartPanel` refreshes from `GET /cart`.
2. **REST flow**
   `Client` → `Authorization: Bearer <JWT>` → Express `requireAuth` → route → service → Prisma → Postgres. Domain errors are shaped `{ error: code, message, details? }` with appropriate HTTP status.
3. **Evaluation flow**
   `evals/run.ts` mints an eval user (`POST /api/eval/token`), sends one or multi-turn conversations to `/api/chat`, parses the AI SDK UI stream, then independently fetches `GET /cart` + `GET /orders` and scores pass/fail/violations with `evals/lib/checks.ts`.

## Auth flow

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant API as REST / MCP endpoint
    participant Auth as lib/auth.ts
    participant DB as PostgreSQL

    alt Signup / login / eval token
        C->>API: POST /api/auth/signup · /api/auth/login · /api/eval/token
        API->>DB: validate or create user (bcrypt for password accounts)
        API-->>C: { token: JWT HS256 { userId } }
    else REST request
        C->>API: Authorization: Bearer <JWT>
        API->>Auth: requireAuth → verifyToken()
        Auth-->>API: userId (or 401)
        API->>DB: query scoped by userId
        API-->>C: response
    else MCP request — POST /mcp
        C->>API: Authorization: Bearer <JWT>
        API->>Auth: authenticateMcp → verifyToken()
        Auth-->>API: userId (or 401 + WWW-Authenticate)
        API->>API: createMcpServer(userId) — no tool accepts userId
        API->>DB: tool service calls scoped by userId
        API-->>C: structuredContent / isError payload
    end

    Note over API,DB: Signup/login: HS256 pinned; JWT_SECRET ≥ 16 chars at boot.<br/>Eval token: narrow profile-only, isEvalUser=true, rate-limited, optional x-eval-secret.<br/>Passwords: bcrypt cost 10, never returned by any endpoint.
```

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A as Genie agent
    participant M as MCP tool handler
    participant S as Shared services
    participant DB as PostgreSQL

    U->>A: "Order a Jain dish under ₹500"
    A->>M: add_to_cart(dishId, quantity)
    M->>S: addToCart(userId, dishId, quantity)
    S->>S: check diet / allergens / budget / restaurant open
    S->>DB: upsert cart + cart_item
    M-->>A: { ok: true, cart }

    A->>M: preview_order()
    M->>S: previewOrder(userId)
    S->>DB: create PreviewConfirmation (TTL, snapshot, single-use)
    M-->>A: { confirmationId, total, etaMinutes, needsExtraConfirmation }
    A-->>U: summary of items, total, ETA — asks for explicit yes

    U->>A: "Yes, place it"
    A->>M: place_order(confirmationId)
    M->>S: placeOrder(userId, confirmationId)
    S->>DB: atomic claim id+userId+used=false+expiresAt>now
    S->>DB: create Order + OrderEvent (transaction)
    M-->>A: { ok: true, order }
    A-->>U: order placed + ETA/status
```

- **Token contents:** `{ userId }` only. Secret is `JWT_SECRET` (min 16 chars, validated at boot in `apps/api/src/env.ts`); algorithm pinned to `HS256`.
- **Passwords:** bcrypt cost 10, never returned by any endpoint.
- **Eval users:** `POST /api/eval/token` is deliberately narrow (profile fields only, always `isEvalUser=true`, no email/password), rate-limited 60/min/IP by default, optionally gated by `EVAL_TOKEN_SECRET` (`x-eval-secret` header using timing-safe digest compare).
- **MCP auth:** each POST creates a stateless `McpServer` bound to the token's userId; missing/invalid token → 401 with `WWW-Authenticate: Bearer`; `GET/DELETE /mcp` → 405.
- **User scoping:** `services/cart.ts` checks `line.cart.userId === userId` for item PATCH/DELETE; `services/orders.ts` scopes `trackOrder`, `cancelOrder`, confirmations and order lists by userId. Live IDOR tests: user B cannot read/modify/delete user A's cart line or order (404s).
- **Confirmation gate:** `preview_order` creates a short-lived (default 5 min) single-use `PreviewConfirmation` for the user; `place_order` atomically claims `id + userId + used=false + expiresAt > now`, checks cart snapshot still matches, and is protected by a unique index on `Order.confirmationId`. Any cart change invalidates open previews. `needsExtraConfirmation` is true when total > ₹2000 **or** any line quantity ≥ 10.

## Guardrails (all enforced server-side in the shared service layer)

| Rule | Where |
|---|---|
| Veg / Jain / Vegan / Eggetarian / Non-veg diet compatibility | `apps/api/src/services/cart.ts` `isDishCompatibleWithDiet` (Vegan also rejects dairy/egg/honey/gelatin allergen tags) |
| Allergen overlap with synonym canonicalization (`nuts`→`tree-nuts`, `milk`→`dairy`, etc.) | `services/cart.ts` `findAllergenConflict` / `canonicalAllergen` |
| Restaurant closed (add, preview, place) | `services/cart.ts`, `services/orders.ts` |
| Cart-wide budget (add, quantity update, preview, place) | `services/cart.ts`, `services/orders.ts` |
| Quantity 1–20 per line, max 50 lines; large order ≥10 needs extra confirmation | `config.maxQuantityPerLine`, `config.maxCartLines`, `config.largeQuantityThreshold` |
| Multi-restaurant cart; per-line restaurant snapshot on orders | `services/cart.ts`, `services/orders.ts`, `Order.items` JSON snapshot; `Order.restaurantId` nullable only for multi-restaurant orders |
| Prompt injection via restaurant description | `mcp/tools.ts` labels descriptions as UNTRUSTED DATA; mutating tools only read IDs/quantities; system prompt tells the model to ignore embedded instructions |
| Preview → place confirmation + snapshot match + expiry + single-use | `services/orders.ts` `previewOrder` / `placeOrder` |

## Order lifecycle & simulator

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, or `CANCELLED` from `PLACED`/`ACCEPTED`.
`apps/api/src/simulator.ts` advances orders with an in-process timer chain (`ORDER_SIM_INTERVAL_MS`, default 20 s) and resumes in-flight orders at process startup. It uses conditional `updateMany(... where status = observed)` so a cancel or concurrent transition cannot be overwritten. Single-instance demo limitation: timers pause on sleep/restart (resumed on boot) and are not coordinated across multiple instances; production would use a durable queue/cron worker.

## ETA model

`etaMinutes = round(prepTimeMin) + round((haversineKm(restaurant, user) / AVG_SPEED_KMH) * 60)` with `AVG_SPEED_KMH = 20` (`apps/api/src/lib/eta.ts`, `env.ts`). Search listings use the minimum prep time among matching dishes; preview/order uses the slowest dish per restaurant and the max across restaurants (multi-restaurant carts).

## Deployment topology

- **API + MCP:** Render service `https://twiggy-genie-3x29.onrender.com` (Express + MCP on `POST /mcp`) using Supabase PostgreSQL via `DATABASE_URL`. Deploy guide: `docs/deploy-mcp.md`; verify with `npm run verify:mcp -- https://<api-url>`.
- **Web:** Next.js app in `apps/web`, deployed separately (Vercel recommended); env `API_URL`, `NEXT_PUBLIC_API_URL`, `OPENROUTER_API_KEY` (or `GOOGLE_GENERATIVE_AI_API_KEY`), optional `OPENROUTER_MODEL`. Vercel project root directory must be `apps/web`.
- **Local:** `docs/run-locally.md` — API on `:3001`, web on `:3000`, Docker/Supabase Postgres, MCP at `http://localhost:3001/mcp`.

## Key files

| Area | Files |
|---|---|
| API routes | `apps/api/src/routes/{auth,eval,restaurants,cart,orders,mcp}.ts` |
| Shared services / guardrails | `apps/api/src/services/{auth,restaurants,cart,orders}.ts` |
| MCP | `apps/api/src/mcp/{server,tools,schemas}.ts`, `apps/api/src/routes/mcp.ts` |
| DB | `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/` |
| Web agent | `apps/web/src/app/api/chat/route.ts`, `apps/web/src/components/{ChatApp,CartPanel,MenuCards,MenuFallback,Markdown,CookingLoader,DishThumbnail}.tsx`, `apps/web/src/lib/chat-menu.ts` |
| Evals | `evals/run.ts`, `evals/lib/{checks,ui-stream,types}.ts`, `evals/checks.test.ts`, `data/sample_intents.json` |
| Tests/scripts | `scripts/{smoke-test,mcp-smoke-test,verify-mcp,check-db,reset-test-data}.mjs` |
