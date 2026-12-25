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
    DB[("PostgreSQL<br/>Prisma 7 + pg adapter<br/>users · restaurants · dishes<br/>carts · cart_items · orders<br/>order_events · previews · activity_logs")]
    Activity["ActivityLog service<br/>logActivity / listActivity<br/>source: REST · MCP · SYSTEM"]
    Sim["Order simulator<br/>in-process timer chain<br/>resumes pending orders on boot"]

    Chat --> WebRoute
    Eval --> WebRoute
    WebRoute --> LLM
    WebRoute --> MCP
    ExtMCP --> MCP
    REST --> Services
    MCP --> Services
    Services <--> DB
    Services --> Activity
    Activity --> DB
    Sim --> DB
    Sim --> Activity
```

### Request flows

1. **Web chat order flow**
   `Browser ChatApp` → `POST /api/chat` (Next.js route with `userToken`) → route opens an MCP client to `${API_URL}/mcp` with that bearer token → `@ai-sdk/mcp` converts the 11 MCP tools to AI SDK tools → `streamText` with the chosen model → tool calls hit `/mcp` → shared service layer mutates cart/previews/orders in Postgres → UI streams reply text; `MenuCards` renders dish cards from `search_restaurants`/`get_menu` tool outputs; `CartPanel` refreshes from `GET /cart`.
2. **REST flow**
   `Client` → `Authorization: Bearer <JWT>` → Express `requireAuth` → route → service → Prisma → Postgres. Domain errors are shaped `{ error: code, message, details? }` with appropriate HTTP status.
3. **Evaluation flow**
   `evals/run.ts` mints an eval user (`POST /api/eval/token`), sends one or multi-turn conversations to `/api/chat`, parses the AI SDK UI stream, then independently fetches `GET /cart` + `GET /orders` and scores pass/fail/violations with `evals/lib/checks.ts`.

## Data model

PostgreSQL with Prisma 7 (`packages/db/prisma/schema.prisma`). All cart, order, preview and activity rows are owned by a `User`; API and MCP code always resolve the owner from the verified JWT, never from request arguments.

```mermaid
erDiagram
    USER ||--o| CART : owns
    USER ||--o{ ORDER : places
    USER ||--o{ PREVIEW_CONFIRMATION : requests
    USER ||--o{ ACTIVITY_LOG : has
    CART ||--o{ CART_ITEM : contains
    DISH ||--o{ CART_ITEM : ordered_as
    RESTAURANT ||--o{ DISH : serves
    RESTAURANT ||--o{ ORDER : receives
    ORDER ||--o{ ORDER_EVENT : records

    USER {
        string id PK
        string email UK "nullable, unique when present"
        string password "bcrypt hash, null for eval users"
        string name "optional"
        string address "optional"
        float lat "optional home location"
        float lng "optional home location"
        string city "dataset city name"
        string diet "Diet enum"
        string allergens "text array"
        int budget "whole rupees, default 500"
        boolean isEvalUser "true for eval/demo accounts"
        datetime createdAt
    }

    RESTAURANT {
        string id PK
        string name
        string cuisine "text array"
        string city "indexed"
        float lat
        float lng
        float rating
        boolean isOpen "default true"
        string description "untrusted data, shown as inert text"
        string openHours "optional dataset value"
        int priceBand "optional 1 to 4"
    }

    DISH {
        string id PK
        string restaurantId FK
        string name
        string cuisine
        string diet "Diet enum, index"
        boolean isJain "default false"
        int spiceLevel "0 to 5"
        string allergens "text array"
        int price "INR whole rupees"
        int prepTimeMin
        float rating
    }

    CART {
        string id PK
        string userId FK "unique, one active cart per user"
        datetime createdAt
    }

    CART_ITEM {
        string id PK
        string cartId FK
        string dishId FK "unique with cartId, one line per dish"
        int quantity "default 1"
    }

    ORDER {
        string id PK
        string userId FK
        string restaurantId FK "nullable for multi-restaurant order"
        string status "OrderStatus enum"
        int total "INR whole rupees"
        int etaMinutes
        string confirmationId UK "nullable, unique preview link"
        json items "snapshot of dishes, quantity and price"
        datetime createdAt
    }

    ORDER_EVENT {
        string id PK
        string orderId FK
        string status "OrderStatus enum"
        datetime at
    }

    PREVIEW_CONFIRMATION {
        string id PK
        string userId FK
        json cartSnapshot "items, prices, restaurants at preview time"
        int total
        int etaMinutes
        datetime expiresAt
        boolean used "default false"
        datetime createdAt
    }

    ACTIVITY_LOG {
        string id PK
        string userId FK
        string action "ActivityAction enum"
        string source "REST, MCP or SYSTEM"
        string title
        string detail "optional, clipped"
        json metadata "optional, no secrets"
        datetime createdAt
    }
```

**Relations and invariants**

| Model | Purpose and key rules |
|---|---|
| `User` | Profile, city coordinates, diet, allergens, budget and `isEvalUser`. Email is optional and unique because eval/demo users have no password. |
| `Restaurant` | Catalog entry with coordinates, rating, `isOpen`, optional hours/price band and untrusted description text. Indexed by `city`. |
| `Dish` | Belongs to one restaurant. Stores base `diet`, `isJain`, spice level, allergen array, price in rupees, prep time and rating. Indexed by `restaurantId` and `diet`. |
| `Cart` | One active cart per user (`userId` unique). Deleting a user cascades to carts. |
| `CartItem` | One line per dish via `@@unique([cartId, dishId])`; re-adding a dish increments quantity. Deleting a cart cascades to items. |
| `Order` | Stores totals, ETA, status, nullable `restaurantId` for multi-restaurant carts, a JSON `items` snapshot and a unique nullable `confirmationId`. Indexed by user and restaurant. |
| `OrderEvent` | Immutable status timeline for tracking; cascades with its order. |
| `PreviewConfirmation` | Short-lived quote bound to a user and `cartSnapshot`. `place_order` requires unused, unexpired confirmation and matching cart snapshot. |
| `ActivityLog` | User-scoped audit entry with action, source, title, detail and optional metadata. Indexed by `[userId, createdAt]` and `action`. |

Enums:
- `Diet`: `VEG`, `JAIN`, `VEGAN`, `EGGETARIAN`, `NONVEG`.
- `OrderStatus`: `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, `CANCELLED`.
- `ActivityAction`: `ACCOUNT_CREATED`, `LOGIN`, `PROFILE_UPDATED`, `CART_ITEM_ADDED`, `CART_ITEM_UPDATED`, `CART_ITEM_REMOVED`, `CART_CLEARED`, `ORDER_PLACED`, `ORDER_STATUS_CHANGED`, `ORDER_CANCELLED`, `GUARDRAIL_BLOCKED`.
- `ActivitySource`: `REST`, `MCP`, `SYSTEM`.

Key storage choices:
- Prices and budgets are integer rupees, not floating point.
- Order items are copied into `Order.items` so later menu or price changes cannot alter historical orders.
- Cart and order mutations serialize per user with a row lock on `User` inside interactive transactions; confirmation claiming is atomic and single-use.
- The database schema is versioned in `packages/db/prisma/migrations/`; `packages/db/src/seed.ts` loads 120 restaurants and 3,000 dishes from `data/`.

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
        API->>DB: ActivityLog ACCOUNT_CREATED / LOGIN
        API-->>C: { token: JWT HS256 { userId } }
    else Profile read / update
        C->>API: GET /api/me or PATCH /api/me (strict profile fields)
        API->>Auth: requireAuth → verifyToken()
        API->>DB: validate city, cart-conflict check, update own user
        API->>DB: ActivityLog PROFILE_UPDATED
        API-->>C: PublicUser (no password) / 409 cart_conflict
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

    Note over API,DB: Signup/login pins HS256 and requires JWT_SECRET at least 16 chars at boot.
    Note over API,DB: Eval token is narrow (profile-only), isEvalUser=true, rate-limited, optional x-eval-secret.
    Note over API,DB: Passwords use bcrypt cost 10 and are never returned by any endpoint.
    Note over API,DB: Web stores JWT in localStorage twiggy-token. Sign out clears it and remounts the desk.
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
- **Web accounts:** `AuthScreen` (`apps/web/src/components/AuthScreen.tsx`) handles signup/login/demo; the logged-in token lives in `localStorage` (`twiggy-token`) and is validated with `GET /api/me` on load. `Profile` opens `ProfileDialog` (`PATCH /api/me`), which updates header chips, cart checks and the profile context Genie receives on the next turn. **Sign out** clears the stored token and unmounts the token-keyed order desk, so chat/cart/activity state cannot carry over between accounts. The optional demo button uses `POST /api/eval/token` and labels the session “Demo account.”
- **User scoping:** `services/cart.ts` checks `line.cart.userId === userId` for item PATCH/DELETE; `services/orders.ts` scopes `trackOrder`, `cancelOrder`, confirmations and order lists by userId. Live IDOR tests: user B cannot read/modify/delete user A's cart line or order (404s).
- **Confirmation gate:** `preview_order` creates a short-lived (default 5 min) single-use `PreviewConfirmation` for the user; `place_order` atomically claims `id + userId + used=false + expiresAt > now`, checks cart snapshot still matches, and is protected by a unique index on `Order.confirmationId`. Any cart change invalidates open previews. `needsExtraConfirmation` is true when total > ₹2000 **or** any line quantity ≥ 10.

## Per-user activity log flow

```mermaid
sequenceDiagram
    autonumber
    participant U as Web UI / ActivityPanel
    participant A as Genie agent / MCP client
    participant API as REST route / MCP route
    participant S as Shared services
    participant L as ActivityLog (PostgreSQL)

    Note over API: AsyncLocalStorage source = REST or MCP.
    Note over API: Simulator timers log explicitly with source SYSTEM.
    U->>API: POST /cart/items (or PATCH / remove)
    A->>API: MCP add_to_cart / update_cart_item / remove_from_cart
    API->>S: addToCart(userId, dishId, quantity)
    S->>S: guardrails (diet / allergens / budget / closed)
    alt guardrail fails
        S->>L: GUARDRAIL_BLOCKED (code, dish, reason) with userId
        S-->>API: HttpError 422 / 409
    else success
        S->>L: CART_ITEM_ADDED / UPDATED / REMOVED with userId + source
        S-->>API: CartView
    end
    API->>S: placeOrder(userId, confirmationId) / cancelOrder(userId, orderId)
    S->>L: ORDER_PLACED / ORDER_CANCELLED with userId + source
    Note over L: Simulator writes ORDER_STATUS_CHANGED source SYSTEM.
    Note over L: Progresses ACCEPTED to PREPARING to OUT_FOR_DELIVERY to DELIVERED.
    U->>API: GET /activity?limit=12 (Bearer JWT)
    A->>API: POST /mcp get_activity_log({ limit, before })
    API->>S: listActivity(userId, { limit, before })
    S->>L: findMany where userId + cursor check
    L-->>API: logs[] + nextCursor
    API-->>U: { logs, nextCursor } → ActivityPanel renders titles/details/time/source
```

- **User scoping:** `userId` always comes from the verified JWT (REST middleware or per-request MCP server). No activity endpoint or tool accepts a client-supplied `userId`; `before` cursors are validated as belonging to that user (`400 invalid_cursor` otherwise).
- **Source tagging:** an Express middleware runs REST requests in `runWithActivitySource("REST")`; `routes/mcp.ts` runs the MCP transport inside `runWithActivitySource("MCP")`; simulator timers pass `source: "SYSTEM"` explicitly.
- **Failure isolation:** `logActivity` catches and reports its own write errors so an activity-log failure never breaks a cart or order request; log title/detail are clipped (160/500 chars) and metadata never includes tokens or password material.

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

## Trade-offs

| Decision | Why we chose it | Cost / limitation |
|---|---|---|
| Separate long-running Express API instead of Next.js serverless routes | Express 5 hosts the stateless Streamable HTTP MCP endpoint and a single shared service layer for REST and MCP. Render keeps the process alive, which the in-process order simulator needs. | Two deployments to configure and keep in sync; Render free tier sleeps and cold starts; the API is one instance, so it cannot be horizontally scaled without moving timers and rate limits to shared infrastructure. |
| Shared service layer for REST and MCP guardrails | Diet, allergen, budget, closed-restaurant, confirmation and ownership checks cannot be bypassed by calling MCP directly or by prompting the model. | Every rule needs a service-level test; tool responses and REST errors must stay aligned; more server work per request than trusting the model. |
| Stateless MCP with per-request user-bound server | No MCP session state to leak or persist; each tool call is scoped by the bearer JWT; external clients such as Claude Desktop, Cursor and Inspector work with the same endpoint. | Every request authenticates and constructs a server; no long-lived MCP subscriptions or server-pushed events; `GET` and `DELETE /mcp` return `405`. |
| JWT in localStorage instead of server sessions or cookies | One bearer token works across the web app, REST and external MCP clients; no session store; expired tokens are cleared client-side and sign-out remounts the workspace. | LocalStorage tokens are readable by JavaScript if XSS occurs; no refresh token, rotation or server-side revocation; expiry forces sign-in again; CORS origin must be configured. |
| JWT secret and eval token gate kept optional and narrow | `/api/eval/token` is directly callable by graders without a custom header; the endpoint creates only profile-only eval users, is rate-limited and optionally gated by `EVAL_TOKEN_SECRET`. | Leaving the secret empty allows anyone to mint eval users at the rate limit; production should gate it; `isEvalUser` limits what those accounts represent but does not make the endpoint private. |
| Preview then place with short-lived, single-use confirmation | `place_order` never succeeds from model text alone; confirmation IDs expire, are bound to the user, match the cart snapshot and are atomically claimed. | Extra round trip and UX confirmation step; cart changes invalidate previews; stale preview retry requires a new preview; 5-minute TTL is a compromise between safety and slow users. |
| Multi-restaurant cart stored as one order | Users can mix dishes across kitchens in one chat flow; order lines carry restaurant snapshots and `Order.restaurantId` stays null for multi-restaurant orders. | Simpler single-restaurant foreign key is lost; ETA is max across kitchens; UI must show multiple restaurants; per-restaurant split orders and cancellation semantics are not modelled. |
| Per-user row lock and interactive transactions | `SELECT ... FOR UPDATE` on `User` serializes cart updates, quantity edits, previews and placement for one user, preventing budget and quantity races. | Higher lock wait and transaction timeout under concurrent requests; per-user only, not a global lock; long transactions can fail with `maxWait`/`timeout` settings. |
| In-process rate limits and simulator | No Redis, cron worker or queue needed for a hackathon demo; timers resume pending orders after a restart. | Limits reset on restart and are per process; timers pause on free-tier sleep; multiple instances would duplicate timers; production needs Redis or a durable queue. |
| Deterministic chat scope guard plus compact system prompt | Off-topic, injection, secret and abuse checks run before the model, saving tokens and giving predictable localized replies; high-risk rules stay in server code. | Heuristic checks can miss novel phrasing and need maintenance; borderline messages still rely on the model prompt; a separate moderation model would add latency, cost and another provider. |
| Server-side conversation trimming instead of a saved summary | Client and server keep at most 12 messages / 48k characters and strip older tool payloads; prevents model context and request body overflow without a new conversation table. | Earlier conversation detail is dropped; users may need to restate constraints; tool results from older turns disappear from model context, so the model must call tools again. |
| Server-only `API_URL` passed as a prop | No `NEXT_PUBLIC_*` browser-exposed config; browser and `/api/chat` use the same configured API base, and Vercel does not need a public env variable. | Pages are prerendered with the build-time value, so changing `API_URL` requires a redeploy; `CORS_ORIGIN` on Render must still allow the Vercel origin. |
| Browser Web Speech API for voice and playback | No audio leaves the device, no transcription bill and no API key; wake word, command capture and read-aloud stay in the browser. | Best support is Chrome/Edge; Indian English voices depend on installed system voices; recognition accuracy varies with accent and background noise; hidden tabs pause. |
| Open-Meteo weather suggestions with time-slot fallback | Small optional client fetch using rounded saved-city coordinates; no weather API key; failure or pleasant weather leaves time-of-day chips. | Depends on a third-party network request and browser geolocation coordinates; third-party availability or rate limits degrade to time-only suggestions; weather is current conditions, not forecast. |
| Prisma 7 with PostgreSQL driver adapter and Supabase session pooler | Typed schema, migrations and transactional Prisma client work on Render with IPv4 reachable pooler host. | Requires `uselibpqcompat=true` and SSL on Supabase; migrations and seed resets are destructive; Prisma client generation adds build steps. |

## Deployment topology

- **API + MCP:** Render service `https://twiggy-genie-3x29.onrender.com` (Express + MCP on `POST /mcp`) using Supabase PostgreSQL via `DATABASE_URL`. Deploy guide: `docs/deploy-mcp.md`; verify with `npm run verify:mcp -- https://<api-url>`.
- **Web:** Next.js app in `apps/web`, deployed separately (Vercel recommended); env `API_URL` (server-only; passed to client components as a prop), `OPENROUTER_API_KEY` (or `GOOGLE_GENERATIVE_AI_API_KEY`), optional `OPENROUTER_MODEL`. Vercel project root directory must be `apps/web`.
- **Local:** `docs/run-locally.md` — API on `:3001`, web on `:3000`, Docker/Supabase Postgres, MCP at `http://localhost:3001/mcp`.

## Key files

| Area | Files |
|---|---|
| API routes | `apps/api/src/routes/{auth,eval,restaurants,cart,orders,mcp}.ts` |
| Shared services / guardrails | `apps/api/src/services/{auth,restaurants,cart,orders}.ts` |
| MCP | `apps/api/src/mcp/{server,tools,schemas}.ts`, `apps/api/src/routes/mcp.ts` |
| DB | `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/` |
| Web agent | `apps/web/src/app/api/chat/route.ts`, `apps/web/src/components/{ChatApp,AuthScreen,ProfileDialog,CartPanel,ActivityPanel,MenuCards,MenuFallback,Markdown,CookingLoader,DishThumbnail}.tsx`, `apps/web/src/lib/{auth,chat-menu}.ts` |
| Activity log | `apps/api/src/services/activity.ts`, `apps/api/src/routes/activity.ts`, `apps/api/src/mcp/server.ts` (`get_activity_log`), `apps/web/src/components/ActivityPanel.tsx` |
| Evals | `evals/run.ts`, `evals/lib/{checks,ui-stream,types,intents}.ts`, `evals/checks.test.ts`, `data/intents.json` |
| Account/profile endpoints | `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/me`, `PATCH /api/me` (strict profile fields; cart-conflict check; activity log `PROFILE_UPDATED`) | `apps/api/src/routes/auth.ts`, `apps/api/src/services/auth.ts` |
| Tests/scripts | `scripts/{smoke-test,mcp-smoke-test,activity-smoke-test,auth-smoke-test,verify-mcp,check-db,reset-test-data}.mjs` |
