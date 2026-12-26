import { useEffect, useRef, useState } from 'react';
import type {
  AiSource,
  BallEvent,
  ChatMessage,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchScorecard,
} from '../../shared/types';

export type SocketStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface SocketHandlers {
  onBall: (ball: BallEvent, scorecard: MatchScorecard | undefined, replayed: boolean) => void;
  onCommentary: (seq: number, commentary: string, source: AiSource) => void;
  onChat: (msg: ChatMessage) => void;
  onLeaderboard: (entries: LeaderboardEntry[]) => void;
  onInningsSummary: (summary: InningsSummaryRecord) => void;
  onMatchReset: (scorecard: MatchScorecard) => void;
  onInitialSync?: (scorecard: MatchScorecard | null, lastSeq: number) => void;
}

export function useMatchSocket(
  matchId: string,
  initialSinceRef: React.MutableRefObject<number>,
  handlers: SocketHandlers
) {
  const [status, setStatus] = useState<SocketStatus>('connecting');
  const [presenceCount, setPresenceCount] = useState<number>(1);
  const [lastReplayedCount, setLastReplayedCount] = useState<number>(0);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    let closed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let ws: WebSocket | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        setStatus('offline');
        retryTimer = setTimeout(connect, 3000);
        return;
      }

      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = Math.max(0, initialSinceRef.current);
      const url = `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;

      try {
        ws = new WebSocket(url);
      } catch {
        setStatus('reconnecting');
        attempt += 1;
        retryTimer = setTimeout(connect, Math.min(8000, 800 * attempt));
        return;
      }

      ws.onopen = () => {
        if (closed) {
          ws?.close();
          return;
        }
        attempt = 0;
        setStatus('live');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          const type = msg.type;

          if (type === 'connected') {
            if (typeof msg.presenceCount === 'number') {
              setPresenceCount(Math.max(1, msg.presenceCount));
            }
            if (typeof msg.replayingCount === 'number' && msg.replayingCount > 0) {
              setLastReplayedCount(msg.replayingCount);
              setTimeout(() => setLastReplayedCount(0), 5000);
            }
            const lastSeq = typeof msg.lastSeq === 'number' ? msg.lastSeq : 0;
            if (lastSeq > initialSinceRef.current && !msg.replayingCount) {
              initialSinceRef.current = lastSeq;
            }
            handlersRef.current.onInitialSync?.(
              (msg.scorecard as MatchScorecard | undefined) ?? null,
              lastSeq
            );
          } else if (type === 'ball' && msg.ball) {
            const ball = msg.ball as BallEvent;
            if (ball.seq > initialSinceRef.current) {
              initialSinceRef.current = ball.seq;
            }
            handlersRef.current.onBall(
              ball,
              msg.scorecard as MatchScorecard | undefined,
              Boolean(msg.replayed)
            );
          } else if (type === 'commentary' && typeof msg.seq === 'number' && typeof msg.commentary === 'string') {
            const src = msg.commentarySource;
            const safeSource: AiSource =
              src === 'gemini' || src === 'groq' || src === 'openrouter' ? src : 'factual';
            handlersRef.current.onCommentary(msg.seq, msg.commentary, safeSource);
          } else if (type === 'chat' && msg.message) {
            handlersRef.current.onChat(msg.message as ChatMessage);
          } else if (type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
            handlersRef.current.onLeaderboard(msg.leaderboard as LeaderboardEntry[]);
          } else if (type === 'innings_summary' && msg.summary) {
            handlersRef.current.onInningsSummary(msg.summary as InningsSummaryRecord);
          } else if (type === 'match_reset' && msg.scorecard) {
            handlersRef.current.onMatchReset(msg.scorecard as MatchScorecard);
          } else if (type === 'presence' && typeof msg.count === 'number') {
            setPresenceCount(Math.max(1, msg.count));
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setStatus(typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'reconnecting');
        attempt += 1;
        const delay = Math.min(6000, 500 * Math.pow(1.4, attempt));
        retryTimer = setTimeout(connect, delay);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const handleOnline = () => {
      if (!ws || ws.readyState === WebSocket.CLOSED) {
        if (retryTimer) clearTimeout(retryTimer);
        connect();
      }
    };
    const handleOffline = () => {
      setStatus('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      ws?.close();
    };
  }, [matchId, initialSinceRef]);

  return { status, presenceCount, lastReplayedCount };
}
