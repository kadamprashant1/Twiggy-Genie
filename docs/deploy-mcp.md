# Deploying the Twiggy Genie MCP server

The MCP server is **not a separate app**. It is mounted on the Express Commerce API in `apps/api` at `POST /mcp` (stateless Streamable HTTP, JSON responses, bearer-token authenticated per user). Deploying `apps/api` deploys both the Commerce API and the MCP server.

Recommended hackathon setup:

| Piece | Host | Why |
|---|---|---|
| Commerce API + MCP (`apps/api`) | **Render** Web Service (or Railway) | Long-lived Node server; streamable HTTP works with no serverless adapter |
| Postgres database | **Supabase** (or Neon) | Hosted Postgres with a connection string |
| Genie web app (`apps/web`) | **Vercel** (root directory `apps/web`) | Next.js app; talks to the API |

Render region suggestion: **Singapore** (closest to India). Everything below works the same on Railway; the notes at the end explain the differences.

---

## 1. Create the hosted Postgres database (Supabase)

1. Go to <https://supabase.com>, sign in, **New project**. Pick a region close to your users (Singapore / Mumbai).
2. Wait until the project is healthy. Open **Connect** (top bar) or **Project Settings → Database**.
3. Copy the **Session pooler** connection string (port `5432` on a `*.pooler.supabase.com` host). Do **not** use the Transaction pooler (`:6543`) for migrations.
4. Replace the password placeholder in the string with your database password. If the password has characters like `@ # / ?`, URL-encode them (for example `@` becomes `%40`).
5. Add query parameters to the end. Use this final shape:

```text
postgresql://postgres.<project-ref>:<url-encoded-password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require&uselibpqcompat=true
```

`sslmode=require` turns on TLS. `uselibpqcompat=true` keeps libpq's "encrypt, do not verify the CA chain" behavior because Supabase's pooler presents a self-signed certificate chain and the `pg` driver otherwise fails with `SELF_SIGNED_CERT_IN_CHAIN`. The connection is still encrypted (TLS 1.3); it just does not verify the chain. If you obtain Supabase's CA certificate and configure Node's trust store, you can switch to `sslmode=verify-full` without the compat flag.

Keep this string for both the migration step and Render's `DATABASE_URL`.

---

## 2. Apply migrations and seed the database

Run these in **PowerShell** from the repo root. `$env:DATABASE_URL` overrides the local `.env` value for this terminal session only.

```powershell
cd "C:\Users\kadam\OneDrive\Desktop\Twiggy Genie"
$env:DATABASE_URL = "postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"

npm run db:deploy    # creates all tables from packages/db/prisma/migrations
npm run db:seed      # loads data/restaurants.json + data/dishes.json (run once)
```

Expected: `db:deploy` reports the `20261221071237_init` migration applied (or "No pending migrations"), and `db:seed` prints the seeded restaurant and dish counts.

**Warning:** `db:seed` resets catalog tables and deletes carts, orders and previews (users are kept). Run it before opening the site to users or graders, not after real orders exist.

You can clear the variable afterwards:

```powershell
Remove-Item Env:DATABASE_URL
```

---

## 3. Deploy `apps/api` (Commerce API + MCP) on Render

1. Push your code to GitHub (`main` branch).
2. Go to <https://dashboard.render.com> → **New +** → **Web Service**.
3. Connect GitHub and choose the `Twiggy-Genie` repo.
4. Fill the form:
   - **Name:** `twiggy-genie-api` (the URL becomes `https://twiggy-genie-api.onrender.com` if free; copy the actual URL after creation)
   - **Region:** Singapore (or closest)
   - **Branch:** `main`
   - **Root Directory:** leave **empty** (the monorepo root; do not set `apps/api`)
   - **Runtime:** Node
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Instance Type:** Free (spins down after 15 minutes idle; first request can take 30–60 seconds) or paid always-on if the demo window matters
   - **Health Check Path:** `/health`
5. Add environment variables (**Advanced → Add Environment Variable**):

| Key | Value |
|---|---|
| `NODE_VERSION` | `22` |
| `DATABASE_URL` | your Supabase **Session pooler** URL from step 1 |
| `JWT_SECRET` | a fresh random secret, 16+ characters (command below) |
| `CORS_ORIGIN` | your Vercel web URL later, e.g. `https://twiggy-genie.vercel.app` (set `*` for the first test, then tighten) |
| `ORDER_SIMULATION` | `on` (default) so `track_order` advances during the demo |
| `ORDER_SIM_INTERVAL_MS` | `20000` (default; lower like `5000` for a faster live demo) |

Generate a secret:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Do **not** set `EVAL_TOKEN_SECRET` unless the grading brief tells you to send an `x-eval-secret` header. Leaving it empty keeps `POST /api/eval/token` open (rate-limited), which is what graders call.

Do **not** put LLM provider keys (`OPENROUTER_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`) here; they belong to the web app.

6. Click **Create Web Service**. Watch the **Logs** tab. Build should run `prisma generate`, `tsc`, then start with:

```text
[api] Twiggy Commerce API listening on http://localhost:<PORT>
[api] order simulator: on (transitions every 20000ms)
[api] /api/eval/token is open (rate-limited)...
```

Render injects `PORT`; the app already reads it.

Notes:
- `npm start` runs `node dist/index.js` inside `apps/api`.
- The in-process order simulator is fine for one Render instance. Do not scale this service to multiple instances; timers are per process.
- Free Render services sleep. Before judging, hit `/health` once (or set up a free uptime pinger every 10 minutes) so the first grader request is not a cold start.

---

## 4. Verify the public MCP endpoint

Replace `API` with your Render URL (no trailing slash).

### Option A: one command from the repo

```powershell
npm run verify:mcp -- https://twiggy-genie-api.onrender.com
```

This scripted check calls `/health`, mints a token at `/api/eval/token`, checks that `/mcp` rejects unauthenticated calls, connects through the official MCP SDK (Streamable HTTP) with the bearer token, lists tools, calls `search_restaurants` and `view_cart`, and prints `MCP VERIFY PASSED`.

### Option B: PowerShell smoke check

```powershell
$API = "https://twiggy-genie-api.onrender.com"

Invoke-RestMethod "$API/health"

$body = @{ city = "Mumbai"; diet = "veg"; allergens = @("peanut"); budget = 500 } | ConvertTo-Json
$token = (Invoke-RestMethod -Method Post -Uri "$API/api/eval/token" -ContentType "application/json" -Body $body).token
$headers = @{ Authorization = "Bearer $token" }

# Expect 401 when no bearer token is sent
try {
  Invoke-RestMethod -Method Post -Uri "$API/mcp" -ContentType "application/json" `
    -Body '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
} catch {
  $_.Exception.Response.StatusCode.value__
}
```

Never print or commit `$token`; it is a 30-day JWT for that eval user.

### Option C: MCP Inspector (real MCP client)

```powershell
npx -y @modelcontextprotocol/inspector --cli "$API/mcp" --transport http `
  --header "Authorization: Bearer <TOKEN>" --method tools/list
```

Or open the Inspector UI:

```powershell
npx @modelcontextprotocol/inspector
```

Set **Transport** to **Streamable HTTP**, URL `https://twiggy-genie-api.onrender.com/mcp`, header `Authorization: Bearer <TOKEN>`, click **Connect**, **List Tools**, then call `search_restaurants` with `{ "city": "Mumbai", "veg": true, "maxPrice": 300 }`.

`GET /mcp` and `DELETE /mcp` returning `405` is expected: this server is stateless and only accepts `POST`.

---

## 5. Point real MCP clients at the deployed server

### Claude Desktop

Edit `%APPDATA%\Claude\claude_desktop_config.json` (Windows: `C:\Users\<you>\AppData\Roaming\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-api.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <EVAL_USER_TOKEN>"
      }
    }
  }
}
```

Restart Claude Desktop completely, open a new chat, and ask: “Search for vegetarian restaurants in Mumbai under ₹300”. If your Claude build only accepts `command`-based (stdio) servers, bridge with `mcp-remote` as shown in the README section “Test with a real client”.

### Cursor

Edit `.cursor/mcp.json` in the repo (or your global Cursor MCP settings):

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-api.onrender.com/mcp",
      "headers": { "Authorization": "Bearer ${env:TWIGGY_TOKEN}" }
    }
  }
}
```

Set `TWIGGY_TOKEN` in your Windows environment to a fresh token from step 4.

### Claude Code

Edit `.mcp.json` the same way with `"type": "http"`; the repo file reads `${TWIGGY_TOKEN}` from the environment.

---

## 6. Connect the deployed web app

On Vercel (project with **Root Directory = `apps/web`**), set:

| Variable | Value |
|---|---|
| `API_URL` | `https://twiggy-genie-api.onrender.com` |
| `NEXT_PUBLIC_API_URL` | `https://twiggy-genie-api.onrender.com` |
| `GOOGLE_GENERATIVE_AI_API_KEY` | your Gemini key from <https://aistudio.google.com/apikey> (primary LLM for chat + MCP tool calling; voice input uses the browser, not Google) |
| `GEMINI_CHAT_MODEL` | optional chat model override, default `gemini-3.5-flash-lite` |
| `OPENROUTER_API_KEY` | optional fallback key from <https://openrouter.ai/keys> (used only when `GOOGLE_GENERATIVE_AI_API_KEY` is empty) |
| `OPENROUTER_MODEL` | tool-capable model slug, default `google/gemini-2.5-flash` |

Gemini is preferred whenever `GOOGLE_GENERATIVE_AI_API_KEY` is set; OpenRouter is only the fallback.

Redeploy the web app. Then go back to Render → `twiggy-genie-api` → **Environment** → set:

```text
CORS_ORIGIN=https://your-web-app.vercel.app
```

Save; Render restarts automatically. Open the Vercel site, ask Genie for a dish, and confirm the cart panel updates from `/cart`.

---

## 7. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Build fails with `TS2305: Module '"@prisma/client"' has no exported member` | Prisma client not generated before `tsc` | Build command must be `npm install && npm run build` from the **repo root**; the API build script already runs `prisma generate` first |
| Deploy crashes with `Missing .../data/cities.json` | The derived `cities.json` is not in the deployed checkout (or the build skipped the root `build` script that runs `data:prepare`) | Commit `data/cities.json`, keep Render Build Command as `npm install && npm run build`, and push the latest API changes; `lib/cities.ts` also derives city centroids from the tracked `data/restaurants.json` when `cities.json` is absent |
| Service crashes at start: `Missing JWT_SECRET` or `Missing DATABASE_URL` | Env var missing/typo | Add it under Render → Environment, then Manual Deploy / restart |
| Render deploy cannot reach Supabase / `P1001` or timeout | Direct Supabase host is IPv6-only; Render outbound may be IPv4 | Use the **Session pooler** host (`*.pooler.supabase.com:5432`) and `?sslmode=require&uselibpqcompat=true` |
| `SELF_SIGNED_CERT_IN_CHAIN` when connecting through the pooler | Supabase pooler uses a self-signed certificate chain; newer `pg` treats `sslmode=require` as verify-full | Add `uselibpqcompat=true` next to `sslmode=require` (TLS stays on, CA chain is not verified), or install Supabase's CA cert and use `sslmode=verify-full` |
| `npm run db:deploy` hangs or errors through port 6543 | Transaction pooler does not support migrations | Use the Session pooler or direct connection (port 5432) for `db:deploy` and `db:seed` |
| `POST /mcp` returns `401 missing_token` / `invalid_token` | No `Authorization: Bearer` header, expired token, or API was redeployed with a different `JWT_SECRET` | Mint a fresh token via `/api/eval/token`; keep `JWT_SECRET` stable between deploys |
| MCP client cannot connect, `405` or `404` | Client set to SSE or wrong path | URL must end with `/mcp`; transport must be **Streamable HTTP**; server only accepts `POST` |
| First request takes 30–60 s | Render free instance slept | Wait and retry; keep the service warm with a ping to `/health` before judging, or upgrade to always-on |
| Login works locally but web cart stays empty in production | Browser blocked by CORS or `NEXT_PUBLIC_API_URL` still localhost | Set `CORS_ORIGIN` to the Vercel origin on Render and rebuild the web app after changing `NEXT_PUBLIC_API_URL` (it is baked at build time) |
| Eval tokens fail with `unknown_city` | City not in `data/cities.json` | Use one of the dataset cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai or Pune |
| `track_order` never changes status | Simulator disabled or instance restarted mid-order | Keep `ORDER_SIMULATION=on`, single instance; orders resume simulation after a restart |
| Orders exist but `db:seed` was re-run | Seed resets catalog and dependent rows | Re-run migrations/seed only before opening traffic |

---

## 8. Railway instead of Render (optional)

1. <https://railway.app> → **New Project** → **Deploy from GitHub repo** → choose the repo.
2. Open the service → **Settings**:
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Root Directory:** leave empty
3. **Variables:** add `NODE_VERSION=22`, `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGIN`, `ORDER_SIMULATION=on`.
4. **Settings → Networking → Generate Domain**; use `https://<domain>/mcp` and run `npm run verify:mcp -- https://<domain>`.
5. Railway injects `PORT` automatically; the app already reads it.

## 9. Do not deploy this API to Vercel serverless without changes

`apps/api` is a long-running Express server (`node dist/index.js` injects `PORT` and keeps the MCP transport and simulator alive). Vercel serverless expects an exported handler. If you must host it on Vercel, add a serverless entry that exports the Express app (`api/index.ts` with `@vercel/node`) and accept that in-process order timers are unreliable in serverless. Render or Railway is the simpler, guide-aligned path.

---

## Quick checklist before sharing the live link

- [ ] Supabase schema migrated (`npm run db:deploy`) and seeded (`npm run db:seed`) once
- [ ] `npm run verify:db` passes against the production `DATABASE_URL`
- [ ] Render service healthy at `https://<api>/health`
- [ ] `npm run verify:mcp -- https://<api>` prints `MCP VERIFY PASSED`
- [ ] MCP Inspector connects to `https://<api>/mcp` and `search_restaurants` returns data
- [ ] Vercel web app has `API_URL` + `NEXT_PUBLIC_API_URL` pointing at the Render URL and was rebuilt
- [ ] Render `CORS_ORIGIN` equals the Vercel origin
- [ ] `JWT_SECRET` is strong, stable and not committed anywhere
- [ ] Service pinged once shortly before judging so it is awake
