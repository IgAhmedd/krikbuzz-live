# Krikbuzz Live — Test & Readiness Report

**Audit Date:** 2026-12-26  
**Runtime:** Node.js `v22.24.0`, SQLite WAL (`./krikbuzz.db`), `pubsub: "memory"` (single-instance, `REDIS_URL` unset)  
**Policy:** Only executed, verified results are marked `PASS`. Deterministic fallbacks are never reported as genuine AI-generated output. Items that could not be executed in this container are explicitly marked `NOT TESTED` or `BLOCKED BY UPSTREAM`.

---

## 1. Summary Table

| Area | Status | Evidence |
| --- | --- | --- |
| TypeScript check (`npm run lint`) | **PASS** | `tsc --noEmit` exited `0` |
| Production build (`npm run build` / `compile_applet`) | **PASS** | `dist/server.mjs` (97 KB), `dist/index.html`, `dist/manifest.webmanifest`, `dist/sw.js` built cleanly |
| Static security scan (`src/`, `shared/`) | **PASS** | `CLEAN` — zero `dangerouslySetInnerHTML`, `innerHTML`, `eval`, `window.alert`/`open`, or secret env names |
| API Contract (`health`, `matches`, errors, 404) | **PASS** | `GET /api/health` → `{"status":"ok",...}`; malformed JSON → `400` JSON; unknown match → `404` |
| M1 Auth & RBAC | **PASS** | `scrypt` salted hashes, duplicate email `409`, invalid creds `401`, `alg:none`/tampered JWT `401`, fan calling `/simulate` → `403`, unauth → `401` |
| M2 Live feed & persistence | **PASS** | `demo` monotonic `seq` (`1..350`), wides/no-balls excluded from legal balls, `total_runs = runs_off_bat + extras`, restart persistence verified (`seq=52 → 52`) |
| M3 50-Client WS Load (5-minute continuous) | **PASS** | **302s**, **5,150 expected deliveries**, **0 missing**, **0 dupes**, **0 out-of-order**, **0 >1s**, `avg=7.77ms`, `p95=17ms`, `max=27ms` |
| M3 Reconnect Catch-up Replay | **PASS** | 5 clients disconnected `20s` mid-load replayed `35` balls (`0` dupes); standalone `16s` test replayed `5 + 1 live` contiguous `[352..357]` |
| M4 Predictions & Leaderboard | **PASS** | Exact (`10`), adjacent (`3`), non-adjacent (`0`), wide extra total, innings 1→2 transition, shortened final overs (chase + all-out), repeated cycle 2, `5x` concurrent dup race (`1×201 + 4×409`) |
| M5 Fan Chat (Local filter, rate limit, WS) | **PASS** | Empty/oversize/unauth rejected, approved persisted + broadcast, abusive `422` never stored/broadcast, burst → `429` |
| M5 LLM Moderation Protocol | **PASS (MOCK PROTOCOL)** | Verified against local OpenAI-compatible HTTP server (`source=groq` blocked subtle toxicity bypassed by regex, allowed banter, `429` failover to `openrouter`) |
| M6 Live Upstream AI Generation (Gemini) | **BLOCKED BY UPSTREAM** | Live `GEMINI_API_KEY` returned `429 Rate limit exceeded for model gemini-helium (limit: 20 requests per day on Free Tier)` |
| M6 Live Upstream AI Generation (Groq / OpenRouter) | **NOT TESTED** | `GROQ_API_KEY` and `OPENROUTER_API_KEY` are unset in this environment |
| Interactive Browser UI Testing | **NOT TESTED** | No Chromium/Chrome/Playwright binary is installed in this container |

---

## 2. Detailed Executed Test Results

### 2.1 Continuous 5-Minute 50-Client WebSocket Load Test (`tests/load-5min.test.ts`)

Exact recorded output from `/tests/last-load-report.json`:

```json
{
  "executedAt": "2026-12-26T10:27:43.286Z",
  "durationSec": 302,
  "clientCount": 50,
  "pubsubMode": "memory",
  "seqRange": "242..344",
  "expectedBallsPerClient": 103,
  "totalExpectedDeliveries": 5150,
  "totalLatencySamples": 5165,
  "latencyMs": {
    "min": 0,
    "avg": 7.77,
    "p50": 7,
    "p95": 17,
    "max": 27
  },
  "overOneSecondCount": 0,
  "totalMissing": 0,
  "totalDuplicates": 0,
  "totalOutOfOrder": 0,
  "reconnect": {
    "triggered": true,
    "reconnected": true,
    "clientIds": [0, 10, 20, 30, 40],
    "disconnectSec": 20,
    "totalReplayedBalls": 35,
    "reconnectDuplicates": 0
  },
  "commentarySources": {
    "factual": 104
  }
}
```

- **Note on commentary source**: All `104` deliveries during the 5-minute load run used `commentarySource: "factual"` (deterministic fallback). **0** were AI-generated because the configured Gemini key is at its free-tier daily quota limit.

### 2.2 Prediction Scoring Matrix (`tests/predictions.test.ts`, isolated temp SQLite)

- `[PASS]` Pure matrix: `0-5`, `6-10`, `11+` boundaries (`0, 5, 6, 10, 11, 36`); exact=`10`, adjacent=`3`, non-adjacent=`0`.
- `[PASS]` Over 1 with wide extra (`0,1,0,Wd,0,0,1` = `3` runs → `0-5`): exact=`10`, adjacent=`3`, miss=`0`.
- `[PASS]` Over 2 boundary (`6` runs → `6-10`): cumulative scores verified (`13`, `13`, `3`).
- `[PASS]` Innings 1 → Innings 2 transition: final over (`1.6`) scored and target=`26` exact.
- `[PASS]` Shortened final over by target chase (`2.1` ended at `0.5` with `28` runs → `11+`): pending predictions resolved immediately (`10`/`3`/`0`).
- `[PASS]` Repeated match cycle (`cycle=2`) + shortened all-out over (`1.3` ended at `2.4` with `10` wickets): cycle 1 scores preserved, cycle 2 predictions accepted without UNIQUE conflict, cumulative leaderboard = `73` pts, `seq` strictly monotonic across cycles.

### 2.3 Moderation & Multi-Provider Failover (`tests/moderation.test.ts`)

- `[PASS]` **Local keyword fallback** (`AI_PROVIDER=disabled`): blocks profanity/spam (`source=filter`), allows clean banter, does **not** catch subtle exclusionary text.
- `[PASS]` **LLM moderation protocol** (local mock OpenAI-compatible server): subtle exclusionary text bypassed regex filter and was **blocked** by `source=groq`; friendly banter allowed by `source=groq`.
- `[PASS]` **Circuit breaker + failover + bounded batching**: mocked `429` (`Retry-After: 120`) tripped `groq` circuit (`circuitOpen=true`, `lastErrorKind="quota"`), skipped `groq` on subsequent calls, and failed over cleanly to `openrouter` for a 2-ball batched commentary call (`source="openrouter"`). No API keys appeared in `getAiPublicStatus()`.
- `[BLOCKED BY UPSTREAM]` **Live Gemini probe**: Direct call to `gemini-helium` returned:  
  `429 Rate limit exceeded for model gemini-helium (limit: 20 requests per day on Free Tier)`.  
  Because `@google/genai`'s internal SDK retry delay exceeded our short request timeouts (`2.5s`–`4.5s`), server health correctly tripped the circuit breaker after 3 failures (`lastErrorKind: "timeout"`, `circuitOpen: true`), keeping the live feed and chat responsive without stalling.

### 2.4 Full End-to-End Audit (`tests/audit.test.ts`)

- `[PASS] 1. Contract`: `/api/health -> ok (pubsub=memory)`, malformed JSON → `400` JSON, unknown match → `404`.
- `[PASS] 2. M1 Auth/RBAC`: signup/login/dup/bad-creds/JWT-tamper/`alg:none`/`scrypt`/RBAC `401`+`403`.
- `[PASS] 3. M2 Data Model`: `demo` persistent in `./krikbuzz.db`, `seq` monotonic (`1..350`), extras/legal math verified.
- `[PASS] 4a. M3 50-Client WS Load`: `50/50` received `seq=351` | `min=0ms avg=87ms p95=192ms max=203ms` | room isolation OK.
- `[PASS] 4b. M3 16s Reconnect Replay`: `replayed=5 + live=1` contiguous `[352..357]`, `0` dupes/gaps.
- `[PASS] 5. M4 Predictions`: locked over → `409`, invalid bucket → `400`, `5x` concurrent dup race → `1×201 + 4×409`, multi-user OK.
- `[PASS] 6. M5 Fan Chat`: empty/oversize/unauth rejected, safe chat persisted+broadcast, abusive `422` never stored/broadcast, burst → `429`.
- `[PASS] 7. M6 AI Features`: all `357` balls have 1-line commentary (`0` Gemini-enriched due to free-tier quota), top-scorer answered (`factual`), weather + Virat Kohli Test career average refused (`refusal: true`).

---

## 3. HTTP & Asset Checks (Not Full Browser Rendering)

- `GET /` → `HTTP 200 text/html`
- `GET /manifest.webmanifest` → `HTTP 200 application/manifest+json`
- `dist/sw.js` (`2.5 KB`), `dist/workbox-f641ca17.js` (`23 KB`), `dist/pwa-192x192.png`, `dist/pwa-512x512.png`, `dist/pwa-maskable-512x512.png`, `dist/apple-touch-icon.png` present.

## 4. Items Explicitly Marked `NOT TESTED`

Because no headless browser binary (Chromium/Chrome/Playwright) is installed in this container, the following require a manual browser pass on the deployed HTTPS URL:

- Mobile responsiveness across viewports (375px / 390px / 768px / 1440px)
- Interactive navigation tabs & AuthModal UX
- Placing predictions & live leaderboard updates in the DOM
- Fan chat sending/rejection UI & Ask the Match UI
- Dark mode toggle & visual contrast check
- PWA install prompt & offline cached scorecard reload (`DevTools → Offline`)
- Browser opt-in wicket Notification permission & delivery
- Web Speech API microphone voice input (`SpeechRecognition`)
- Live upstream **Groq** and **OpenRouter** API calls (keys not configured in this environment)

---

## 5. Honest Estimated Evaluation Score (Strictly From Executed Tests)

> Estimate reflects **what is verified right now** without assuming live AI keys or untested browser visuals.

| Category | Status | Notes |
| --- | --- | --- |
| M1 Auth & Roles | Verified strong | All RBAC, hashing, JWT tamper/`alg:none`, and secret hygiene tests pass |
| M2 Live Feed & Data Model | Verified strong | Monotonic `seq`, extras/legal math, innings transitions, restart persistence all pass |
| M3 Realtime WebSockets | Verified strong | Full 5-minute 50-client test passed with `0` missing/`0` dupes/`0` >1s (`avg 7.77ms`, `p95 17ms`) and verified reconnect replay |
| M4 Predictions & Leaderboard | Verified strong | Exact/adjacent/miss, shortened overs, cycles, locking, and concurrent duplicate race all pass |
| M5 Fan Chat & Moderation | Partially verified live | Rate limiting (`429`), persistence, WS broadcast, and regex blocking (`422`) verified live; genuine LLM moderation verified via mock protocol only (live upstream blocked by quota) |
| M6 AI Commentary & Grounded Ask | Blocked on live quota | Architecture, batching, numeric verifier, refusals, circuit breaker, and multi-provider failover all verified; **live genuine LLM output requires an active billing-enabled Gemini key, Groq key, or OpenRouter key** |
| Browser UI / PWA / Notifications / Voice | Code & assets verified, **UI NOT TESTED** | Built cleanly; run 5-minute manual phone/Chrome pass after deploying |

**Bottom line**: Core backend engineering (**M1–M4**, WS scale, persistence, security) is production-ready and verified. Adding **one live LLM key with active quota** (e.g., `GROQ_API_KEY` or a billing-enabled `GEMINI_API_KEY`) and doing a quick **manual mobile browser check** on the live HTTPS deployment closes the only remaining gaps before Round 2 evaluation.

---

## 6. Live Groq Integration Verification Audit (2026-12-26)

> **Security Note**: Verification executed strictly in memory via a transient environment variable. No Groq API key was written to disk, logs, source files, or this report.

### 6.1 Model Availability & Exact Live Rate-Limit Headers

- `GET https://api.groq.com/openai/v1/models` → **`HTTP 200`** (`11` models available on account):
  `allam-2-7b`, `canopylabs/orpheus-arabic-saudi`, `canopylabs/orpheus-v1-english`, `meta-llama/llama-prompt-guard-2-22m`, `meta-llama/llama-prompt-guard-2-86m`, `openai/gpt-oss-120b`, `openai/gpt-oss-20b`, `openai/gpt-oss-safeguard-20b`, `qwen/qwen3.8-27b`, `whisper-large-v3`, `whisper-large-v3-turbo`
- Confirmed `llama-3.1-8b-instant` is **not** available on this account; default `GROQ_MODEL` updated to **`openai/gpt-oss-20b`**.
- Exact live response headers from `POST /openai/v1/chat/completions` (`openai/gpt-oss-20b`):
  - `HTTP 200`
  - `x-ratelimit-limit-requests: 100` (per day)
  - `x-ratelimit-limit-tokens: 8000` (per minute)
  - `x-ratelimit-reset-requests: 14m24s`
  - `x-ratelimit-reset-tokens: 667ms`

### 6.2 Upstream Groq Live Test Checklist

| Check | Status | Actual Executed Result |
| --- | --- | --- |
| Configured Groq model supported & available | **PASS** | `openai/gpt-oss-20b` confirmed in live `/openai/v1/models` (`HTTP 200`) |
| Upstream Groq API connectivity | **PASS** | `totalSuccess: 10`, `totalFailure: 0`, `circuitOpen: false` |
| 30 consecutive genuine LLM ball commentaries | **PASS** | **`30/30` (`seq #346..#375`)** generated in 5 batches × 6 (`groq=30`, `fallback=0`) |
| Correct AI provider label (`commentarySource`) | **PASS** | Every generated ball returned `source: "groq"` |
| Commentary factual grounding check | **PASS** | Checked all 30 lines against DB rows: exact batter/bowler/over/run/wide/LBW-wicket facts only; no invented speeds/angles/career stats |
| Live LLM moderation (clean message) | **PASS** | `allowed: true`, `source: "groq"` (friendly banter allowed) |
| Live LLM moderation (subtle abusive message) | **PASS** | Bypassed local regex (`checkLocalAbuseFilter === true`), **blocked by Groq**: `allowed: false`, `source: "groq"` (*"hateful and harassing language targeting a specific community"*) |
| Live Ask the Match (DB statistics) | **PASS** | `"Who is the top scorer in this match so far?"` → `answer: "R. Sharma"`, `refusal: false`, `source: "groq"`, grounded facts matching `4 runs`, `1 ball`, `India 4/0` |
| Live Ask the Match (unanswerable refusal) | **PASS** | `"What will the weather forecast in Melbourne be tomorrow?"` → `refusal: true`, `groundedFacts: []`, `source: "groq"` |
| Live AI innings summary (3 factual highlights) | **PASS** | `source: "groq"`, headline + 3 exact highlights matching `R. Sharma 4 (1)`, `M. Starc 0.1-0-4-0 (econ 24)`, `India 4/0 (0.1 ov, RR 24)` |
| Commentary never blocks live WebSocket feed | **PASS** | Published before async AI queue; 5-min 50-client test `avg=7.77ms`, `max=27ms`, `0 >1s` |
| Queued commentary drop / backpressure audit | **PARTIAL (BY DESIGN)** | `commentaryQueue` caps at `18` items (drops oldest past 18 via `shift()`) and clears when all providers are in cooldown; deliveries retain `factual` text and are never mislabeled as AI |
| No API keys in logs, responses, or frontend | **PASS** | Workspace scan clean; `/api/health` exposes booleans/model names/circuit state only |

### 6.3 Estimated Daily AI Request Usage vs. Measured Groq Quota

Actual simulator settings in `server/engine.ts` / `server/db.ts`:
- Active auto-simulated matches: **`1`** (`demo` has `auto_simulate = 1`; `mi-csk` has `auto_simulate = 0`)
- Simulator interval: **`2.8s`** (`intervalMs = 2800`) → **`~30,857` deliveries/day** (`86,400 / 2.8`)
- Average deliveries per 6-over innings: ~`36–40` balls → **`~770–857` innings summaries/day**
- Additional user-triggered calls: fan chat moderation + Ask the Match (variable by traffic)

| Mode | Est. Commentary Req/Day | Est. Innings Summaries/Day | Total Base Req/Day | vs. Measured Groq Limit (`100 RPD`) |
| --- | --- | --- | --- | --- |
| Steady-state (1 ball/call) | ~`30,857` | ~`857` | **~`31,714` RPD** | **~317× over free limit** |
| Max batching (`batchSize = 4`) | ~`7,714` | ~`857` | **~`8,571` RPD** | **~86× over free limit** |
| Max batching (`batchSize = 6`) | ~`5,143` | ~`857` | **~`6,000` RPD** | **~60× over free limit** |

*Operational takeaway*: Groq's live `openai/gpt-oss-20b` endpoint passes **100%** functionally, and once Railway hits the `100 RPD` free limit, the circuit breaker automatically protects the app and serves deterministic `factual` / `filter` fallbacks without slowing the live feed. For sustained 24/7 AI commentary during evaluation, either configure a paid tier / backup `OPENROUTER_API_KEY` or pace commentary calls on key events only.

### 6.4 Final Environment & Browser Note

- Live Groq verification ran in memory because AI Studio's dev container only injects `GEMINI_API_KEY` automatically; set `GROQ_API_KEY` (use a **freshly rotated** key!) and `AI_PROVIDER=groq` directly in **Railway Variables**.
- Interactive browser UI checks (mobile viewport, dark mode, PWA offline reload, push notifications, voice mic) remain `NOT TESTED` here (no Chromium/Playwright binary in container) and should be checked manually on the deployed HTTPS URL.


