# Twiggy Genie — Web app

Next.js 16 (App Router, Turbopack) chat UI for the Twiggy Genie food-ordering agent.

**Live UI:** https://twiggy-genie-prashant.vercel.app/

## Run locally

From the repository root:

```bash
npm install
npm run dev:api   # terminal 1 — Commerce API + MCP on http://localhost:3001
npm run dev:web   # terminal 2 — this app on http://localhost:3000
```

`apps/web/.env.local`:

```env
API_URL=http://localhost:3001
NEXT_PUBLIC_API_URL=http://localhost:3001
OPENROUTER_API_KEY=your_key
OPENROUTER_MODEL=google/gemini-2.5-flash
```

See the root [`README.md`](../README.md), [`docs/run-locally.md`](../docs/run-locally.md), and [`ARCHITECTURE.md`](../ARCHITECTURE.md) for the full setup, auth flow, evals and deployment.

## Deploy

Deploy `apps/web` to Vercel with **Root Directory = `apps/web`** and the env vars above (point `API_URL`/`NEXT_PUBLIC_API_URL` at the deployed API).
