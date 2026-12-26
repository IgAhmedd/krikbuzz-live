# Krikbuzz Live — 20-Minute Walkthrough Guide

Use this guide during the **India AI Open Round 2** code walkthrough to explain the architecture, trade-offs, and exact implementation clearly.

---

## 1. Architecture Overview (2 min)

- **Single Node.js + Express + `ws` server** (`server.ts`) serves the REST API, the WebSocket hub (`/ws`), the built React PWA (`dist/`), and runs the always-live `demo` ball simulator (`server/engine.ts`).
- **Persistence** (`server/db.ts`): SQLite via Node 22's built-in `node:sqlite` (`WAL` mode + `busy_timeout = 5000`), defaulting to `./krikbuzz.db` or `DB_PATH` (`/data/krikbuzz.db` on Railway/Render persistent volume).
- **Pub/Sub abstraction** (`server/pubsub.ts`): In-memory `EventEmitter` by default when `REDIS_URL` is unset. Switches to zero-dependency Redis RESP pub/sub when a valid `redis://` or `rediss://` URL is configured.
- **Graceful shutdown** (`server.ts`): On `SIGTERM`/`SIGINT`, stops simulator timers, closes WebSockets cleanly, runs `PRAGMA wal_checkpoint(TRUNCATE)`, and closes SQLite.

---

## 2. How M1 Auth & Roles Work (`server/auth.ts`, `server.ts`) (3 min)

- Passwords hashed with Node `crypto.scrypt` using random per-user salt (`salt:hash`), verified with `crypto.timingSafeEqual`.
- Tokens signed with `HS256` HMAC-SHA256; `verifyToken` explicitly enforces `header.alg === 'HS256'` (blocks `alg: none` and tampering).
- Public `POST /api/auth/signup` **always** assigns `role: 'fan'`, ignoring any client-supplied role.
- `POST /api/matches/:id/simulate` uses `requireAdmin` middleware (`401` unauthenticated, `403` fan).
- `POST /api/auth/claim-admin` validates `ADMIN_PASSCODE` server-side with `timingSafeEqual` (when configured) and **always** requires password verification before modifying an existing account.

---

## 3. How Reconnect Replay Guarantees Zero Missed Balls (`server.ts`, `src/hooks/useMatchSocket.ts`) (4 min)

Every ball in `balls` has a strictly increasing integer `seq` enforced by `UNIQUE(match_id, seq)`. Even when `demo` starts a new match cycle (`startNewCycle`), `seq` **never resets**.

When a client connects to `/ws?matchId=demo&since=42`:
1. The server subscribes immediately to `match:demo` on `pubsub` and sets `replaying = true`, buffering any live frames that arrive during replay.
2. It queries `SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`.
3. It sends every missed ball in ascending order with `replayed: true`, tracking `maxReplayedSeq`.
4. It drains `bufferedLive`, dropping any ball with `seq <= maxReplayedSeq` or already seen in `drainedSeqs`, then sets `replaying = false` for direct live fan-out.

**Proven result**: 50 concurrent WebSockets over 5 minutes (`302s`, `5,150` expected deliveries) had **`0` missing, `0` duplicates, `0` out-of-order, `avg 7.77ms`, `p95 17ms`, `max 27ms`**, and 5 clients disconnected for `20s` replayed `35` missed balls with `0` duplicates.

---

## 4. Cricket Scoring & Prediction Engine (`server/engine.ts`) (4 min)

- Scorecards are computed **deterministically** from the cycle's ordered ball rows — no drift between scoreboard, batters, bowlers, and DB.
- Wides and no-balls set `is_legal = 0` so they **never** increment overs/legal balls, while still counting in `total_runs`, `extras`, and the over's prediction bucket total.
- Byes and leg-byes add to team runs and extras without charging the bowler.
- Predictions (`0-5`, `6-10`, `11+`):
  - Locked with `409` as soon as the first ball (even a wide/no-ball) is bowled in that over.
  - Uniqueness enforced atomically in SQLite by `UNIQUE(match_id, cycle, user_id, innings, over_num)` — concurrent duplicate race returns strictly `1× 201` + `4× 409`.
  - Scored on **either** normal over completion (6th legal ball) **or** early innings completion (all-out or target chased mid-over), so no prediction is stranded `pending`.
  - Points: **10** exact bucket, **3** adjacent bucket, **0** non-adjacent.

---

## 5. Multi-Provider AI, Grounding & Honest Fallbacks (`server/ai.ts`) (4 min)

- Supports **Gemini** (`@google/genai` `ai.interactions.create`), **Groq**, and **OpenRouter** (OpenAI-compatible REST), configurable solely via server-side env vars (`AI_PROVIDER`, `AI_FALLBACK_ORDER`, model overrides).
- **Live feed never blocks on AI**: `simulateDelivery` commits to SQLite and publishes immediately with factual ball text; `enqueueCommentary` batches up to `AI_COMMENTARY_BATCH_SIZE` queued deliveries asynchronously.
- **Quota resilience**: Per-provider spacing (`AI_COMMENTARY_MIN_INTERVAL_MS`), request timeouts, exponential `429` circuit breakers (honoring `Retry-After`), and consecutive-error breakers (`3` errors → `30s` cooldown).
- **Anti-hallucination guardrail (`Ask the Match`)**: Builds an exact JSON snapshot of the match, instructs the model to refuse unprovided facts (`refusal: true`), and runs a **numeric verifier** checking every number in the answer exists in `matchData`. If an invented number slips through, it falls back safely to a deterministic fact-only response.
- **Honest labeling**: Only genuine LLM responses carry `gemini` / `groq` / `openrouter`. Fallbacks are always labeled `factual` or `filter`.

---

## 6. Scaling to 100,000 Fans — What Breaks First? (3 min)

1. **Single-node WebSocket fan-out & memory**: One Node process hits GC / socket / `JSON.stringify` CPU limits around ~10k–25k concurrent WS connections. Fix: pre-serialize each broadcast frame once per match, scale horizontally behind an L7 load balancer, and enable the existing Redis Pub/Sub adapter (`REDIS_URL`).
2. **SQLite write lock & reconnect replay storm**: Simultaneous reconnects reading SQLite contend on disk I/O. Fix: move primary store to Postgres (with read replicas) and keep the last ~200 balls per match in a Redis sorted set (`ZRANGEBYSCORE`) so catch-up replays hit memory.
3. **LLM rate limits & cost**: Never call an LLM per connected fan. Commentary runs once per ball (shared), Q&A responses should be cached per `(matchId, lastSeq, normalizedQuestion)` for a few seconds, and chat moderation should be rate-limited per user.
