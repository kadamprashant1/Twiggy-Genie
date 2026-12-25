# Run Twiggy Genie locally (Windows PowerShell)

Everything runs from the repo root:

```powershell
cd "C:\Users\kadam\OneDrive\Desktop\Twiggy Genie"
```

## 1. Check prerequisites

```powershell
node -v          # needs 22 or newer
npm -v
```

Your root `.env` is already set up (it currently points `DATABASE_URL` at Supabase, with `JWT_SECRET` and the other API settings). The Supabase database is already migrated and seeded (120 restaurants, 3000 dishes), so you do **not** need Docker or any DB command to start.

If you ever clone fresh on a new machine:

```powershell
npm install      # at repo root, installs all workspaces
```

## 2. Add the web app env file (needed for chat)

Create `apps/web/.env.local` (this file is gitignored):

```env
API_URL="http://localhost:3001"
GOOGLE_GENERATIVE_AI_API_KEY="your-google-ai-studio-key"
```

`API_URL` is server-only; the server page passes it to client components as a prop. No `NEXT_PUBLIC_*` variable is required.

Get a Gemini key at <https://aistudio.google.com/apikey>. Gemini is the primary LLM for chat and MCP tool calling (default model `gemini-3.5-flash-lite`; override with `GEMINI_CHAT_MODEL`); voice input uses the browser Web Speech API and needs no API key. `OPENROUTER_API_KEY` with `OPENROUTER_MODEL` is only a fallback used when `GOOGLE_GENERATIVE_AI_API_KEY` is empty. Without either key, the site still loads and the cart/MCP endpoints work, but chat replies with the "No LLM provider configured" error.

Quick way to create the file from PowerShell (edit the key first):

```powershell
@'
API_URL="http://localhost:3001"
GOOGLE_GENERATIVE_AI_API_KEY="replace-with-your-google-ai-key"
'@ | Set-Content -Encoding utf8 "apps\web\.env.local"
```

## 3. Start the API + MCP (terminal 1)

```powershell
cd "C:\Users\kadam\OneDrive\Desktop\Twiggy Genie"
npm run dev:api
```

Expected output:

```text
[api] Twiggy Commerce API listening on http://localhost:3001
[api] order simulator: on (transitions every 20000ms)
[api] /api/eval/token is open (rate-limited)...
```

Check it: <http://localhost:3001/health> (or `curl http://localhost:3001/health`).

## 4. Start the web app (terminal 2)

Open a second PowerShell window:

```powershell
cd "C:\Users\kadam\OneDrive\Desktop\Twiggy Genie"
npm run dev:web
```

Open <http://localhost:3000>. The page creates a demo profile automatically (Mumbai, vegetarian, no peanuts, ₹500 budget). Try the sample order button or type what you want to eat; the cart panel updates from the API and live order status advances via the simulator.

## 5. Optional checks while both servers run

```powershell
# Database health, migration, seeded counts, integrity (17 checks)
npm run verify:db

# Local API + MCP: health, eval token, 401 guard, tools/list, search, cart (9 checks)
npm run verify:mcp -- http://localhost:3001

# Eval logic unit tests (no servers needed)
npm run eval:checks
```

## 6. Optional: connect MCP Inspector / Cursor locally

Mint a test token:

```powershell
$body = @{ city = "Mumbai"; diet = "veg"; allergens = @("peanut"); budget = 500 } | ConvertTo-Json
$token = (Invoke-RestMethod -Method Post -Uri http://localhost:3001/api/eval/token `
  -ContentType "application/json" -Body $body).token
$env:TWIGGY_TOKEN = $token
```

Run the Inspector against the local MCP endpoint:

```powershell
npx @modelcontextprotocol/inspector
# Transport: Streamable HTTP
# URL: http://localhost:3001/mcp
# Header: Authorization: Bearer <token>
```

Cursor / Claude Code can use the repo configs (`.cursor/mcp.json`, `.mcp.json`) which read `TWIGGY_TOKEN` from the environment.

## 7. Stopping servers / port conflicts

Press `Ctrl+C` in each terminal. If port 3000 or 3001 is still held by an old dev server:

```powershell
netstat -ano | findstr :3000
taskkill /PID <PID> /F
```

Replace `:3000` with `:3001` for the API.

## Optional: use local Docker Postgres instead of Supabase

Only do this if you want an offline database. It edits `DATABASE_URL` in the root `.env` (currently pointing at Supabase).

```powershell
# start the existing container (or create it if missing)
docker start twiggy-postgres
# docker run --name twiggy-postgres -e POSTGRES_USER=twiggy -e POSTGRES_PASSWORD=twiggy `
#   -e POSTGRES_DB=twiggy -p 5432:5432 -d postgres:16-alpine
```

In the root `.env`, set:

```env
DATABASE_URL="postgresql://twiggy:twiggy@localhost:5432/twiggy?schema=public"
```

Then apply migrations and seed once:

```powershell
npm run db:deploy
npm run db:seed
```

Warning: `db:seed` resets catalog tables and clears carts, orders and previews. Do not run it after you have test orders you care about. To go back to Supabase, restore the Supabase `DATABASE_URL` (with `?sslmode=require&uselibpqcompat=true`).
