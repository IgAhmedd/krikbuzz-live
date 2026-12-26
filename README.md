# Krikbuzz Live

Real-time cricket match centre with WebSocket catch-up replay, over-by-over predictions, live leaderboard, moderated fan chat, grounded "Ask the Match" Q&A, configurable multi-provider AI commentary (`Gemini`, `Groq`, `OpenRouter`), PWA offline scorecard support, opt-in wicket notifications, and Web Speech voice ask.

**Documentation:** [ARCHITECTURE.md](./ARCHITECTURE.md) · [TEST_REPORT.md](./TEST_REPORT.md) · [WALKTHROUGH_GUIDE.md](./WALKTHROUGH_GUIDE.md)

## Quick start (local)

Requires **Node.js >= 22.14** (uses built-in `node:sqlite` with WAL mode).

```bash
cp .env.example .env
npm install
npm run dev      # Express + WebSocket hub + Vite dev server on http://localhost:3000
```

Run tests:

```bash
npm test                               # Contract & smoke test suite
npx tsx tests/audit.test.ts            # Full M1–M6 audit suite
npx tsx tests/predictions.test.ts      # Isolated DB prediction scoring matrix
npx tsx tests/moderation.test.ts       # Local regex vs LLM moderation + failover
npx tsx tests/load-5min.test.ts        # Continuous 5-minute 50-client WS load test
```

Production build & run:

```bash
npm run build    # Builds Vite frontend + Workbox SW + bundles dist/server.mjs
npm start        # Runs NODE_ENV=production node dist/server.mjs
```

---

## Multi-Provider AI Architecture

All LLM calls execute strictly **server-side** inside `server/ai.ts`. API keys are never bundled into `src/`, exposed in API responses, or printed in logs.

| Variable | Default | Purpose |
| --- | --- | --- |
| `AI_PROVIDER` | `auto` | `auto`, `gemini`, `groq`, `openrouter`, or `disabled` |
| `AI_FALLBACK_ORDER` | `gemini,groq,openrouter` | Order tried when `AI_PROVIDER=auto` (or fallback after primary) |
| `GEMINI_API_KEY` | *(unset)* | Google AI Gemini key (`@google/genai` Interactions API) |
| `GEMINI_MODEL` | `gemini-helium` | Gemini model ID |
| `GROQ_API_KEY` | *(unset)* | Groq OpenAI-compatible API key |
| `GROQ_MODEL` | `openai/gpt-oss-20b` | Groq model ID (`llama-3.1-8b-instant` is Enterprise-only) |
| `OPENROUTER_API_KEY` | *(unset)* | OpenRouter OpenAI-compatible API key |
| `OPENROUTER_MODEL` | `meta-llama/llama-3.1-8b-instruct:free` | OpenRouter model ID |
| `AI_COMMENTARY_MIN_INTERVAL_MS` | `250` | Minimum per-provider spacing between commentary requests |
| `AI_COMMENTARY_BATCH_SIZE` | `4` | Max queued balls batched into a single commentary LLM call (1–6) |

Resilience features:
- **Zero live-feed blocking**: Every delivery is committed to SQLite and fanned out over WebSocket immediately with factual ball commentary; AI enrichment runs asynchronously in a bounded FIFO queue.
- **Bounded batching**: When multiple deliveries queue up, up to `AI_COMMENTARY_BATCH_SIZE` deliveries are enriched in one JSON call to reduce RPM usage.
- **Circuit breakers**: `429` / quota responses open a per-provider exponential cooldown (`60s` → `2m` → … → `15m`, honoring `Retry-After` when sent). `401`/`403` opens a `5m` cooldown. Three consecutive non-quota failures open a `30s` cooldown.
- **Honest source attribution**: Genuine AI responses store `commentarySource` as `gemini`, `groq`, or `openrouter`. Deterministic fallback responses always store `factual` (commentary/summaries/Ask) or `filter` (local regex moderation) and are never labeled as AI-generated.

---

## Required API & WebSocket Contract

| Method / Route | Auth | Response / Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | `{ "status": "ok", "pubsub": "memory" \| "redis", "connectedFans": <int>, "uptimeSec": <int>, "ai": <non-secret provider state> }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (always role `fan`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET /api/auth/me` | Bearer | Current user profile |
| `POST /api/auth/claim-admin` | Server passcode / bootstrap | Password-verified admin claim (`ADMIN_PASSCODE` required when configured) |
| `GET /api/matches` | Public | List of matches (`demo` always live + `mi-csk`) |
| `GET /api/matches/:id` | Public | Full scorecard, `lastSeq`, innings summaries, viewer count |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ matchId, since, lastSeq, balls: [...] }` strictly after `seq` |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays missed balls in ascending `seq` order before live `{ "type": "ball", "seq": <int> }` frames |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`); `409` if started or duplicate |
| `GET /api/matches/:id/leaderboard` | Public | `{ matchId, leaderboard: [...] }` (`+10` exact, `+3` adjacent, `+0` non-adjacent) |
| `GET /api/matches/:id/chat` | Public | Recent fan chat history |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`; rate-limited (`5 / 10s` → `429`), moderated (`422` if blocked) |
| `POST /api/matches/:id/ask` | Public | `{ question }` → `{ answer, refusal, groundedFacts, source, askedAt }` |
| `POST /api/matches/:id/simulate` | Admin | `{ action?: 'ball'\|'reset'\|'auto_on'\|'auto_off', outcome? }` (`401`/`403` for non-admins) |

---

## Production Deployment (Single Always-On Instance + Persistent SQLite)

Because Krikbuzz Live stores matches, deliveries, predictions, users, and chat in SQLite (`WAL` mode) and runs a continuous in-process ball simulator for `demo`, deploy it as **1 always-running instance** with a **persistent disk/volume** attached.

> **Important**: `REDIS_URL` is optional and should be left blank on a single-instance deployment (the server automatically uses its in-memory WebSocket hub). Secure WebSockets (`wss://`) work automatically because the frontend chooses `wss:` when served over `https:`.

### Option A: Railway (`railway.json` included)

1. Push the repository to GitHub and create a new Railway project from the repo.
2. Railway detects `railway.json` automatically:
   - **Build command**: `npm install && npm run build`
   - **Start command**: `npm start`
   - **Healthcheck path**: `/api/health`
   - **Replicas**: `1` (keep at 1 for SQLite + simulator)
3. Add a **Persistent Volume** to the service mounted at `/data`.
4. Configure **Variables** (server-side only):
   - `NODE_ENV=production`
   - `DB_PATH=/data/krikbuzz.db`
   - `JWT_SECRET=<generate strong 32+ char random string>`
   - `ADMIN_PASSCODE=<strong secret for /api/auth/claim-admin>`
   - `AI_PROVIDER=auto`
   - `AI_FALLBACK_ORDER=groq,gemini,openrouter` *(or whichever provider has active quota)*
   - Set **at least one** live key: `GROQ_API_KEY`, `GEMINI_API_KEY` (billing-enabled), or `OPENROUTER_API_KEY`.
   - Leave `REDIS_URL` empty.
5. Deploy and verify `https://<your-railway-domain>/api/health` returns `{"status":"ok", ...}` and `wss://<your-railway-domain>/ws?matchId=demo` streams live balls.

### Option A2: Split Frontend on Vercel + Backend on Railway

Same-origin hosting on Railway needs no extra variables. When hosting the static React frontend separately on Vercel:

- **Railway Variables (backend)**:
  - `CORS_ORIGINS=https://krikbuzz-live-kappa-ten.vercel.app` *(comma-separated for multiple domains; also validates WebSocket `Origin` headers)*
- **Vercel Environment Variables (frontend build, non-secret)**:
  - `VITE_API_BASE_URL=https://krikbuzz-live-production-fac4c0cc.up.railway.app`
  - `VITE_WS_URL=wss://krikbuzz-live-production-fac4c0cc.up.railway.app/ws` *(optional — derived automatically from `VITE_API_BASE_URL` if omitted)*
  - Redeploy Vercel after changing `VITE_*` variables because Vite embeds them at build time.

### Option B: Render (`render.yaml` included)

1. Push the repository to GitHub.
2. In Render, choose **New → Blueprint** and select the repo (`render.yaml` defines everything automatically), **or** create a **Web Service** manually with:
   - **Runtime**: Node (`NODE_VERSION=22.14.0`)
   - **Plan**: Starter (always-on; avoid free sleeping instances so the `demo` simulator stays live continuously)
   - **Build command**: `npm install && npm run build`
   - **Start command**: `npm start`
   - **Health Check Path**: `/api/health`
   - **Instances**: `1`
3. Attach a **Persistent Disk** (1 GB) mounted at `/data`.
4. Set environment variables:
   - `NODE_ENV=production`
   - `DB_PATH=/data/krikbuzz.db`
   - `JWT_SECRET=<auto-generated or strong random string>`
   - `ADMIN_PASSCODE=<strong secret>`
   - `AI_PROVIDER=auto`
   - `AI_FALLBACK_ORDER=groq,gemini,openrouter`
   - Set `GEMINI_API_KEY`, `GROQ_API_KEY`, and/or `OPENROUTER_API_KEY`.
   - Leave `REDIS_URL` empty.
5. Deploy and verify:
   - `GET https://<your-render-domain>/api/health`
   - `GET https://<your-render-domain>/api/matches/demo/balls?since=0`
   - `WSS wss://<your-render-domain>/ws?matchId=demo&since=0`

### Note on Graceful Shutdown

`server.ts` handles `SIGTERM` and `SIGINT` by stopping simulator intervals, closing WebSocket clients cleanly, flushing the SQLite WAL (`PRAGMA wal_checkpoint(TRUNCATE)`), and closing the database file before exit so redeploys do not corrupt `/data/krikbuzz.db`.

### Keeping the Live Submission Operational & Security Checklist

- Keep the Railway/Render single-instance service **always-on** (not sleeping/paused) with the `/data` volume attached through at least **January 31, 2027**.
- **Never commit** `.env`, API keys, `JWT_SECRET`, `ADMIN_PASSCODE`, or SQLite files (`*.db`, `*.db-shm`, `*.db-wal`, `data/`). All are excluded in `.gitignore`.
- **Not yet verified in live production**: interactive browser UI rendering (mobile/desktop layout, dark mode, PWA offline reload, wicket push notifications, Web Speech voice input), multi-instance Redis mode (`REDIS_URL`), and live OpenRouter upstream calls. See [TEST_REPORT.md](./TEST_REPORT.md) for exact executed results.

