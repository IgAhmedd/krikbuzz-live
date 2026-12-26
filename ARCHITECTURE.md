# Krikbuzz Live — Architecture

This document describes the **actual implemented architecture** of Krikbuzz Live based strictly on the repository source code (`server.ts`, `server/`, `shared/`, `src/`, `vite.config.ts`, `railway.json`, `render.yaml`).

---

## 1. System Architecture & Technology Stack

Krikbuzz Live is a single-service full-stack TypeScript application where an Express + `ws` server hosts the REST API, the WebSocket hub (`/ws`), the built React PWA static bundle (`dist/`), and the continuous background ball simulator for the `demo` match.

| Layer | Technology | Version / Notes |
| --- | --- | --- |
| Runtime | Node.js | `>= 22.14` (uses built-in `node:sqlite` `DatabaseSync` & `node:crypto`) |
| Language | TypeScript | `^7.0.2` (`tsc --noEmit` lint check) |
| Backend HTTP | Express | `^4.21.2` (`server.ts`) |
| WebSockets | `ws` | `^8.23.4` (`noServer: true`, mounted via HTTP `upgrade` on `/ws`) |
| Validation | Zod | `^4.6.7` (request payload validation) |
| Persistence | SQLite (`node:sqlite`) | WAL mode, `foreign_keys = ON`, `busy_timeout = 5000`, default `./krikbuzz.db` |
| Pub/Sub | In-memory / Redis RESP | Zero-dependency `server/pubsub.ts` (`EventEmitter` default; optional `REDIS_URL`) |
| AI Providers | `@google/genai` + `fetch` | Gemini (`gemini-helium` via Interactions API), Groq (`openai/gpt-oss-20b`), OpenRouter (`meta-llama/llama-3.1-8b-instruct:free`) |
| Frontend | React + Vite + Tailwind CSS | React `^19.0.1`, Vite `^8.3.0`, Tailwind `^4.3.3`, `lucide-react` `^0.546.0` |
| PWA / Offline | `vite-plugin-pwa` (Workbox) | `^2.0.0` (`manifest.webmanifest`, `sw.js`, `NetworkFirst` scorecard cache) |
| Production Build | Vite + esbuild | `vite build && esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist/server.mjs` |

---

## 2. Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["Browser / Mobile PWA (src/)"]
    UI["React 19 Match Centre<br/>Scoreboard · Ball Feed · Scorecard<br/>Predictions · Chat · Ask · Admin"]
    SW["Workbox Service Worker<br/>Offline shell & scorecard cache"]
    WSC["useMatchSocket Hook<br/>WS /ws?matchId=...&since=seq"]
  end

  subgraph Server["Single Node.js Process (server.ts)"]
    EXP["Express REST API<br/>/api/health · /api/auth · /api/matches<br/>/predictions · /leaderboard · /chat · /ask · /simulate"]
    WSS["WebSocket Hub (/ws)<br/>Room isolation · replay-before-live<br/>25s ping/pong heartbeat"]
    AUTH["Auth & RBAC (server/auth.ts)<br/>scrypt · HS256 JWT · timingSafeEqual"]
    ENG["Match Engine & Simulator (server/engine.ts)<br/>2.8s demo loop · deterministic scorecard<br/>prediction locking/scoring · bounded AI queue"]
    PS["PubSubHub (server/pubsub.ts)<br/>In-memory default · optional Redis RESP"]
    AI["Multi-Provider AI (server/ai.ts)<br/>Batch commentary · moderation · grounded Ask<br/>circuit breakers · numeric verifier"]
    DB[("SQLite WAL (server/db.ts)<br/>DB_PATH or ./krikbuzz.db")]
  end

  subgraph External["Optional External Services"]
    GROQ["Groq API<br/>openai/gpt-oss-20b"]
    GEM["Gemini API<br/>gemini-helium"]
    OR["OpenRouter API<br/>llama-3.1-8b-instruct:free"]
    REDIS["Redis (Optional)<br/>REDIS_URL for multi-node pub/sub"]
  end

  UI -->|HTTPS / Bearer JWT| EXP
  UI <-->|WSS /ws| WSC
  WSC <--> WSS
  SW -.->|Cache fallback| EXP

  EXP --> AUTH
  EXP --> ENG
  EXP --> AI
  EXP --> DB
  AUTH --> DB
  ENG --> DB
  ENG --> PS
  ENG -.->|Async non-blocking| AI
  PS <--> WSS
  PS -.->|Optional| REDIS
  AI -.->|Failover order| GROQ
  AI -.->|Failover order| GEM
  AI -.->|Failover order| OR
```

---

## 3. Repository & Folder Structure

```text
/
├── server.ts                  # Express app, REST endpoints, WS hub (/ws), graceful shutdown, Vite/dist hosting
├── server/
│   ├── ai.ts                  # Multi-provider AI layer (Gemini, Groq, OpenRouter), circuit breakers, moderation, Ask
│   ├── auth.ts                # scrypt password hashing, HS256 JWT sign/verify, requireAuth/requireAdmin, claim-admin passcode check
│   ├── db.ts                  # SQLite WAL initialization, schema DDL, match seeding, BEGIN IMMEDIATE transactions
│   ├── engine.ts              # Deterministic scorecard engine, simulator loop, prediction scoring, bounded AI queue
│   ├── node-sqlite.d.ts       # Minimal TypeScript declarations for Node 22 built-in node:sqlite
│   └── pubsub.ts              # EventEmitter pub/sub hub with optional zero-dependency Redis RESP adapter
├── shared/
│   └── types.ts               # Shared TypeScript interfaces for API payloads, WebSocket events, AI sources
├── src/
│   ├── main.tsx               # React root entry point
│   ├── index.css              # Tailwind CSS import & custom animations/font tokens
│   ├── App.tsx                # Top-level match centre state, tabs, dark mode, wicket alerts, offline banner
│   ├── lib/
│   │   └── api.ts             # Typed fetch client for REST endpoints (Bearer token header)
│   ├── hooks/
│   │   ├── useMatchSocket.ts  # Reconnecting WebSocket client tracking last seen seq
│   │   └── usePWAInstall.ts   # beforeinstallprompt handler for installable PWA
│   ├── components/
│   │   ├── ScoreboardHero.tsx # Live score banner, CRR/RRR, target, match switcher, connection state
│   │   ├── BallFeedPanel.tsx  # Ball-by-ball commentary feed, innings summaries, AI source indicator
│   │   ├── ScorecardPanel.tsx # Batting, bowling, extras, fall of wickets, over-by-over summary
│   │   ├── PredictionsPanel.tsx # Over bucket selector (0-5, 6-10, 11+), user history, live leaderboard
│   │   ├── ChatPanel.tsx      # Real-time moderated fan chat with rate-limit/rejection feedback
│   │   ├── AskPanel.tsx       # Grounded "Ask the match" Q&A with Web Speech voice input
│   │   ├── AdminControls.tsx  # Admin-only simulation controls (advance ball, force outcome, auto toggle, reset)
│   │   └── AuthModal.tsx      # Sign in, sign up, and admin claim modal
│   └── assets/images/         # Match banner artwork (copied into dist/src/assets during build)
├── public/                    # PWA icons (192x192, 512x512, maskable, apple-touch-icon, icon.svg)
├── tests/
│   ├── contract.test.ts       # Unit + API contract + WS replay + 50-client smoke test (npm test)
│   ├── audit.test.ts          # Comprehensive M1–M6 functional & security audit
│   ├── predictions.test.ts    # Isolated temp SQLite prediction scoring matrix
│   ├── moderation.test.ts     # Local regex vs mock LLM moderation, 429 failover, batching, live probe
│   └── load-5min.test.ts      # 5-minute continuous 50-client WS load + mid-run reconnect test
├── railway.json               # Railway single-replica deployment & healthcheck config
├── render.yaml                # Render Blueprint single-instance + /data persistent disk config
├── vite.config.ts             # React, Tailwind, VitePWA/Workbox, asset copy plugin
├── .env.example               # Documented environment variable template (no real secrets)
├── README.md                  # Quick start, env vars, testing, deployment guide
├── TEST_REPORT.md             # Executed test results, 5-min load metrics, live Groq probe, NOT TESTED items
├── WALKTHROUGH_GUIDE.md       # Technical walkthrough notes for Round 2 evaluation
└── ARCHITECTURE.md            # This document
```

---

## 4. Database Schema & Relationships (`server/db.ts`)

SQLite is opened with:
- `PRAGMA journal_mode = WAL;` (concurrent readers alongside writes)
- `PRAGMA foreign_keys = ON;` (enforced referential integrity with `ON DELETE CASCADE`)
- `PRAGMA busy_timeout = 5000;` (reduces transient lock errors)
- Path: `process.env.DB_PATH` (resolved) or `./krikbuzz.db`. Parent directory is created automatically if missing.

```mermaid
erDiagram
  users ||--o{ predictions : places
  users ||--o{ chat_messages : posts
  matches ||--o{ balls : contains
  matches ||--o{ predictions : tracks
  matches ||--o{ chat_messages : hosts
  matches ||--o{ innings_summaries : summarizes

  users {
    TEXT id PK
    TEXT email "UNIQUE COLLATE NOCASE"
    TEXT password_hash "salt:scrypt_64byte_hex"
    TEXT name
    TEXT role "CHECK IN ('fan','admin')"
    TEXT created_at
  }

  matches {
    TEXT id PK "'demo' | 'mi-csk'"
    TEXT title
    TEXT short_title
    TEXT series
    TEXT venue
    TEXT team_a
    TEXT team_a_short
    TEXT team_b
    TEXT team_b_short
    INTEGER overs_per_innings "6 for demo/mi-csk"
    TEXT toss
    TEXT banner_url
    INTEGER auto_simulate "1 for demo, 0 for mi-csk"
    TEXT status "CHECK IN ('live','innings_break','completed')"
    INTEGER current_innings "1 or 2"
    INTEGER cycle "increments on reset"
    INTEGER last_seq "monotonic; never resets"
    INTEGER target "nullable"
    TEXT result_text "nullable"
    TEXT created_at
    TEXT updated_at
  }

  balls {
    INTEGER id PK "AUTOINCREMENT"
    TEXT match_id FK
    INTEGER cycle
    INTEGER seq "UNIQUE(match_id, seq)"
    INTEGER innings "1 or 2"
    INTEGER over_num "1-based"
    INTEGER ball_in_over "1..6 legal; 0..5 before inc on wide/nb"
    TEXT over_label "e.g. 3.4"
    TEXT batting_team
    TEXT bowling_team
    TEXT batter
    TEXT non_striker
    TEXT bowler
    INTEGER runs_off_bat
    INTEGER extras
    TEXT extra_type "'none'|'wide'|'noball'|'bye'|'legbye'"
    INTEGER total_runs "runs_off_bat + extras"
    INTEGER is_legal "0 for wide/noball, else 1"
    INTEGER is_wicket "0 or 1"
    TEXT wicket_kind "nullable"
    TEXT dismissed_batter "nullable"
    TEXT fielder "nullable"
    TEXT short_label
    TEXT commentary
    TEXT commentary_source "'pending'|'gemini'|'groq'|'openrouter'|'factual'"
    TEXT created_at
  }

  predictions {
    TEXT id PK
    TEXT match_id FK
    INTEGER cycle
    TEXT user_id FK
    INTEGER innings "1 or 2"
    INTEGER over_num
    TEXT bucket "CHECK IN ('0-5','6-10','11+')"
    INTEGER actual_runs "nullable"
    TEXT actual_bucket "nullable"
    INTEGER points "nullable (10, 3, or 0)"
    TEXT status "CHECK IN ('pending','scored')"
    TEXT created_at
  }

  chat_messages {
    TEXT id PK
    TEXT match_id FK
    TEXT user_id FK
    TEXT user_name
    TEXT user_role
    TEXT text
    TEXT created_at
  }

  innings_summaries {
    TEXT id PK
    TEXT match_id FK
    INTEGER cycle
    INTEGER innings "1 or 2"
    TEXT batting_team
    TEXT score_text
    TEXT headline
    TEXT highlights_json "JSON string[]"
    TEXT source "'gemini'|'groq'|'openrouter'|'factual'"
    TEXT created_at
  }
```

Key constraints & indexes:
- `UNIQUE(match_id, seq)` on `balls` + `idx_balls_match_seq(match_id, seq)` + `idx_balls_match_cycle(match_id, cycle, seq)`
- `UNIQUE(match_id, cycle, user_id, innings, over_num)` on `predictions` + `idx_predictions_match(match_id, status)` + `idx_predictions_user(match_id, user_id)`
- `idx_chat_match_time(match_id, created_at DESC)` on `chat_messages`
- `UNIQUE(match_id, cycle, innings)` on `innings_summaries`

---

## 5. Authentication & Role-Based Authorization (`server/auth.ts`)

- **Password hashing**: `crypto.scryptSync(password, random16ByteSaltHex, 64)` stored as `salt:hash`. Verified using `crypto.timingSafeEqual`.
- **JWT tokens**: Stateless HMAC-SHA256 tokens (`HS256`, 7-day TTL) signed with `process.env.JWT_SECRET` (or a cryptographically random ephemeral secret per boot if `JWT_SECRET` is omitted — production deployments should always set a persistent `JWT_SECRET`).
- **Verification**: `verifyToken` validates signature with `timingSafeEqual`, strictly enforces `header.alg === 'HS256'` (blocks `alg: none` and algorithm confusion), and checks `exp`.
- **Server-side DB role lookup**: `requireAuth` always re-queries `users` in SQLite by `claims.sub` so role changes or deleted accounts take effect immediately.
- **Role escalation prevention**:
  - `POST /api/auth/signup` **always** inserts `role = 'fan'`, ignoring any client-provided `role`.
  - `POST /api/auth/claim-admin`: if `ADMIN_PASSCODE` is set, validates it with `timingSafeEqual`; if not set, allows claiming admin only when `adminCount() === 0`. If the email already exists, **password verification is always required** before updating role or name.
  - `requireAdmin` chains `requireAuth` and returns `403` unless `req.user.role === 'admin'`.

---

## 6. REST API Contracts (`server.ts`)

All `/api/*` endpoints return JSON. An Express error middleware catches malformed JSON (`400`), oversized bodies (`413`, limit `64kb`), and unexpected errors (`500`) without returning HTML stack traces.

| Endpoint | Auth | Request / Query | Response / Status Codes |
| --- | --- | --- | --- |
| `GET /api/health` | Public | — | `200 { status: "ok", pubsub, connectedFans, uptimeSec, ai }` (non-secret AI flags & circuit state) |
| `GET /api/auth/bootstrap-status` | Public | — | `200 { adminExists, envPasscodeConfigured }` |
| `POST /api/auth/signup` | Public | `{ email, password (6+), name (2+) }` | `201 { token, user }` (role `'fan'`), `400`, `409` duplicate email |
| `POST /api/auth/login` | Public | `{ email, password }` | `200 { token, user }`, `400`, `401` invalid credentials |
| `POST /api/auth/claim-admin` | Passcode / first-admin | `{ email, password (8+), name, passcode? }` | `201 { token, user }`, `400`, `401` existing password mismatch, `403` wrong passcode / admin exists |
| `GET /api/auth/me` | Bearer | — | `200 { user }`, `401` |
| `GET /api/matches` | Public | — | `200 { matches: MatchSummary[] }` (`demo` ordered first) |
| `GET /api/matches/:id` | Public | — | `200 { match, scorecard, lastSeq, inningsSummaries, viewerCount }`, `404` |
| `GET /api/matches/:id/balls` | Public | `?since=<seq>&limit=<1..1000>` | `200 { matchId, since, lastSeq, balls: BallEvent[] }`, `404` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings: 1\|2, over: 1..oversPerInnings, bucket: "0-5"\|"6-10"\|"11+" }` | `201 { prediction }`, `400`, `401`, `404`, `409` locked/duplicate/inactive |
| `GET /api/matches/:id/predictions/me` | Bearer | — | `200 { predictions: PredictionRecord[] }`, `401`, `404` |
| `GET /api/matches/:id/leaderboard` | Public | — | `200 { matchId, leaderboard: LeaderboardEntry[] }`, `404` |
| `GET /api/matches/:id/chat` | Optional Bearer | `?limit=<1..120>` | `200 { messages: ChatMessage[] }`, `404` |
| `POST /api/matches/:id/chat` | Bearer | `{ text (1..320) }` | `201 { message }`, `400`, `401`, `404`, `422` blocked by moderation, `429` rate limit (`Retry-After`) |
| `POST /api/matches/:id/ask` | Public | `{ question (2..280) }` | `200 { answer, refusal, groundedFacts, source, askedAt }`, `400`, `404` |
| `POST /api/matches/:id/simulate` | Admin Bearer | `{ action?: "ball"\|"reset"\|"auto_on"\|"auto_off", outcome?: "0"\|"1"\|"2"\|"3"\|"4"\|"6"\|"W"\|"Wd"\|"Nb" }` | `200 { ok: true, ... }`, `400`, `401`, `403`, `404`, `409` completed cycle |

---

## 7. WebSocket Broadcasting & Reconnect Replay

- **Endpoint**: `WS /ws?matchId=<id>&since=<seq>` (uses `wss:` automatically when frontend is served over `https:`). Unknown `matchId` returns HTTP `404` and closes the socket during upgrade.
- **Room isolation**: `matchClients: Map<string, Set<WebSocket>>` and `pubsub` channel `match:<matchId>` keep events strictly scoped per match.
- **Heartbeat**: Server sends `ping` every `25s` and terminates unresponsive sockets.
- **Race-free replay-before-live sequence**:

```mermaid
sequenceDiagram
  participant C as Client (last seen seq = 42)
  participant W as WS Hub (/ws)
  participant P as PubSubHub (match:demo)
  participant D as SQLite (balls)

  C->>W: Connect /ws?matchId=demo&since=42
  W->>P: subscribe("match:demo") with replaying=true
  Note over W: Live frames arriving now are appended to bufferedLive[]
  W->>D: SELECT * FROM balls WHERE match_id='demo' AND seq > 42 ORDER BY seq ASC
  D-->>W: Missed balls [43, 44, 45]
  W-->>C: { type: "connected", lastSeq: 45, replayingCount: 3, scorecard }
  W-->>C: { type: "ball", seq: 43, replayed: true, ... }
  W-->>C: { type: "ball", seq: 44, replayed: true, ... }
  W-->>C: { type: "ball", seq: 45, replayed: true, ... }
  Note over W: Drain bufferedLive[], drop seq <= maxReplayedSeq or in drainedSeqs
  W-->>C: { type: "ball", seq: 46, ... } (if published mid-replay)
  Note over W: replaying=false -> direct live streaming
```

Message types broadcast over `/ws`: `connected`, `ball`, `commentary`, `chat`, `leaderboard`, `innings_summary`, `match_reset`, `presence`, `pong`.

Client (`src/hooks/useMatchSocket.ts`) tracks the highest seen `seq` in `initialSinceRef`, reconnects with capped exponential backoff (`500ms * 1.4^attempt`, max `6s`), and triggers immediate reconnection on browser `online` events.

---

## 8. Continuous Cricket Ball Simulation (`server/engine.ts`)

- Two seeded matches: `demo` (India vs Australia, 6 overs/innings, `auto_simulate = 1`) and `mi-csk` (Mumbai vs Chennai, 6 overs/innings, `auto_simulate = 0`).
- `seedInitialDemoBalls()` inserts opening deliveries when `last_seq === 0` so the UI opens with live match context immediately.
- `startAllAutoSimulators()` runs `startSimulatorForMatch('demo', 2800)` (one ball every `2.8s`).
- **Cross-instance duplicate guard**: skips tick if `Date.now() - Date.parse(match.updated_at) < intervalMs - 500`.
- **Automatic looping**: when `status === 'completed'`, waits 3 cooldown ticks (~`8.4s`) then calls `startNewCycle()`, incrementing `cycle`, resetting `current_innings = 1`, `target = NULL`, `status = 'live'`, and **never resetting `last_seq`**.
- **Atomic writes**: every delivery executes inside `withTransaction()` (`BEGIN IMMEDIATE` … `COMMIT` / `ROLLBACK`).
- **Deterministic scorecard**: `computeInnings()` derives runs, wickets, legal balls, overs (`floor(n/6).n%6`), run rate, extras, maidens, batter SR, bowler economy, fall of wickets, and over summaries directly from the cycle's ordered ball rows. Wides and no-balls set `is_legal = 0` so they never increment overs while still counting toward `total_runs`, `extras`, and over totals. Byes/leg-byes are excluded from bowler conceded runs.
- **Immediate fan-out**: `pubsub.publish('match:<id>', ballFrame)` runs **immediately after commit**, never waiting on AI calls.

---

## 9. Prediction Locking & Scoring (`server.ts`, `server/engine.ts`)

- Buckets for total runs in an over (including extras):
  - `0-5`: `0 ≤ runs ≤ 5`
  - `6-10`: `6 ≤ runs ≤ 10`
  - `11+`: `runs ≥ 11`
- Scoring (`scorePrediction`):
  - Exact bucket match (`diff === 0`): **`10` points**
  - Adjacent bucket (`diff === 1`): **`3` points**
  - Non-adjacent (`diff === 2`): **`0` points**
- **Locking**: Server rejects predictions with HTTP `409` if the match isn't `live`, if `innings < currentInnings`, if `over < currentOver`, or if `over === currentOver` and **any** delivery (including a wide or no-ball) has been recorded in that over.
- **Duplicate prevention**: SQLite `UNIQUE(match_id, cycle, user_id, innings, over_num)` ensures concurrent duplicate submissions resolve cleanly to strictly one `201` and the rest `409`.
- **Scoring trigger**: `scoreCompletedOver()` runs on the 6th legal ball of an over **and** whenever `completedInnings !== null` (shortened final over from all-out or early target chase), so pending predictions are never left stranded.
- **Leaderboard**: Aggregates scored predictions across all cycles of a match, sorted by `points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC`, broadcast live via WebSocket.

---

## 10. Fan Chat Rate Limiting & AI Moderation

- **Rate limiter (`server.ts`)**: Per-user in-memory sliding window (`CHAT_LIMIT = 5` messages per `CHAT_WINDOW_MS = 10_000ms`), returning HTTP `429` with `Retry-After`. Opportunistically prunes stale keys when the map exceeds `2000` entries.
- **Moderation pipeline (`server/ai.ts`)**:
  1. **Fast local regex filter (`checkLocalAbuseFilter`)**: Blocks severe threats, profanity (English/Hinglish), harassment patterns, and 15+ repeated-character spam immediately (`source: 'filter'`).
  2. **LLM adjudication**: Clean-looking messages are sent to the active AI provider (`gemini`, `groq`, or `openrouter`) with JSON schema output `{"allowed": boolean, "reason": string}` to catch subtle hate speech, exclusionary harassment, scams, or disguised insults.
  3. **Enforcement**: Blocked messages return HTTP `422` and are **never** inserted into SQLite or broadcast over WebSocket.
  4. **Availability fallback**: When no AI provider is currently eligible (unconfigured or open circuit breaker), the local pre-filter governs (`source: 'filter'`).

---

## 11. AI Commentary, Provider Failover & Grounded Q&A (`server/ai.ts`)

- **Supported providers** (all server-side only):
  - `gemini`: `@google/genai` `ai.interactions.create` (`store: false`, `thinking_level: 'minimal'`, `User-Agent: 'aistudio-build'`, default model `gemini-helium`).
  - `groq`: OpenAI-compatible `POST https://api.groq.com/openai/v1/chat/completions` (default model `openai/gpt-oss-20b`; `llama-3.1-8b-instant` is Enterprise-only on Groq).
  - `openrouter`: OpenAI-compatible `POST https://openrouter.ai/api/v1/chat/completions` (default model `meta-llama/llama-3.1-8b-instruct:free`).
- **Selection & failover**: Controlled by `AI_PROVIDER` (`auto` | `gemini` | `groq` | `openrouter` | `disabled`) and `AI_FALLBACK_ORDER`.
- **Circuit breakers (per provider)**:
  - `429` / quota: exponential cooldown (`60s`, `120s`, `240s`, … capped at `15m`), honoring `Retry-After` header if present.
  - `401` / `403` auth errors: `5m` cooldown.
  - Non-quota errors (timeout/network/5xx/parse): trips for `30s` after `3` consecutive failures.
- **Quota-aware queue & bounded batching (`server/engine.ts`)**:
  - `MAX_CONCURRENT_COMMENTARY = 1`, `MAX_QUEUED_COMMENTARY = 18`, batch size `AI_COMMENTARY_BATCH_SIZE` (`1..6`, default `4`), spacing `AI_COMMENTARY_MIN_INTERVAL_MS` (default `250ms`).
  - If all providers are in cooldown, queued items are cleared (`factual` text remains on every ball). When queue exceeds `18`, oldest item is dropped (`shift()`) to bound memory.
- **Grounded "Ask the Match"**:
  - Builds an exact deterministic JSON snapshot (`buildGroundedContext`) from SQLite.
  - Instructs the LLM to refuse unprovided facts (`refusal: true`).
  - Runs a **numeric verifier**: extracts every number from the LLM's answer and checks it exists in `matchData` (plus structural digits `0,1,2,3,4,6`). If an ungrounded number appears, it replaces the reply with a safe deterministic fact-only fallback.
- **Honest attribution**: Genuine LLM outputs store `gemini`, `groq`, or `openrouter`. Fallbacks always store `factual` or `filter`.

---

## 12. Security & Environment Variable Management

- **Zero secrets in client bundles**: Only `src/` and `shared/` are bundled by Vite; all AI keys, `JWT_SECRET`, and `ADMIN_PASSCODE` exist solely in server code.
- **Log & response hygiene**: `sanitizeReason()` redacts key-like tokens (`AIza...`, `gsk_...`, `sk-or-v1-...`, `Bearer ...`). `GET /api/health` exposes only provider booleans, model names, circuit state, and success/failure counts.
- **HTTP headers**: `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`.
- **SQL injection & XSS safety**: All SQLite statements use parameterized queries (`?`). React JSX renders all user/AI strings safely with zero `dangerouslySetInnerHTML`, `innerHTML`, or `eval`.
- **Repository safety**: `.gitignore` excludes `.env*` (except `.env.example`), `*.db`, `*.db-shm`, `*.db-wal`, `*.sqlite*`, `data/`, `dist/`, and `dev-dist/`.

---

## 13. Production Deployment Architecture

Krikbuzz Live is configured for **single always-on instance** deployment with a **persistent disk** mounted at `/data`:

- **Build command**: `npm install && npm run build`
- **Start command**: `npm start` (`NODE_ENV=production node dist/server.mjs`)
- **Healthcheck**: `GET /api/health`
- **Database path**: `DB_PATH=/data/krikbuzz.db`
- **WebSockets**: Same origin (`wss://<domain>/ws?matchId=demo&since=<seq>`) by default, no separate port needed.
- **Split frontend/backend option (e.g., Vercel + Railway)**:
  - Frontend build (`src/lib/api.ts`, `src/hooks/useMatchSocket.ts`) reads `VITE_API_BASE_URL` and `VITE_WS_URL` (auto-deriving `wss://` from `https://` if `VITE_WS_URL` is omitted), falling back to same-origin when unset.
  - Backend (`server.ts`) enforces an exact-origin allowlist via `CORS_ORIGINS` (defaulting to `https://krikbuzz-live-kappa-ten.vercel.app` when unset, plus same-origin `Host`/`X-Forwarded-Host` and no-`Origin` CLI/test clients) on both `/api/*` CORS preflights and `/ws` WebSocket upgrades.
- **Graceful shutdown**: On `SIGTERM` / `SIGINT`, stops simulator intervals, closes WebSocket clients (`1001`), runs `PRAGMA wal_checkpoint(TRUNCATE)`, and closes SQLite cleanly.
- **Config files included**: `railway.json` (`numReplicas: 1`, healthcheck `/api/health`) and `render.yaml` (`plan: starter`, `numInstances: 1`, 1 GB disk at `/data`).

---

## 14. Scalability Strategy for 100,000 Concurrent Users

What breaks first on a single Node.js + SQLite process, and the exact upgrade path:

1. **Single-node WebSocket memory & event loop** (~10k–25k sockets/node):
   - *Upgrade*: Pre-serialize each ball JSON frame once per match, deploy stateless WS gateway nodes horizontally behind an L7 load balancer, and connect them via the built-in Redis Pub/Sub adapter (`REDIS_URL` — upgrading `server/pubsub.ts` to `ioredis` for full cluster/reconnect resilience).
2. **SQLite write contention & reconnect replay storms**:
   - *Upgrade*: Move authoritative storage from SQLite to PostgreSQL (with read replicas), keep the ball simulator in a dedicated singleton worker (leader-elected via Redis/advisory lock), and cache the last `200` balls per match in a Redis sorted set (`ZRANGEBYSCORE`) so catch-up replays hit memory instead of disk.
3. **LLM rate limits & latency under spikes**:
   - *Upgrade*: Commentary is already generated once per ball and shared across all fans. Add a short-TTL cache (`(matchId, lastSeq, normalizedQuestion)`) for "Ask the Match", per-user Ask rate limits, and paid/higher-RPM provider tiers or key-event commentary sampling (wickets, boundaries, end-of-over).
4. **In-memory rate limiting**:
   - *Upgrade*: Move chat sliding-window timestamps (`chatTimestamps`) to Redis (`ZSET` / Lua script) so rate limits remain consistent across multiple API instances.

---

## 15. Current Limitations & Future Improvements

### Honest Limitations & Items Not Yet Verified in Production
- **Free-tier AI quota**: Measured Groq free-tier limit is `100 RPD` (`8,000 TPM`) on `openai/gpt-oss-20b`; continuous `2.8s` simulation generates `~30,857` balls/day (~`6,000–31,714` req/day depending on batching). After quota exhaustion, the circuit breaker serves `factual` / `filter` fallbacks automatically.
- **Commentary queue drops on overload/cooldown**: Beyond `18` queued items or during provider cooldown, pending items are dropped/cleared (keeping `factual` text) rather than durably retried.
- **In-memory chat rate limiter**: Resets on server restart and is single-instance only.
- **Not yet verified in live production / browser**:
  - Interactive browser rendering across mobile/desktop viewports (no headless browser binary in audit container)
  - PWA install prompt and offline cached scorecard reload in a real browser
  - Opt-in browser wicket notifications and Web Speech API voice input
  - Multi-instance Redis Pub/Sub failover (`REDIS_URL` tested only in single-instance `memory` mode)
  - Live upstream OpenRouter API calls (`OPENROUTER_API_KEY` not configured during audit)
  - Deployed HTTPS/WSS Railway URL (pending push & deploy)

### Future Improvements
- Optional **key-event AI sampling mode** (AI commentary on wickets, fours, sixes, and end-of-over) to stay comfortably within free-tier quotas 24/7.
- Short-TTL cache and per-IP/user rate limiting on `POST /api/matches/:id/ask`.
- PostgreSQL + Redis Sorted Set replay buffer for horizontal scaling.
- Automated Playwright end-to-end UI suite in CI.
- Clean admin moderation audit log and user-facing mute/ban tools.
