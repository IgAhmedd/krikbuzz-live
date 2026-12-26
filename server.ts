import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type { ChatMessage, PredictionBucket, PublicUser } from './shared/types.js';
import { askTheMatch, getAiPublicStatus, moderateChatMessage } from './server/ai.js';
import {
  adminCount,
  type AuthRequest,
  getUserById,
  hashPassword,
  optionalAuth,
  requireAdmin,
  requireAuth,
  signToken,
  verifyConfiguredAdminPasscode,
  verifyPassword,
} from './server/auth.js';
import { db, initDatabase } from './server/db.js';
import {
  buildScorecard,
  type ForcedOutcome,
  getBallsAfterSeq,
  getInningsSummaries,
  getLeaderboard,
  getMatchRow,
  getUserPredictions,
  listMatches,
  seedInitialDemoBalls,
  setAutoSimulate,
  simulateDelivery,
  startAllAutoSimulators,
  startNewCycle,
  stopAllSimulators,
} from './server/engine.js';
import { pubsub } from './server/pubsub.js';

// Initialize persistent SQLite database and always-live demo match
initDatabase();
seedInitialDemoBalls();
startAllAutoSimulators();

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '64kb' }));

// Security headers (preserve iframe embedding in AI Studio preview)
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Configurable CORS & WebSocket origin allowlist (split frontend/backend hosting)
const DEFAULT_FRONTEND_ORIGINS = ['https://krikbuzz-live-kappa-ten.vercel.app'];

function normalizeOrigin(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function buildAllowedOrigins(): Set<string> {
  const set = new Set<string>();
  const configured = process.env.CORS_ORIGINS?.trim();
  const sources = configured
    ? configured.split(',')
    : DEFAULT_FRONTEND_ORIGINS;

  for (const item of sources) {
    const origin = normalizeOrigin(item);
    if (origin) set.add(origin);
  }

  for (const extra of [process.env.FRONTEND_URL, process.env.APP_URL]) {
    if (!extra) continue;
    for (const item of extra.split(',')) {
      const origin = normalizeOrigin(item);
      if (origin) set.add(origin);
    }
  }

  return set;
}

const allowedOrigins = buildAllowedOrigins();

function isOriginAllowed(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  forwardedHostHeader?: string | string[]
): boolean {
  // Allow non-browser clients (curl, server-to-server, CLI contract/load tests)
  if (!originHeader) return true;

  const normalized = normalizeOrigin(originHeader);
  if (!normalized) return false;
  if (allowedOrigins.has(normalized)) return true;

  let originHost = '';
  try {
    originHost = new URL(normalized).host.toLowerCase();
  } catch {
    return false;
  }

  const directHost = hostHeader?.trim().toLowerCase();
  if (directHost && originHost === directHost) return true;

  const rawForwarded = Array.isArray(forwardedHostHeader)
    ? forwardedHostHeader[0]
    : forwardedHostHeader;
  const forwardedHost = rawForwarded?.split(',')[0]?.trim().toLowerCase();
  if (forwardedHost && originHost === forwardedHost) return true;

  return false;
}

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  const allowed = isOriginAllowed(origin, req.headers.host, req.headers['x-forwarded-host']);

  if (origin) {
    res.setHeader('Vary', 'Origin');
    if (!allowed) {
      res.status(403).json({ error: 'Origin not allowed by CORS policy.' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  next();
});

// Track connected WebSocket clients per match
const matchClients = new Map<string, Set<WebSocket>>();

function totalWsClients(): number {
  let total = 0;
  for (const set of matchClients.values()) total += set.size;
  return total;
}

function broadcastPresence(matchId: string): void {
  const count = matchClients.get(matchId)?.size ?? 0;
  pubsub.publish(`match:${matchId}`, {
    type: 'presence',
    matchId,
    count,
  });
}

// Per-user sliding window chat rate limiter: 5 messages per 10 seconds (M5)
const CHAT_LIMIT = 5;
const CHAT_WINDOW_MS = 10_000;
const chatTimestamps = new Map<string, number[]>();

function checkChatRateLimit(userId: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const prev = (chatTimestamps.get(userId) ?? []).filter((t) => now - t < CHAT_WINDOW_MS);
  if (prev.length >= CHAT_LIMIT) {
    const oldest = prev[0];
    const retryAfterSec = Math.max(1, Math.ceil((CHAT_WINDOW_MS - (now - oldest)) / 1000));
    chatTimestamps.set(userId, prev);
    return { allowed: false, retryAfterSec };
  }
  prev.push(now);
  chatTimestamps.set(userId, prev);
  // Opportunistic cleanup to keep rate-limiter memory bounded
  if (chatTimestamps.size > 2000) {
    for (const [k, times] of chatTimestamps) {
      if (times.length === 0 || now - times[times.length - 1] >= CHAT_WINDOW_MS) {
        chatTimestamps.delete(k);
      }
    }
  }
  return { allowed: true, retryAfterSec: 0 };
}

// ---------------------------------------------------------------------------
// Health Contract
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    pubsub: pubsub.getMode(),
    connectedFans: totalWsClients(),
    uptimeSec: Math.round(process.uptime()),
    ai: getAiPublicStatus(),
  });
});

// ---------------------------------------------------------------------------
// Auth & Roles (M1)
// ---------------------------------------------------------------------------
const signupSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(6).max(128),
  name: z.string().trim().min(2).max(60),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128),
});

const claimAdminSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(2).max(60),
  passcode: z.string().max(128).optional(),
});

app.get('/api/auth/bootstrap-status', (_req, res) => {
  res.json({
    adminExists: adminCount() > 0,
    envPasscodeConfigured: Boolean(process.env.ADMIN_PASSCODE?.trim()),
  });
});

app.post('/api/auth/signup', (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Please provide a valid name (2+ chars), email, and password (6+ chars).',
    });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const passwordHash = hashPassword(parsed.data.password);

  // Public signup ALWAYS receives the 'fan' role — never trust client-provided roles
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, email, passwordHash, parsed.data.name, 'fan', now);

  const user: PublicUser = {
    id,
    email,
    name: parsed.data.name,
    role: 'fan',
    createdAt: now,
  };
  const token = signToken(user);
  res.status(201).json({ token, user });
});

app.post('/api/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please enter both email and password.' });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const row = db
    .prepare('SELECT id, email, password_hash, name, role, created_at FROM users WHERE email = ?')
    .get(email) as
    | {
        id: string;
        email: string;
        password_hash: string;
        name: string;
        role: 'fan' | 'admin';
        created_at: string;
      }
    | undefined;

  if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const user: PublicUser = {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
  };
  const token = signToken(user);
  res.json({ token, user });
});

app.post('/api/auth/claim-admin', (req, res) => {
  const parsed = claimAdminSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid name, email, and 8+ character password are required.' });
    return;
  }

  const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
  const exists = adminCount() > 0;

  if (hasEnvPasscode) {
    if (!parsed.data.passcode || !verifyConfiguredAdminPasscode(parsed.data.passcode)) {
      res.status(403).json({ error: 'Invalid admin passcode.' });
      return;
    }
  } else if (exists) {
    res.status(403).json({ error: 'An admin account has already been claimed on this server.' });
    return;
  }

  const email = parsed.data.email.toLowerCase();
  const existingUser = db
    .prepare('SELECT id, password_hash, created_at FROM users WHERE email = ?')
    .get(email) as { id: string; password_hash: string; created_at: string } | undefined;

  const now = new Date().toISOString();
  let user: PublicUser;

  if (existingUser) {
    // Always verify existing account password before changing its role or name
    if (!verifyPassword(parsed.data.password, existingUser.password_hash)) {
      res.status(401).json({ error: 'Existing account password does not match.' });
      return;
    }
    db.prepare("UPDATE users SET role = 'admin', name = ? WHERE id = ?").run(
      parsed.data.name,
      existingUser.id
    );
    user = getUserById(existingUser.id)!;
  } else {
    const id = crypto.randomUUID();
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)"
    ).run(id, email, hashPassword(parsed.data.password), parsed.data.name, now);
    user = {
      id,
      email,
      name: parsed.data.name,
      role: 'admin',
      createdAt: now,
    };
  }

  const token = signToken(user);
  res.status(201).json({ token, user });
});

app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
  res.json({ user: req.user });
});

// ---------------------------------------------------------------------------
// Matches & Live Feed Replay Contract (M2, M3)
// ---------------------------------------------------------------------------
app.get('/api/matches', (_req, res) => {
  res.json({ matches: listMatches() });
});

app.get('/api/matches/:id', (req, res) => {
  const matchId = req.params.id;
  const matches = listMatches();
  const match = matches.find((m) => m.id === matchId);
  if (!match) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  const scorecard = buildScorecard(matchId);
  const inningsSummaries = getInningsSummaries(matchId, match.cycle);
  res.json({
    match,
    scorecard,
    lastSeq: scorecard?.lastSeq ?? 0,
    inningsSummaries,
    viewerCount: matchClients.get(matchId)?.size ?? 0,
  });
});

app.get('/api/matches/:id/balls', (req, res) => {
  const matchId = req.params.id;
  const match = getMatchRow(matchId);
  if (!match) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }

  const sinceRaw = req.query.since;
  const since =
    typeof sinceRaw === 'string' && sinceRaw.trim() !== '' && Number.isFinite(Number(sinceRaw))
      ? Math.max(0, Math.floor(Number(sinceRaw)))
      : 0;
  const limitRaw = Number(req.query.limit ?? 500);
  const limit = Number.isFinite(limitRaw) ? Math.min(1000, Math.max(1, Math.floor(limitRaw))) : 500;

  const balls = getBallsAfterSeq(matchId, since, limit);
  res.json({
    matchId,
    since,
    lastSeq: match.last_seq,
    balls,
  });
});

// ---------------------------------------------------------------------------
// Predictions & Leaderboard (M4)
// ---------------------------------------------------------------------------
const predictionSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

app.post('/api/matches/:id/predictions', requireAuth, (req: AuthRequest, res) => {
  const matchId = req.params.id;
  const match = getMatchRow(matchId);
  if (!match) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }

  const parsed = predictionSchema.safeParse({
    innings: Number(req.body?.innings),
    over: Number(req.body?.over),
    bucket: req.body?.bucket,
  });

  if (!parsed.success) {
    res.status(400).json({ error: 'Provide innings (1 or 2), over (number), and bucket (0-5, 6-10, or 11+).' });
    return;
  }

  const { innings, over, bucket } = parsed.data;
  if (over > match.overs_per_innings) {
    res.status(400).json({ error: `Over must be between 1 and ${match.overs_per_innings} for this match.` });
    return;
  }

  const scorecard = buildScorecard(matchId)!;

  if (scorecard.status !== 'live') {
    res.status(409).json({ error: 'Match is not currently accepting predictions.' });
    return;
  }

  if (innings < scorecard.currentInnings) {
    res.status(409).json({ error: `Innings ${innings} is already finished. Predictions are locked.` });
    return;
  }

  if (innings === scorecard.currentInnings) {
    const overAlreadyStarted =
      over < scorecard.currentOver ||
      (over === scorecard.currentOver && scorecard.currentOverStarted);
    if (overAlreadyStarted) {
      res.status(409).json({
        error: `Over ${over} has already started — predictions are locked.`,
      });
      return;
    }
  }

  const user = req.user!;
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  try {
    db.prepare(
      `INSERT INTO predictions (
        id, match_id, cycle, user_id, innings, over_num, bucket, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(id, matchId, match.cycle, user.id, innings, over, bucket as PredictionBucket, now);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({
        error: `You already placed a prediction for innings ${innings}, over ${over}.`,
      });
      return;
    }
    throw err;
  }

  const prediction = {
    id,
    matchId,
    cycle: match.cycle,
    userId: user.id,
    userName: user.name,
    innings,
    over,
    bucket,
    actualRuns: null,
    actualBucket: null,
    points: null,
    status: 'pending' as const,
    createdAt: now,
  };

  // Ensure leaderboard includes newly active participants immediately
  pubsub.publish(`match:${matchId}`, {
    type: 'leaderboard',
    matchId,
    leaderboard: getLeaderboard(matchId),
  });

  res.status(201).json({ prediction });
});

app.get('/api/matches/:id/predictions/me', requireAuth, (req: AuthRequest, res) => {
  const matchId = req.params.id;
  if (!getMatchRow(matchId)) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  res.json({ predictions: getUserPredictions(matchId, req.user!.id) });
});

app.get('/api/matches/:id/leaderboard', (req, res) => {
  const matchId = req.params.id;
  if (!getMatchRow(matchId)) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  res.json({ matchId, leaderboard: getLeaderboard(matchId) });
});

// ---------------------------------------------------------------------------
// Fan Chat with Rate Limit + AI Moderation (M5)
// ---------------------------------------------------------------------------
const chatSchema = z.object({
  text: z.string().trim().min(1).max(320),
});

app.get('/api/matches/:id/chat', optionalAuth, (req, res) => {
  const matchId = req.params.id;
  if (!getMatchRow(matchId)) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }
  const limitRaw = Number(req.query.limit ?? 60);
  const limit = Number.isFinite(limitRaw) ? Math.min(120, Math.max(1, Math.floor(limitRaw))) : 60;

  const rows = db
    .prepare(
      'SELECT id, match_id, user_id, user_name, user_role, text, created_at FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC LIMIT ?'
    )
    .all(matchId, limit) as Array<{
    id: string;
    match_id: string;
    user_id: string;
    user_name: string;
    user_role: 'fan' | 'admin';
    text: string;
    created_at: string;
  }>;

  const messages: ChatMessage[] = rows.reverse().map((r) => ({
    id: r.id,
    matchId: r.match_id,
    userId: r.user_id,
    userName: r.user_name,
    userRole: r.user_role,
    text: r.text,
    createdAt: r.created_at,
  }));

  res.json({ messages });
});

app.post('/api/matches/:id/chat', requireAuth, async (req: AuthRequest, res) => {
  const matchId = req.params.id;
  if (!getMatchRow(matchId)) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }

  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Message text must be between 1 and 320 characters.' });
    return;
  }

  const user = req.user!;
  const rate = checkChatRateLimit(user.id);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `Rate limit reached: max 5 messages per 10 seconds. Try again in ${rate.retryAfterSec}s.`,
    });
    return;
  }

  // AI Moderation (blocks abuse with HTTP 422)
  const moderation = await moderateChatMessage(parsed.data.text);
  if (!moderation.allowed) {
    res.status(422).json({
      error: 'Message blocked by moderation.',
      reason: moderation.reason,
      moderatedBy: moderation.source,
    });
    return;
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(
    'INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(id, matchId, user.id, user.name, user.role, parsed.data.text, now);

  const message: ChatMessage = {
    id,
    matchId,
    userId: user.id,
    userName: user.name,
    userRole: user.role,
    text: parsed.data.text,
    createdAt: now,
  };

  pubsub.publish(`match:${matchId}`, {
    type: 'chat',
    matchId,
    message,
  });

  res.status(201).json({ message });
});

// ---------------------------------------------------------------------------
// Ask the Match — Grounded AI Q&A (M6b)
// ---------------------------------------------------------------------------
const askSchema = z.object({
  question: z.string().trim().min(2).max(280),
});

app.post('/api/matches/:id/ask', async (req, res) => {
  const matchId = req.params.id;
  const match = getMatchRow(matchId);
  if (!match) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }

  const parsed = askSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please ask a question (2 to 280 characters).' });
    return;
  }

  const scorecard = buildScorecard(matchId)!;
  const summaries = getInningsSummaries(matchId, match.cycle);

  const response = await askTheMatch(
    parsed.data.question,
    match.title,
    match.venue,
    match.toss,
    scorecard,
    summaries
  );

  res.json(response);
});

// ---------------------------------------------------------------------------
// Admin Simulation Controls (M1 + contract)
// ---------------------------------------------------------------------------
const simulateSchema = z
  .object({
    action: z.enum(['ball', 'reset', 'auto_on', 'auto_off']).optional(),
    outcome: z.enum(['0', '1', '2', '3', '4', '6', 'W', 'Wd', 'Nb']).optional(),
  })
  .optional();

app.post('/api/matches/:id/simulate', requireAdmin, (req: AuthRequest, res) => {
  const matchId = req.params.id;
  const match = getMatchRow(matchId);
  if (!match) {
    res.status(404).json({ error: 'Match not found.' });
    return;
  }

  const parsed = simulateSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid simulate payload.' });
    return;
  }

  const action = parsed.data?.action ?? 'ball';
  if (action === 'auto_on') {
    setAutoSimulate(matchId, true);
    res.json({ ok: true, autoSimulate: true, scorecard: buildScorecard(matchId) });
    return;
  }
  if (action === 'auto_off') {
    setAutoSimulate(matchId, false);
    res.json({ ok: true, autoSimulate: false, scorecard: buildScorecard(matchId) });
    return;
  }
  if (action === 'reset') {
    const scorecard = startNewCycle(matchId);
    res.json({ ok: true, reset: true, scorecard });
    return;
  }

  try {
    const { ball, scorecard } = simulateDelivery(
      matchId,
      parsed.data?.outcome as ForcedOutcome | undefined
    );
    res.json({ ok: true, ball, scorecard });
  } catch (err) {
    if (err instanceof Error && err.message === 'MATCH_COMPLETED') {
      res.status(409).json({
        error: 'This match cycle has ended. Trigger reset to start a new innings cycle.',
      });
      return;
    }
    throw err;
  }
});

// Clean JSON error handler for malformed JSON bodies or unexpected API errors (no HTML stack traces)
app.use((err: Error & { type?: string; status?: number }, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (!req.path.startsWith('/api/')) {
    next(err);
    return;
  }
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return;
  }
  if (err.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request payload is too large.' });
    return;
  }
  console.error(`[api:${req.method} ${req.path}]`, err.message);
  res.status(err.status && err.status >= 400 && err.status < 600 ? err.status : 500).json({
    error: 'Internal server error.',
  });
});

// ---------------------------------------------------------------------------
// HTTP Server + WebSocket Hub (/ws?matchId=<id>&since=<seq>)
// ---------------------------------------------------------------------------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname !== '/ws') {
    // Allow Vite / other dev middlewares to ignore non-/ws upgrades cleanly
    return;
  }

  if (!isOriginAllowed(request.headers.origin, request.headers.host, request.headers['x-forwarded-host'])) {
    socket.write('HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nOrigin not allowed');
    socket.destroy();
    return;
  }

  const matchId = url.searchParams.get('matchId')?.trim() || 'demo';
  const match = getMatchRow(matchId);
  if (!match) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request, matchId, url.searchParams.get('since'));
  });
});

interface AliveWebSocket extends WebSocket {
  isAlive?: boolean;
}

wss.on('connection', (rawWs: WebSocket, _req: http.IncomingMessage, matchId: string, sinceParam: string | null) => {
  const ws = rawWs as AliveWebSocket;
  ws.isAlive = true;

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  const hasSince = sinceParam !== null && sinceParam.trim() !== '' && Number.isFinite(Number(sinceParam));
  const sinceSeq = hasSince ? Math.max(0, Math.floor(Number(sinceParam))) : null;

  let set = matchClients.get(matchId);
  if (!set) {
    set = new Set();
    matchClients.set(matchId, set);
  }
  set.add(ws);

  // Race-free replay-before-live:
  // Subscribe immediately and buffer any live events arriving during synchronous replay,
  // deduplicating by sequence number so every missed ball arrives strictly once in order.
  let replaying = true;
  const bufferedLive: string[] = [];
  let maxReplayedSeq = sinceSeq ?? 0;

  const unsubscribe = pubsub.subscribe(`match:${matchId}`, (raw) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (replaying) {
      bufferedLive.push(raw);
      return;
    }
    ws.send(raw);
  });

  const sendJson = (obj: unknown) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  };

  try {
    const match = getMatchRow(matchId);
    const scorecard = buildScorecard(matchId);
    const missedBalls = sinceSeq !== null ? getBallsAfterSeq(matchId, sinceSeq, 1000) : [];

    sendJson({
      type: 'connected',
      matchId,
      lastSeq: match?.last_seq ?? 0,
      replayingCount: missedBalls.length,
      since: sinceSeq,
      presenceCount: set.size,
      scorecard,
    });

    // Replay every missed ball in strict ascending seq order BEFORE live frames
    for (const ball of missedBalls) {
      sendJson({
        type: 'ball',
        seq: ball.seq,
        matchId,
        replayed: true,
        over: ball.overLabel,
        runs: ball.totalRuns,
        wicket: ball.isWicket,
        shortLabel: ball.shortLabel,
        commentary: ball.commentary,
        ball,
      });
      if (ball.seq > maxReplayedSeq) maxReplayedSeq = ball.seq;
    }

    // Drain any buffered live events that fired during replay, deduplicating strictly by seq
    const drainedSeqs = new Set<number>();
    for (const raw of bufferedLive) {
      if (ws.readyState !== WebSocket.OPEN) break;
      try {
        const parsed = JSON.parse(raw) as { type?: string; seq?: number };
        if (parsed.type === 'ball' && typeof parsed.seq === 'number') {
          if (parsed.seq <= maxReplayedSeq || drainedSeqs.has(parsed.seq)) {
            continue;
          }
          drainedSeqs.add(parsed.seq);
          maxReplayedSeq = parsed.seq;
        }
        ws.send(raw);
      } catch {
        // Ignore unparseable buffer entry
      }
    }
  } finally {
    bufferedLive.length = 0;
    replaying = false;
  }

  broadcastPresence(matchId);

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString('utf8')) as { type?: string; since?: number };
      if (msg.type === 'ping') {
        sendJson({ type: 'pong', ts: Date.now() });
      } else if (msg.type === 'replay' && typeof msg.since === 'number') {
        const balls = getBallsAfterSeq(matchId, Math.max(0, Math.floor(msg.since)), 500);
        for (const ball of balls) {
          sendJson({
            type: 'ball',
            seq: ball.seq,
            matchId,
            replayed: true,
            over: ball.overLabel,
            runs: ball.totalRuns,
            wicket: ball.isWicket,
            shortLabel: ball.shortLabel,
            commentary: ball.commentary,
            ball,
          });
        }
      }
    } catch {
      // Ignore invalid client messages
    }
  });

  ws.on('close', () => {
    unsubscribe();
    const room = matchClients.get(matchId);
    if (room) {
      room.delete(ws);
      if (room.size === 0) matchClients.delete(matchId);
    }
    broadcastPresence(matchId);
  });

  ws.on('error', () => {
    ws.terminate();
  });
});

// Keep-alive heartbeat every 25s
const heartbeat = setInterval(() => {
  for (const client of wss.clients) {
    const c = client as AliveWebSocket;
    if (c.isAlive === false) {
      c.terminate();
      continue;
    }
    c.isAlive = false;
    c.ping();
  }
}, 25_000);
heartbeat.unref?.();

// ---------------------------------------------------------------------------
// Frontend Hosting (Vite Middleware in Dev, Static dist/ in Production)
// ---------------------------------------------------------------------------
async function mountFrontend() {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (isProd && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api\/|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Prevent Vite 8's client runtime from opening an unused HMR WebSocket to port 24678
    // when HMR is disabled in middlewareMode, while preserving CSS/HMR helper exports.
    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result) {
          next();
          return;
        }
        const patched = result.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled in middlewareMode */'
        );
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  }
}

const PORT = Number(process.env.PORT || 3000);

mountFrontend()
  .then(() => {
    server.listen(PORT, '0.0.0.0', () => {
      const aiStatus = getAiPublicStatus();
      console.log(
        `Krikbuzz Live server listening on http://localhost:${PORT} (pubsub: ${pubsub.getMode()}, aiMode: ${aiStatus.mode}, activeAi: ${aiStatus.activeProviders.join(',') || 'none'})`
      );
    });
  })
  .catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });

let shuttingDown = false;
function gracefulShutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down cleanly...`);
  stopAllSimulators();
  clearInterval(heartbeat);
  for (const client of wss.clients) {
    try {
      client.close(1001, 'Server shutting down');
    } catch {
      client.terminate();
    }
  }
  wss.close(() => {
    server.close(() => {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        db.close();
      } catch {
        // Ignore close errors during shutdown
      }
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
