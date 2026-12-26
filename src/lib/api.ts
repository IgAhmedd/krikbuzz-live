import type {
  AskResponse,
  BallEvent,
  ChatMessage,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchScorecard,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
} from '../../shared/types';

export class ApiError extends Error {
  status: number;
  reason?: string;
  constructor(message: string, status: number, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed (${res.status})`;
    throw new ApiError(
      errMsg,
      res.status,
      typeof data.reason === 'string' ? data.reason : undefined
    );
  }
  return data as T;
}

export const api = {
  health: () => request<{ status: string; pubsub?: string; connectedFans?: number }>('/api/health'),

  bootstrapStatus: () =>
    request<{ adminExists: boolean; envPasscodeConfigured: boolean }>('/api/auth/bootstrap-status'),

  signup: (payload: { name: string; email: string; password: string }) =>
    request<{ token: string; user: PublicUser }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: PublicUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  claimAdmin: (payload: { name: string; email: string; password: string; passcode?: string }) =>
    request<{ token: string; user: PublicUser }>('/api/auth/claim-admin', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: (token: string) => request<{ user: PublicUser }>('/api/auth/me', {}, token),

  matches: () => request<{ matches: MatchSummary[] }>('/api/matches'),

  matchDetail: (matchId: string) =>
    request<{
      match: MatchSummary;
      scorecard: MatchScorecard;
      lastSeq: number;
      inningsSummaries: InningsSummaryRecord[];
      viewerCount: number;
    }>(`/api/matches/${encodeURIComponent(matchId)}`),

  ballsSince: (matchId: string, since: number) =>
    request<{ balls: BallEvent[]; lastSeq: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${Math.max(0, Math.floor(since))}`
    ),

  leaderboard: (matchId: string) =>
    request<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`
    ),

  myPredictions: (matchId: string, token: string) =>
    request<{ predictions: PredictionRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
      {},
      token
    ),

  placePrediction: (
    matchId: string,
    payload: { innings: 1 | 2; over: number; bucket: PredictionBucket },
    token: string
  ) =>
    request<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    ),

  chatHistory: (matchId: string) =>
    request<{ messages: ChatMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat?limit=60`
    ),

  sendChat: (matchId: string, text: string, token: string) =>
    request<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        body: JSON.stringify({ text }),
      },
      token
    ),

  askMatch: (matchId: string, question: string) =>
    request<AskResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  simulate: (
    matchId: string,
    payload: { action?: 'ball' | 'reset' | 'auto_on' | 'auto_off'; outcome?: string },
    token: string
  ) =>
    request<{ ok: boolean; ball?: BallEvent; scorecard: MatchScorecard; autoSimulate?: boolean }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      token
    ),
};

// Offline scorecard cache snapshot (non-sensitive public match state only)
const SCORECARD_CACHE_PREFIX = 'krikbuzz_scorecard_v1_';

export function saveOfflineScorecard(matchId: string, scorecard: MatchScorecard, match: MatchSummary): void {
  try {
    localStorage.setItem(
      SCORECARD_CACHE_PREFIX + matchId,
      JSON.stringify({ scorecard, match, savedAt: new Date().toISOString() })
    );
  } catch {
    // Ignore storage quota failures
  }
}

export function loadOfflineScorecard(
  matchId: string
): { scorecard: MatchScorecard; match: MatchSummary; savedAt: string } | null {
  try {
    const raw = localStorage.getItem(SCORECARD_CACHE_PREFIX + matchId);
    if (!raw) return null;
    return JSON.parse(raw) as { scorecard: MatchScorecard; match: MatchSummary; savedAt: string };
  } catch {
    return null;
  }
}
