import { GoogleGenAI } from '@google/genai';
import type {
  AiProviderName,
  AiSource,
  AskResponse,
  BallEvent,
  InningsScorecard,
  InningsSummaryRecord,
  MatchScorecard,
} from '../shared/types.js';

const ALL_PROVIDERS: AiProviderName[] = ['gemini', 'groq', 'openrouter'];

const DEFAULT_MODELS: Record<AiProviderName, string> = {
  gemini: 'gemini-helium',
  groq: 'openai/gpt-oss-20b',
  openrouter: 'meta-llama/llama-3.1-8b-instruct:free',
};

const DEFAULT_ENDPOINTS: Record<'groq' | 'openrouter', string> = {
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
};

interface ProviderCircuitState {
  cooldownUntil: number;
  consecutiveFailures: number;
  quotaHits: number;
  lastErrorKind: 'none' | 'quota' | 'timeout' | 'auth' | 'network' | 'http' | 'parse';
  lastRequestAt: number;
  totalSuccess: number;
  totalFailure: number;
}

function createCircuitState(): ProviderCircuitState {
  return {
    cooldownUntil: 0,
    consecutiveFailures: 0,
    quotaHits: 0,
    lastErrorKind: 'none',
    lastRequestAt: 0,
    totalSuccess: 0,
    totalFailure: 0,
  };
}

const circuitState: Record<AiProviderName, ProviderCircuitState> = {
  gemini: createCircuitState(),
  groq: createCircuitState(),
  openrouter: createCircuitState(),
};

function sanitizeReason(raw: unknown): string {
  const s = raw instanceof Error ? raw.message : String(raw);
  // Strip anything resembling an API key token
  return s
    .replace(/(AIza[0-9A-Za-z_-]{10,}|gsk_[0-9A-Za-z_-]{10,}|sk-or-v1-[0-9A-Za-z_-]{10,}|Bearer\s+[0-9A-Za-z._-]{10,})/g, '[REDACTED]')
    .slice(0, 200);
}

function getProviderApiKey(provider: AiProviderName): string {
  if (provider === 'gemini') return process.env.GEMINI_API_KEY?.trim() ?? '';
  if (provider === 'groq') return process.env.GROQ_API_KEY?.trim() ?? '';
  return process.env.OPENROUTER_API_KEY?.trim() ?? '';
}

function getProviderModel(provider: AiProviderName): string {
  if (provider === 'gemini') return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODELS.gemini;
  if (provider === 'groq') return process.env.GROQ_MODEL?.trim() || DEFAULT_MODELS.groq;
  return process.env.OPENROUTER_MODEL?.trim() || DEFAULT_MODELS.openrouter;
}

function getConfiguredMode(): 'auto' | 'disabled' | AiProviderName {
  const raw = process.env.AI_PROVIDER?.trim().toLowerCase() ?? 'auto';
  if (raw === 'disabled' || raw === 'none' || raw === 'off') return 'disabled';
  if (raw === 'gemini' || raw === 'groq' || raw === 'openrouter') return raw;
  return 'auto';
}

function getProviderOrder(): AiProviderName[] {
  const mode = getConfiguredMode();
  if (mode === 'disabled') return [];
  if (mode !== 'auto') {
    // Honor explicit primary provider first; allow configured fallback order afterward
    const fallbackRaw = process.env.AI_FALLBACK_ORDER?.trim();
    if (!fallbackRaw) return [mode];
    const extras = fallbackRaw
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter((p): p is AiProviderName => (p === 'gemini' || p === 'groq' || p === 'openrouter') && p !== mode);
    return [mode, ...extras];
  }

  const orderRaw = process.env.AI_FALLBACK_ORDER?.trim();
  if (orderRaw) {
    const parsed = orderRaw
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter((p): p is AiProviderName => p === 'gemini' || p === 'groq' || p === 'openrouter');
    if (parsed.length > 0) return [...new Set(parsed)];
  }
  return [...ALL_PROVIDERS];
}

export function getCommentaryMinIntervalMs(): number {
  const raw = Number(process.env.AI_COMMENTARY_MIN_INTERVAL_MS ?? 250);
  if (!Number.isFinite(raw)) return 250;
  return Math.max(0, Math.min(30_000, Math.floor(raw)));
}

export function getCommentaryBatchSize(): number {
  const raw = Number(process.env.AI_COMMENTARY_BATCH_SIZE ?? 4);
  if (!Number.isFinite(raw)) return 4;
  return Math.max(1, Math.min(6, Math.floor(raw)));
}

function getPerProviderMinGapMs(provider: AiProviderName): number {
  const envKey =
    provider === 'gemini'
      ? 'GEMINI_MIN_INTERVAL_MS'
      : provider === 'groq'
        ? 'GROQ_MIN_INTERVAL_MS'
        : 'OPENROUTER_MIN_INTERVAL_MS';
  const raw = process.env[envKey]?.trim();
  if (raw !== undefined && raw !== '' && Number.isFinite(Number(raw))) {
    return Math.max(0, Math.min(60_000, Math.floor(Number(raw))));
  }
  return getCommentaryMinIntervalMs();
}

export function isAiProviderName(val: unknown): val is AiProviderName {
  return val === 'gemini' || val === 'groq' || val === 'openrouter';
}

export function isProviderReady(provider: AiProviderName, enforceGap = false): boolean {
  if (!getProviderApiKey(provider)) return false;
  const st = circuitState[provider];
  const now = Date.now();
  if (now < st.cooldownUntil) return false;
  if (enforceGap) {
    const minGap = getPerProviderMinGapMs(provider);
    if (minGap > 0 && now - st.lastRequestAt < minGap) return false;
  }
  return true;
}

export function getEligibleProviders(enforceGap = false): AiProviderName[] {
  return getProviderOrder().filter((p) => isProviderReady(p, enforceGap));
}

export function getAiPublicStatus(): {
  mode: 'auto' | 'disabled' | AiProviderName;
  activeProviders: AiProviderName[];
  providers: Record<
    AiProviderName,
    {
      configured: boolean;
      model: string;
      circuitOpen: boolean;
      cooldownRemainingSec: number;
      lastErrorKind: ProviderCircuitState['lastErrorKind'];
      totalSuccess: number;
      totalFailure: number;
    }
  >;
} {
  const now = Date.now();
  const order = getProviderOrder();
  const activeProviders = order.filter((p) => isProviderReady(p, false));

  const providers = {} as Record<
    AiProviderName,
    {
      configured: boolean;
      model: string;
      circuitOpen: boolean;
      cooldownRemainingSec: number;
      lastErrorKind: ProviderCircuitState['lastErrorKind'];
      totalSuccess: number;
      totalFailure: number;
    }
  >;

  for (const p of ALL_PROVIDERS) {
    const st = circuitState[p];
    const cooldownMs = Math.max(0, st.cooldownUntil - now);
    providers[p] = {
      configured: Boolean(getProviderApiKey(p)),
      model: getProviderModel(p),
      circuitOpen: cooldownMs > 0,
      cooldownRemainingSec: Math.ceil(cooldownMs / 1000),
      lastErrorKind: st.lastErrorKind,
      totalSuccess: st.totalSuccess,
      totalFailure: st.totalFailure,
    };
  }

  return {
    mode: getConfiguredMode(),
    activeProviders,
    providers,
  };
}

// Test helper to reset circuit state between unit tests
export function __resetAiCircuitBreakersForTests(): void {
  for (const p of ALL_PROVIDERS) {
    circuitState[p] = createCircuitState();
  }
}

function recordSuccess(provider: AiProviderName): void {
  const st = circuitState[provider];
  st.consecutiveFailures = 0;
  st.quotaHits = 0;
  st.cooldownUntil = 0;
  st.lastErrorKind = 'none';
  st.totalSuccess += 1;
}

class ProviderHttpError extends Error {
  public readonly status: number;
  public readonly retryAfterMs: number | null;
  constructor(provider: string, status: number, message: string, retryAfterMs: number | null = null) {
    super(`${provider} HTTP ${status}: ${sanitizeReason(message)}`);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const asNum = Number(headerVal);
  if (Number.isFinite(asNum) && asNum >= 0) {
    return Math.min(15 * 60_000, Math.max(1_000, Math.ceil(asNum * 1000)));
  }
  const asDate = Date.parse(headerVal);
  if (Number.isFinite(asDate)) {
    const diff = asDate - Date.now();
    if (diff > 0) return Math.min(15 * 60_000, diff);
  }
  return null;
}

function recordFailure(provider: AiProviderName, err: unknown): void {
  const st = circuitState[provider];
  st.totalFailure += 1;
  st.consecutiveFailures += 1;
  const msg = sanitizeReason(err);
  const status = err instanceof ProviderHttpError ? err.status : 0;
  const retryAfterMs = err instanceof ProviderHttpError ? err.retryAfterMs : null;

  if (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.toLowerCase().includes('rate limit') ||
    msg.toLowerCase().includes('quota')
  ) {
    st.lastErrorKind = 'quota';
    st.quotaHits = Math.min(5, st.quotaHits + 1);
    const backoffMs = Math.min(15 * 60_000, 60_000 * Math.pow(2, st.quotaHits - 1));
    st.cooldownUntil = Date.now() + (retryAfterMs ?? backoffMs);
    return;
  }

  if (status === 401 || status === 403 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
    st.lastErrorKind = 'auth';
    // Bad or revoked key: open circuit for 5 minutes
    st.cooldownUntil = Date.now() + 5 * 60_000;
    return;
  }

  if (msg.toLowerCase().includes('timed out') || msg.toLowerCase().includes('aborted')) {
    st.lastErrorKind = 'timeout';
  } else if (status >= 400) {
    st.lastErrorKind = 'http';
  } else if (msg.toLowerCase().includes('json')) {
    st.lastErrorKind = 'parse';
  } else {
    st.lastErrorKind = 'network';
  }

  // Standard consecutive-failure circuit breaker (3 consecutive errors -> 30s cooldown)
  if (st.consecutiveFailures >= 3) {
    st.cooldownUntil = Date.now() + 30_000;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    const cleaned = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    return cleaned;
  }
  return trimmed;
}

interface TextCompletionRequest {
  systemInstruction: string;
  userPrompt: string;
  jsonSchema?: Record<string, unknown>;
  expectJson?: boolean;
  timeoutMs: number;
  label: string;
  enforceGap?: boolean;
}

interface TextCompletionResult {
  text: string;
  provider: AiProviderName;
}

async function callGemini(req: TextCompletionRequest): Promise<string> {
  const apiKey = getProviderApiKey('gemini');
  if (!apiKey) throw new Error('Gemini key not configured');

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      timeout: req.timeoutMs,
      retryOptions: { attempts: 1 },
    },
  });

  const basePayload = {
    model: getProviderModel('gemini'),
    input: req.userPrompt,
    system_instruction: req.systemInstruction,
    generation_config: { thinking_level: 'minimal' as const },
    store: false as const,
    stream: false as const,
  };

  const payload = req.expectJson
    ? {
        ...basePayload,
        response_format: req.jsonSchema
          ? {
              type: 'text' as const,
              mime_type: 'application/json' as const,
              schema: req.jsonSchema,
            }
          : {
              type: 'text' as const,
              mime_type: 'application/json' as const,
            },
      }
    : basePayload;

  const interaction = await withTimeout(ai.interactions.create(payload), req.timeoutMs, `gemini:${req.label}`);
  const text = interaction.output_text?.trim() ?? '';
  if (!text) throw new Error('gemini returned empty output');
  return text;
}

async function callOpenAiCompatible(
  provider: 'groq' | 'openrouter',
  req: TextCompletionRequest
): Promise<string> {
  const apiKey = getProviderApiKey(provider);
  if (!apiKey) throw new Error(`${provider} key not configured`);

  const baseOverride =
    provider === 'groq'
      ? process.env.GROQ_API_URL?.trim()
      : process.env.OPENROUTER_API_URL?.trim();
  const endpoint = baseOverride || DEFAULT_ENDPOINTS[provider];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL?.trim() || 'https://krikbuzz.live';
    headers['X-Title'] = 'Krikbuzz Live';
  }

  const body: Record<string, unknown> = {
    model: getProviderModel(provider),
    messages: [
      { role: 'system', content: req.systemInstruction },
      { role: 'user', content: req.userPrompt },
    ],
    temperature: 0.2,
  };

  if (req.expectJson) {
    body.response_format = { type: 'json_object' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), req.timeoutMs);
  timer.unref?.();

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      throw new ProviderHttpError(provider, res.status, errBody.slice(0, 180), retryAfterMs);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim() ?? '';
    if (!content) throw new Error(`${provider} returned empty content`);
    return content;
  } finally {
    clearTimeout(timer);
  }
}

async function runWithProviders(req: TextCompletionRequest): Promise<TextCompletionResult | null> {
  const candidates = getEligibleProviders(Boolean(req.enforceGap));
  if (candidates.length === 0) return null;

  for (const provider of candidates) {
    circuitState[provider].lastRequestAt = Date.now();
    try {
      const text =
        provider === 'gemini'
          ? await callGemini(req)
          : await callOpenAiCompatible(provider, req);
      recordSuccess(provider);
      return { text, provider };
    } catch (err) {
      recordFailure(provider, err);
    }
  }
  return null;
}

// Fast deterministic pre-filter for severe slurs, threats, and spam abuse
const ABUSE_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /\b(kill\s+you|murder|die\s+in\s+a|rape|suicide|go\s+die)\b/i, reason: 'Contains violent or harmful threat.' },
  { regex: /\b(fuck(ing|er|ed)?|motherfuck\w*|bitch|bastard|asshole|cunt|nigger|faggot|retard|chutiya|madarchod|bhenchod|harami|randi|gandu|bhosdike|mc|bc)\b/i, reason: 'Contains profane or abusive language.' },
  { regex: /\b(idiot|moron|stupid\s+dog|trash\s+human|scumbag|loser\s+die|piece\s+of\s+shit|shut\s+up\s+you\s+loser)\b/i, reason: 'Contains personal harassment or insult.' },
  { regex: /(.)\1{14,}/i, reason: 'Message flagged as repetitive spam.' },
];

export function checkLocalAbuseFilter(text: string): { allowed: boolean; reason: string } {
  const normalized = text.trim();
  for (const rule of ABUSE_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true, reason: '' };
}

export function factualBallCommentary(ball: BallEvent): string {
  const { batter, bowler, overLabel, runsOffBat, extras, extraType, isWicket, wicketKind, fielder } = ball;
  if (isWicket) {
    if (wicketKind === 'caught' && fielder) {
      return `${overLabel} — WICKET! ${batter} caught by ${fielder} off ${bowler}.`;
    }
    if (wicketKind === 'bowled') {
      return `${overLabel} — WICKET! ${bowler} cleans up ${batter} — bowled!`;
    }
    if (wicketKind === 'lbw') {
      return `${overLabel} — WICKET! ${batter} trapped lbw by ${bowler}.`;
    }
    if (wicketKind === 'run out' && fielder) {
      return `${overLabel} — WICKET! ${batter} is run out by ${fielder}.`;
    }
    if (wicketKind === 'stumped' && fielder) {
      return `${overLabel} — WICKET! ${batter} stumped by ${fielder} off ${bowler}.`;
    }
    return `${overLabel} — WICKET! ${batter} dismissed (${wicketKind ?? 'out'}) off ${bowler}.`;
  }
  if (extraType === 'wide') {
    return `${overLabel} — Wide from ${bowler}, ${extras} extra run${extras === 1 ? '' : 's'} added.`;
  }
  if (extraType === 'noball') {
    return `${overLabel} — No-ball from ${bowler}, ${runsOffBat + extras} total run${runsOffBat + extras === 1 ? '' : 's'}.`;
  }
  if (extraType === 'bye' || extraType === 'legbye') {
    return `${overLabel} — ${extras} ${extraType === 'legbye' ? 'leg bye' : 'bye'}${extras === 1 ? '' : 's'} taken off ${bowler}.`;
  }
  if (runsOffBat === 6) {
    return `${overLabel} — SIX! ${batter} launches ${bowler} over the rope!`;
  }
  if (runsOffBat === 4) {
    return `${overLabel} — FOUR! ${batter} puts ${bowler} away to the boundary.`;
  }
  if (runsOffBat === 0) {
    return `${overLabel} — Dot ball. Tight delivery from ${bowler} to ${batter}.`;
  }
  return `${overLabel} — ${batter} takes ${runsOffBat} run${runsOffBat === 1 ? '' : 's'} off ${bowler}.`;
}

function buildBallFactPacket(ball: BallEvent, scorecard: MatchScorecard) {
  const inningsCard = scorecard.innings.find((i) => i.innings === ball.innings);
  const scoreSummary = inningsCard
    ? `${inningsCard.battingTeam} ${inningsCard.runs}/${inningsCard.wickets} (${inningsCard.overs})`
    : `${ball.battingTeam}`;

  return {
    seq: ball.seq,
    overBall: ball.overLabel,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    batter: ball.batter,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    extraType: ball.extraType,
    totalRunsOnBall: ball.totalRuns,
    isWicket: ball.isWicket,
    wicketKind: ball.wicketKind,
    fielder: ball.fielder,
    scoreAfterBall: scoreSummary,
  };
}

export async function generateBallCommentary(
  ball: BallEvent,
  scorecard: MatchScorecard
): Promise<{ text: string; source: AiSource }> {
  const factPacket = buildBallFactPacket(ball, scorecard);

  const result = await runWithProviders({
    systemInstruction:
      'You are a crisp live cricket commentator. Write EXACTLY one lively sentence (max 20 words) describing this single ball using ONLY the facts provided in JSON. Never invent shot angles, ball speeds, stadium atmosphere, or unprovided statistics.',
    userPrompt: JSON.stringify(factPacket),
    timeoutMs: 4500,
    label: 'commentary',
    enforceGap: true,
  });

  if (result) {
    const cleaned = result.text.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
    if (cleaned.length >= 6 && cleaned.length <= 220) {
      return { text: cleaned, source: result.provider };
    }
  }

  return { text: factualBallCommentary(ball), source: 'factual' };
}

/**
 * Bounded batch commentary enrichment: reduces RPM consumption dramatically when
 * multiple queued deliveries are waiting behind a slower/rate-limited AI provider.
 */
export async function generateBallCommentaryBatch(
  items: Array<{ ball: BallEvent; scorecard: MatchScorecard }>
): Promise<Array<{ seq: number; text: string; source: AiSource }>> {
  if (items.length === 0) return [];
  if (items.length === 1) {
    const single = await generateBallCommentary(items[0].ball, items[0].scorecard);
    return [{ seq: items[0].ball.seq, text: single.text, source: single.source }];
  }

  const packets = items.map((it) => buildBallFactPacket(it.ball, it.scorecard));
  const result = await runWithProviders({
    systemInstruction:
      'You are a crisp live cricket commentator. For EACH delivery JSON in "deliveries", write EXACTLY one lively sentence (max 20 words) using ONLY that delivery\'s provided facts. Never invent shot angles, ball speeds, or unprovided stats. Return strictly JSON object: {"items":[{"seq":number,"commentary":string}]}.',
    userPrompt: JSON.stringify({ deliveries: packets }),
    expectJson: true,
    jsonSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              seq: { type: 'integer' },
              commentary: { type: 'string' },
            },
            required: ['seq', 'commentary'],
          },
        },
      },
      required: ['items'],
    },
    timeoutMs: 6500,
    label: 'commentaryBatch',
    enforceGap: true,
  });

  if (result) {
    try {
      const parsed = JSON.parse(extractJsonText(result.text)) as {
        items?: Array<{ seq?: number; commentary?: string }>;
      };
      const bySeq = new Map<number, string>();
      if (Array.isArray(parsed.items)) {
        for (const entry of parsed.items) {
          if (typeof entry.seq === 'number' && typeof entry.commentary === 'string') {
            const cleaned = entry.commentary.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
            if (cleaned.length >= 6 && cleaned.length <= 220) {
              bySeq.set(entry.seq, cleaned);
            }
          }
        }
      }
      return items.map((it) => {
        const line = bySeq.get(it.ball.seq);
        if (line) return { seq: it.ball.seq, text: line, source: result.provider };
        return { seq: it.ball.seq, text: factualBallCommentary(it.ball), source: 'factual' };
      });
    } catch {
      // Fall through to factual fallback cleanly
    }
  }

  return items.map((it) => ({
    seq: it.ball.seq,
    text: factualBallCommentary(it.ball),
    source: 'factual',
  }));
}

export async function moderateChatMessage(
  text: string
): Promise<{ allowed: boolean; reason: string; source: 'filter' | AiProviderName }> {
  const normalized = text.trim();
  const localCheck = checkLocalAbuseFilter(normalized);
  if (!localCheck.allowed) {
    return { allowed: false, reason: localCheck.reason, source: 'filter' };
  }

  const result = await runWithProviders({
    systemInstruction:
      'You moderate a live sports fan chat. Allow friendly banter, excitement, cheering, team rivalry, and predictions. Block hate speech, slurs, harassment, profanity, violent threats, explicit content, doxxing, scams, or disguised insults. Respond strictly as JSON: {"allowed": boolean, "reason": string}.',
    userPrompt: `Moderate this live cricket fan chat message:\n"${normalized}"`,
    expectJson: true,
    jsonSchema: {
      type: 'object',
      properties: {
        allowed: { type: 'boolean' },
        reason: { type: 'string' },
      },
      required: ['allowed', 'reason'],
    },
    timeoutMs: 2500,
    label: 'moderation',
  });

  if (result) {
    try {
      const parsed = JSON.parse(extractJsonText(result.text)) as {
        allowed?: boolean;
        reason?: string;
      };
      return {
        allowed: parsed.allowed !== false,
        reason:
          typeof parsed.reason === 'string' && parsed.reason.trim()
            ? parsed.reason.trim()
            : 'Message violated fan chat community guidelines.',
        source: result.provider,
      };
    } catch {
      return { allowed: true, reason: '', source: 'filter' };
    }
  }

  // If no AI provider is currently available, local pre-filter already screened severe abuse.
  return { allowed: true, reason: '', source: 'filter' };
}

function collectAllowedNumbers(value: unknown, bucket = new Set<string>()): Set<string> {
  if (typeof value === 'number' && Number.isFinite(value)) {
    bucket.add(String(value));
    bucket.add(value.toFixed(1));
    bucket.add(value.toFixed(2));
    bucket.add(String(Math.round(value)));
  } else if (typeof value === 'string') {
    const matches = value.match(/\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) {
        bucket.add(m);
        const num = Number(m);
        if (Number.isFinite(num)) bucket.add(String(num));
      }
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectAllowedNumbers(item, bucket);
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectAllowedNumbers(v, bucket);
    }
  }
  return bucket;
}

function extractNumbersFromAnswer(answer: string): string[] {
  const matches = answer.match(/\d+(?:\.\d+)?/g);
  return matches ?? [];
}

function buildGroundedContext(
  matchTitle: string,
  venue: string,
  toss: string,
  scorecard: MatchScorecard,
  summaries: InningsSummaryRecord[]
) {
  const allBatters = scorecard.innings.flatMap((inn) =>
    inn.batters.map((b) => ({
      innings: inn.innings,
      team: inn.battingTeam,
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
      strikeRate: b.strikeRate,
      isOut: b.isOut,
      dismissal: b.dismissal,
      currentlyBatting: b.isStriker || b.isNonStriker,
    }))
  );

  const allBowlers = scorecard.innings.flatMap((inn) =>
    inn.bowlers.map((bw) => ({
      innings: inn.innings,
      team: inn.bowlingTeam,
      name: bw.name,
      overs: bw.overs,
      maidens: bw.maidens,
      runsConceded: bw.runs,
      wickets: bw.wickets,
      economy: bw.economy,
    }))
  );

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] ?? null;
  const bestBowler =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] ??
    null;

  return {
    matchTitle,
    venue,
    toss,
    status: scorecard.status,
    currentInnings: scorecard.currentInnings,
    oversPerInnings: scorecard.oversPerInnings,
    target: scorecard.target,
    requiredRuns: scorecard.requiredRuns,
    requiredBalls: scorecard.requiredBalls,
    requiredRunRate: scorecard.requiredRunRate,
    resultText: scorecard.resultText,
    currentPartnership: {
      runs: scorecard.partnershipRuns,
      balls: scorecard.partnershipBalls,
    },
    topScorer,
    bestBowler,
    innings: scorecard.innings.map((inn) => ({
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      score: `${inn.runs}/${inn.wickets}`,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      extras: inn.extras,
      fours: inn.fours,
      sixes: inn.sixes,
      fallOfWickets: inn.fallOfWickets,
      overSummaries: inn.overSummaries.map((o) => ({
        over: o.over,
        runs: o.runs,
        wickets: o.wickets,
        bowler: o.bowler,
        balls: o.balls,
        complete: o.complete,
      })),
    })),
    batters: allBatters,
    bowlers: allBowlers,
    recentDeliveries: scorecard.recentBalls.slice(0, 12).map((b) => ({
      seq: b.seq,
      innings: b.innings,
      overLabel: b.overLabel,
      batter: b.batter,
      bowler: b.bowler,
      shortLabel: b.shortLabel,
      runsOffBat: b.runsOffBat,
      extras: b.extras,
      isWicket: b.isWicket,
      wicketKind: b.wicketKind,
    })),
    inningsSummaries: summaries.map((s) => ({
      innings: s.innings,
      battingTeam: s.battingTeam,
      scoreText: s.scoreText,
      headline: s.headline,
      highlights: s.highlights,
    })),
  };
}

function deterministicFallbackAnswer(
  question: string,
  context: ReturnType<typeof buildGroundedContext>
): AskResponse {
  const q = question.toLowerCase();
  const askedAt = new Date().toISOString();

  if (/(top\s*scorer|most\s*runs|highest\s*score|leading\s*batter|who\s+is\s+scoring)/.test(q)) {
    if (!context.topScorer) {
      return {
        answer: 'No deliveries have been recorded yet, so there is no top scorer.',
        refusal: true,
        groundedFacts: ['No deliveries recorded yet'],
        source: 'factual',
        askedAt,
      };
    }
    const ts = context.topScorer;
    return {
      answer: `${ts.name} (${ts.team}) is the top scorer with ${ts.runs} runs off ${ts.balls} balls (${ts.fours} fours, ${ts.sixes} sixes, SR ${ts.strikeRate}).`,
      refusal: false,
      groundedFacts: [`${ts.name}: ${ts.runs} (${ts.balls}b)`],
      source: 'factual',
      askedAt,
    };
  }

  if (/(best\s*bowler|most\s*wickets|leading\s*wicket|top\s*bowler)/.test(q)) {
    if (!context.bestBowler) {
      return {
        answer: 'No bowling figures are recorded yet.',
        refusal: true,
        groundedFacts: [],
        source: 'factual',
        askedAt,
      };
    }
    const bb = context.bestBowler;
    return {
      answer: `${bb.name} (${bb.team}) leads the bowling with ${bb.wickets} wicket${bb.wickets === 1 ? '' : 's'} for ${bb.runsConceded} runs in ${bb.overs} overs (economy ${bb.economy}).`,
      refusal: false,
      groundedFacts: [`${bb.name}: ${bb.wickets}/${bb.runsConceded} (${bb.overs} ov)`],
      source: 'factual',
      askedAt,
    };
  }

  if (/(score|run\s*rate|how\s+many\s+runs|overs|target)/.test(q)) {
    const active = context.innings.find((i) => i.innings === context.currentInnings) ?? context.innings[0];
    if (!active) {
      return {
        answer: 'The match has not started scoring yet.',
        refusal: true,
        groundedFacts: [],
        source: 'factual',
        askedAt,
      };
    }
    const targetBit =
      context.target !== null && context.requiredRuns !== null && context.requiredBalls !== null
        ? ` Target is ${context.target}; ${context.requiredRuns} needed off ${context.requiredBalls} balls (RRR ${context.requiredRunRate}).`
        : '';
    return {
      answer: `${active.battingTeam} are ${active.runs}/${active.wickets} in ${active.overs} overs (RR ${active.runRate}).${targetBit}`,
      refusal: false,
      groundedFacts: [`${active.battingTeam} ${active.runs}/${active.wickets} (${active.overs})`],
      source: 'factual',
      askedAt,
    };
  }

  return {
    answer:
      "I can only answer questions backed by this match's stored ball-by-ball data. That detail isn't in the match record.",
    refusal: true,
    groundedFacts: [],
    source: 'factual',
    askedAt,
  };
}

export async function askTheMatch(
  question: string,
  matchTitle: string,
  venue: string,
  toss: string,
  scorecard: MatchScorecard,
  summaries: InningsSummaryRecord[]
): Promise<AskResponse> {
  const askedAt = new Date().toISOString();
  const context = buildGroundedContext(matchTitle, venue, toss, scorecard, summaries);

  // If no balls have been played in this cycle and question asks for stats, answer honestly right away
  if (
    scorecard.recentBalls.length === 0 &&
    !/(venue|where|toss|teams|match|overs per)/.test(question.toLowerCase())
  ) {
    return {
      answer: 'No balls have been bowled in this match cycle yet, so there are no live stats to report.',
      refusal: true,
      groundedFacts: ['0 deliveries recorded in current cycle'],
      source: 'factual',
      askedAt,
    };
  }

  const result = await runWithProviders({
    systemInstruction: `You are Krikbuzz Match Analyst. Answer the user's question STRICTLY from the JSON "matchData" provided.
Hard rules:
1. NEVER invent, estimate, or recall any stat, score, weather, crowd size, player age, career stat, historical record, or future prediction not explicitly present in matchData.
2. If matchData cannot answer the question (e.g. weather, pitch report, player career average, who will win, referee/umpire names, ticket prices, unrelated trivia), set refusal=true and politely state that the stored match data does not contain that information.
3. Keep answers concise (1–3 sentences), exact, and cite specific numbers from matchData only.
4. Put up to 3 short cited stat snippets in groundedFacts.
Return strictly JSON matching: {"answer": string, "refusal": boolean, "groundedFacts": string[]}.`,
    userPrompt: JSON.stringify({ question, matchData: context }),
    expectJson: true,
    jsonSchema: {
      type: 'object',
      properties: {
        answer: { type: 'string' },
        refusal: { type: 'boolean' },
        groundedFacts: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      required: ['answer', 'refusal', 'groundedFacts'],
    },
    timeoutMs: 8000,
    label: 'ask',
  });

  if (result) {
    try {
      const parsed = JSON.parse(extractJsonText(result.text)) as {
        answer: string;
        refusal: boolean;
        groundedFacts: string[];
      };

      // Anti-hallucination numeric guardrail: verify every number in the answer exists in matchData
      const allowedNumbers = collectAllowedNumbers(context);
      allowedNumbers.add('0');
      allowedNumbers.add('1');
      allowedNumbers.add('2');
      allowedNumbers.add('3');
      allowedNumbers.add('4');
      allowedNumbers.add('6');

      const answerNums = extractNumbersFromAnswer(parsed.answer ?? '');
      const ungrounded = answerNums.filter((num) => {
        const n = Number(num);
        return !allowedNumbers.has(num) && !allowedNumbers.has(String(n));
      });

      if (!parsed.refusal && ungrounded.length > 0) {
        const safe = deterministicFallbackAnswer(question, context);
        return {
          ...safe,
          groundedFacts:
            safe.groundedFacts.length > 0
              ? safe.groundedFacts
              : ['Numeric verifier guarded against unverified figures'],
        };
      }

      if (typeof parsed.answer === 'string' && parsed.answer.trim()) {
        return {
          answer: parsed.answer.trim(),
          refusal: Boolean(parsed.refusal),
          groundedFacts: Array.isArray(parsed.groundedFacts)
            ? parsed.groundedFacts.slice(0, 3).map((s) => String(s))
            : [],
          source: result.provider,
          askedAt,
        };
      }
    } catch {
      // Fall through to deterministic fallback
    }
  }

  return deterministicFallbackAnswer(question, context);
}

export async function generateInningsSummary(
  matchTitle: string,
  inningsCard: InningsScorecard
): Promise<{ headline: string; highlights: string[]; source: AiSource }> {
  const topBat = [...inningsCard.batters].sort((a, b) => b.runs - a.runs)[0];
  const topBowl = [...inningsCard.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
  const bigOver = [...inningsCard.overSummaries].sort((a, b) => b.runs - a.runs)[0];

  const fallbackHighlights = [
    topBat
      ? `${topBat.name} top-scored with ${topBat.runs} off ${topBat.balls} balls (${topBat.fours} fours, ${topBat.sixes} sixes).`
      : `${inningsCard.battingTeam} reached ${inningsCard.runs}/${inningsCard.wickets}.`,
    topBowl
      ? `${topBowl.name} led the attack with ${topBowl.wickets}/${topBowl.runs} in ${topBowl.overs} overs.`
      : `${inningsCard.bowlingTeam} conceded ${inningsCard.extras} extras.`,
    bigOver
      ? `Over ${bigOver.over} was the highest-scoring over with ${bigOver.runs} runs.`
      : `Team scored ${inningsCard.fours} fours and ${inningsCard.sixes} sixes in ${inningsCard.overs} overs.`,
  ];

  const fallback = {
    headline: `${inningsCard.battingTeam} posted ${inningsCard.runs}/${inningsCard.wickets} in ${inningsCard.overs} overs (RR ${inningsCard.runRate}).`,
    highlights: fallbackHighlights,
    source: 'factual' as const,
  };

  const result = await runWithProviders({
    systemInstruction:
      'Summarize this completed cricket innings using ONLY the numbers and names present in the JSON. Return strictly JSON: {"headline": string, "highlights": string[]} with a 1-sentence headline and exactly 3 concise highlights. Never invent facts.',
    userPrompt: JSON.stringify({ matchTitle, innings: inningsCard }),
    expectJson: true,
    jsonSchema: {
      type: 'object',
      properties: {
        headline: { type: 'string' },
        highlights: {
          type: 'array',
          items: { type: 'string' },
        },
      },
      required: ['headline', 'highlights'],
    },
    timeoutMs: 10_000,
    label: 'inningsSummary',
  });

  if (result) {
    try {
      const parsed = JSON.parse(extractJsonText(result.text)) as {
        headline?: string;
        highlights?: string[];
      };
      const highlights = Array.isArray(parsed.highlights)
        ? parsed.highlights.map((h) => String(h).trim()).filter(Boolean).slice(0, 3)
        : [];
      if (parsed.headline && highlights.length >= 3) {
        return { headline: parsed.headline.trim(), highlights, source: result.provider };
      }
    } catch {
      // Return fallback below
    }
  }

  return fallback;
}
