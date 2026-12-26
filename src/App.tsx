import {
  ClipboardList,
  Download,
  LogOut,
  MessageSquare,
  Moon,
  Radio,
  Sparkles,
  Sun,
  Trophy,
  WifiOff,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  InningsSummaryRecord,
  LeaderboardEntry,
  MatchScorecard,
  MatchSummary,
  PredictionRecord,
  PublicUser,
} from '../shared/types';
import { AdminControls } from './components/AdminControls';
import { AskPanel } from './components/AskPanel';
import { AuthModal } from './components/AuthModal';
import { BallFeedPanel } from './components/BallFeedPanel';
import { ChatPanel } from './components/ChatPanel';
import { PredictionsPanel } from './components/PredictionsPanel';
import { ScoreboardHero } from './components/ScoreboardHero';
import { ScorecardPanel } from './components/ScorecardPanel';
import { useMatchSocket } from './hooks/useMatchSocket';
import { useOnlineStatus, usePWAInstall } from './hooks/usePWAInstall';
import { api, loadOfflineScorecard, saveOfflineScorecard } from './lib/api';

type MainTab = 'feed' | 'scorecard' | 'predict';
type SideTab = 'chat' | 'ask';
type MobileTab = 'feed' | 'scorecard' | 'predict' | 'chat' | 'ask';

export default function App() {
  const isOnline = useOnlineStatus();
  const pwa = usePWAInstall();
  const [darkMode, setDarkMode] = useState(false);

  // Auth held strictly in JS/React memory (Bearer token never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  // Match catalog & selection
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState<string>('demo');
  const [activeMatch, setActiveMatch] = useState<MatchSummary | null>(null);
  const [scorecard, setScorecard] = useState<MatchScorecard | null>(null);
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [replayedSeqs, setReplayedSeqs] = useState<Set<number>>(new Set());
  const [inningsSummaries, setInningsSummaries] = useState<InningsSummaryRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offlineSavedAt, setOfflineSavedAt] = useState<string | null>(null);

  // Navigation tabs
  const [mainTab, setMainTab] = useState<MainTab>('feed');
  const [sideTab, setSideTab] = useState<SideTab>('chat');
  const [mobileTab, setMobileTab] = useState<MobileTab>('feed');

  // Wicket push notifications (bonus feature)
  const notificationSupported =
    typeof window !== 'undefined' && 'Notification' in window;
  const [wicketAlertsEnabled, setWicketAlertsEnabled] = useState(false);

  // Track last sequence number for reconnect replay
  const lastSeqRef = useRef<number>(0);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const loadMatchData = useCallback(
    async (matchId: string, currentToken: string | null) => {
      setLoading(true);
      setLoadError(null);
      setOfflineSavedAt(null);
      try {
        const [matchListRes, detailRes, ballsRes, lbRes, chatRes] = await Promise.all([
          api.matches(),
          api.matchDetail(matchId),
          api.ballsSince(matchId, 0),
          api.leaderboard(matchId),
          api.chatHistory(matchId),
        ]);

        setMatches(matchListRes.matches);
        setActiveMatch(detailRes.match);
        setScorecard(detailRes.scorecard);
        setInningsSummaries(detailRes.inningsSummaries);
        // Latest balls first in feed
        setBalls([...ballsRes.balls].reverse());
        setReplayedSeqs(new Set());
        lastSeqRef.current = detailRes.lastSeq;
        setLeaderboard(lbRes.leaderboard);
        setChatMessages(chatRes.messages);
        saveOfflineScorecard(matchId, detailRes.scorecard, detailRes.match);

        if (currentToken) {
          try {
            const mine = await api.myPredictions(matchId, currentToken);
            setMyPredictions(mine.predictions);
          } catch {
            setMyPredictions([]);
          }
        } else {
          setMyPredictions([]);
        }
      } catch {
        const cached = loadOfflineScorecard(matchId);
        if (cached) {
          setActiveMatch(cached.match);
          setScorecard(cached.scorecard);
          setBalls(cached.scorecard.recentBalls);
          setOfflineSavedAt(cached.savedAt);
        } else {
          setLoadError('Unable to load match data right now. Please retry.');
        }
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadMatchData(selectedMatchId, token);
  }, [selectedMatchId, token, loadMatchData]);

  // Real-time WebSocket handler callbacks
  const handleBall = useCallback(
    (ball: BallEvent, nextScorecard: MatchScorecard | undefined, replayed: boolean) => {
      setBalls((prev) => {
        if (prev.some((b) => b.seq === ball.seq)) return prev;
        return [ball, ...prev].slice(0, 120);
      });

      if (replayed) {
        setReplayedSeqs((prev) => {
          const next = new Set(prev);
          next.add(ball.seq);
          return next;
        });
      }

      if (nextScorecard) {
        setScorecard(nextScorecard);
        setActiveMatch((prev) => {
          if (!prev) return prev;
          const activeInn =
            nextScorecard.innings.find((i) => i.innings === nextScorecard.currentInnings) ??
            nextScorecard.innings[0];
          const updated: MatchSummary = {
            ...prev,
            lastSeq: nextScorecard.lastSeq,
            cycle: nextScorecard.cycle,
            status: nextScorecard.status,
            scoreLine: activeInn
              ? `${activeInn.battingTeam === prev.teamA ? prev.teamAShort : prev.teamBShort} ${activeInn.runs}/${activeInn.wickets}`
              : prev.scoreLine,
            oversLine: activeInn
              ? `${activeInn.overs} / ${prev.oversPerInnings} ov`
              : prev.oversLine,
          };
          saveOfflineScorecard(prev.id, nextScorecard, updated);
          return updated;
        });
        setMatches((prev) =>
          prev.map((m) => {
            if (m.id !== ball.matchId) return m;
            const activeInn =
              nextScorecard.innings.find((i) => i.innings === nextScorecard.currentInnings) ??
              nextScorecard.innings[0];
            return {
              ...m,
              lastSeq: nextScorecard.lastSeq,
              scoreLine: activeInn
                ? `${activeInn.battingTeam === m.teamA ? m.teamAShort : m.teamBShort} ${activeInn.runs}/${activeInn.wickets}`
                : m.scoreLine,
              oversLine: activeInn
                ? `${activeInn.overs} / ${m.oversPerInnings} ov`
                : m.oversLine,
            };
          })
        );
      }

      // Wicket push notification for live wickets
      if (
        !replayed &&
        ball.isWicket &&
        wicketAlertsEnabled &&
        notificationSupported &&
        Notification.permission === 'granted'
      ) {
        try {
          new Notification(`WICKET! ${ball.dismissedBatter ?? ball.batter}`, {
            body: `${ball.overLabel} — ${ball.commentary}`,
            icon: '/pwa-192x192.png',
            tag: `wicket-${ball.matchId}-${ball.seq}`,
          });
        } catch {
          // Ignore browser restriction errors
        }
      }
    },
    [wicketAlertsEnabled, notificationSupported]
  );

  const handleCommentary = useCallback(
    (seq: number, commentary: string, source: 'gemini' | 'groq' | 'openrouter' | 'factual') => {
      setBalls((prev) =>
        prev.map((b) =>
          b.seq === seq ? { ...b, commentary, commentarySource: source } : b
        )
      );
    },
    []
  );

  const handleChat = useCallback((msg: ChatMessage) => {
    setChatMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg].slice(-100);
    });
  }, []);

  const handleLeaderboard = useCallback(
    (entries: LeaderboardEntry[]) => {
      setLeaderboard(entries);
      if (token) {
        api
          .myPredictions(selectedMatchId, token)
          .then((res) => setMyPredictions(res.predictions))
          .catch(() => {});
      }
    },
    [selectedMatchId, token]
  );

  const handleInningsSummary = useCallback((summary: InningsSummaryRecord) => {
    setInningsSummaries((prev) => {
      if (prev.some((s) => s.innings === summary.innings && s.cycle === summary.cycle)) {
        return prev;
      }
      return [...prev, summary];
    });
  }, []);

  const handleMatchReset = useCallback((nextScorecard: MatchScorecard) => {
    setScorecard(nextScorecard);
    setBalls([]);
    setInningsSummaries([]);
    setReplayedSeqs(new Set());
  }, []);

  const { status: socketStatus, presenceCount, lastReplayedCount } = useMatchSocket(
    selectedMatchId,
    lastSeqRef,
    {
      onBall: handleBall,
      onCommentary: handleCommentary,
      onChat: handleChat,
      onLeaderboard: handleLeaderboard,
      onInningsSummary: handleInningsSummary,
      onMatchReset: handleMatchReset,
      onInitialSync: (sc) => {
        if (sc) setScorecard((prev) => prev ?? sc);
      },
    }
  );

  const toggleWicketAlerts = async () => {
    if (!notificationSupported) return;
    if (wicketAlertsEnabled) {
      setWicketAlertsEnabled(false);
      return;
    }
    if (Notification.permission === 'granted') {
      setWicketAlertsEnabled(true);
      return;
    }
    const perm = await Notification.requestPermission();
    setWicketAlertsEnabled(perm === 'granted');
  };

  const handleSignOut = () => {
    setToken(null);
    setUser(null);
    setMyPredictions([]);
  };

  const selectMainSection = (tab: MainTab) => {
    setMainTab(tab);
    setMobileTab(tab);
  };

  return (
    <div className="min-h-screen bg-[#F4F6F8] text-[#0F1C26] dark:bg-[#07111A] dark:text-[#EAF0F5]">
      {/* Top Bar Contract: strictly 3 single-line zones separated by gap-8 */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md dark:border-slate-800 dark:bg-[#0B1722]/95">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6">
          <a
            href="#top"
            className="font-display text-2xl font-extrabold tracking-tight text-[#0B1E2D] whitespace-nowrap shrink-0 dark:text-white"
          >
            Krikbuzz Live
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-6 text-sm font-medium text-slate-600 md:flex dark:text-slate-300"
          >
            <button
              type="button"
              onClick={() => selectMainSection('feed')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                mainTab === 'feed'
                  ? 'font-semibold text-[#0D7A4E] underline decoration-2 underline-offset-8 dark:text-emerald-400'
                  : ''
              }`}
            >
              Live Feed
            </button>
            <button
              type="button"
              onClick={() => selectMainSection('scorecard')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                mainTab === 'scorecard'
                  ? 'font-semibold text-[#0D7A4E] underline decoration-2 underline-offset-8 dark:text-emerald-400'
                  : ''
              }`}
            >
              Scorecard
            </button>
            <button
              type="button"
              onClick={() => selectMainSection('predict')}
              className={`whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white ${
                mainTab === 'predict'
                  ? 'font-semibold text-[#0D7A4E] underline decoration-2 underline-offset-8 dark:text-emerald-400'
                  : ''
              }`}
            >
              Predictions
            </button>
            <button
              type="button"
              onClick={() => {
                setSideTab('ask');
                setMobileTab('ask');
              }}
              className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-white"
            >
              Ask Match
            </button>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <span className="max-w-[110px] truncate">
                  {user.name}
                  {user.role === 'admin' ? ' · Admin' : ''}
                </span>
                <LogOut className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="min-h-[38px] rounded-lg bg-[#0B1E2D] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#132f45] whitespace-nowrap shrink-0 dark:bg-[#0D7A4E] dark:hover:bg-[#0a633f]"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <main id="top" className="mx-auto max-w-7xl px-4 pb-24 pt-4 sm:px-6 lg:pb-10">
        {/* Offline status notice */}
        {!isOnline && (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              You are offline. Showing cached scorecard
              {offlineSavedAt ? ` saved at ${new Date(offlineSavedAt).toLocaleTimeString()}` : ''}.
              Live updates will resume automatically when reconnected.
            </span>
          </div>
        )}

        {/* Workspace utility toolbar: match switcher + theme + PWA install */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Select live match"
          >
            {matches.map((m) => {
              const active = m.id === selectedMatchId;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedMatchId(m.id)}
                  className={`min-h-[40px] rounded-lg border px-3.5 text-left transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'border-[#0B1E2D] bg-[#0B1E2D] text-white dark:border-emerald-500 dark:bg-emerald-950/60 dark:text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-[#0E1E2B] dark:text-slate-300'
                  }`}
                >
                  <span className="text-xs font-semibold">{m.shortTitle}</span>
                  <span
                    className={`ml-2 font-mono-num text-xs ${
                      active ? 'text-emerald-300' : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {m.scoreLine}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            {!pwa.isInstalled && (pwa.isInstallable || pwa.isIOS) && (
              <button
                type="button"
                onClick={() => {
                  if (pwa.isInstallable) void pwa.install();
                  else setShowIOSGuide(true);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-800 dark:bg-[#0E1E2B] dark:text-slate-200"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Install app
              </button>
            )}
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark stadium theme'}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 dark:border-slate-800 dark:bg-[#0E1E2B] dark:text-slate-200"
            >
              {darkMode ? (
                <>
                  <Sun className="h-3.5 w-3.5" aria-hidden="true" />
                  Daylight
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5" aria-hidden="true" />
                  Night mode
                </>
              )}
            </button>
          </div>
        </div>

        {/* Loading or Error state */}
        {loadError ? (
          <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center dark:border-red-900 dark:bg-red-950/30">
            <p className="text-sm font-semibold text-red-900 dark:text-red-200">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadMatchData(selectedMatchId, token)}
              className="mt-4 min-h-[40px] rounded-lg bg-[#0B1E2D] px-4 text-xs font-semibold text-white"
            >
              Retry
            </button>
          </div>
        ) : !activeMatch || !scorecard ? (
          <div className="space-y-4" aria-busy="true">
            <div className="h-56 animate-pulse rounded-2xl bg-slate-200 dark:bg-slate-800" />
            <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
              <div className="h-96 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
              <div className="h-96 animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800" />
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Hero Broadcast Scoreboard */}
            <ScoreboardHero
              match={activeMatch}
              scorecard={scorecard}
              socketStatus={socketStatus}
              presenceCount={presenceCount}
              lastReplayedCount={lastReplayedCount}
              wicketAlertsEnabled={wicketAlertsEnabled}
              onToggleWicketAlerts={() => void toggleWicketAlerts()}
              notificationSupported={notificationSupported}
            />

            {/* Admin-only simulation controls */}
            {user?.role === 'admin' && token && (
              <AdminControls
                matchId={selectedMatchId}
                autoSimulate={activeMatch.autoSimulate}
                token={token}
                onAutoChange={(auto) =>
                  setActiveMatch((prev) => (prev ? { ...prev, autoSimulate: auto } : prev))
                }
              />
            )}

            {/* Desktop 2-column match centre */}
            <div className="hidden gap-6 lg:grid lg:grid-cols-[minmax(0,1.55fr)_minmax(340px,1fr)] lg:items-start">
              {/* Left primary zone */}
              <div className="space-y-4">
                <div
                  className="inline-flex rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80"
                  role="tablist"
                  aria-label="Match centre panels"
                >
                  {(
                    [
                      { id: 'feed', label: 'Ball-by-ball' },
                      { id: 'scorecard', label: 'Full scorecard' },
                      { id: 'predict', label: 'Predict & leaderboard' },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={mainTab === t.id}
                      onClick={() => setMainTab(t.id)}
                      className={`min-h-[38px] rounded-md px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        mainTab === t.id
                          ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {mainTab === 'feed' && (
                  <BallFeedPanel
                    balls={balls}
                    replayedSeqs={replayedSeqs}
                    inningsSummaries={inningsSummaries}
                    loading={loading}
                  />
                )}
                {mainTab === 'scorecard' && <ScorecardPanel scorecard={scorecard} />}
                {mainTab === 'predict' && (
                  <PredictionsPanel
                    matchId={selectedMatchId}
                    scorecard={scorecard}
                    user={user}
                    token={token}
                    leaderboard={leaderboard}
                    myPredictions={myPredictions}
                    onPredictionPlaced={(pred) =>
                      setMyPredictions((prev) => [pred, ...prev])
                    }
                    onRequireSignIn={() => setAuthModalOpen(true)}
                  />
                )}
              </div>

              {/* Right companion sticky zone: Fan Chat & Ask the Match */}
              <div className="sticky top-20 space-y-4">
                <div
                  className="inline-flex w-full rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80"
                  role="tablist"
                  aria-label="Community and match Q&A"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideTab === 'chat'}
                    onClick={() => setSideTab('chat')}
                    className={`min-h-[38px] flex-1 rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      sideTab === 'chat'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    Fan chat
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sideTab === 'ask'}
                    onClick={() => setSideTab('ask')}
                    className={`min-h-[38px] flex-1 rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                      sideTab === 'ask'
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    Ask the match
                  </button>
                </div>

                {sideTab === 'chat' ? (
                  <ChatPanel
                    matchId={selectedMatchId}
                    messages={chatMessages}
                    user={user}
                    token={token}
                    onMessageSent={handleChat}
                    onRequireSignIn={() => setAuthModalOpen(true)}
                  />
                ) : (
                  <AskPanel matchId={selectedMatchId} />
                )}
              </div>
            </div>

            {/* Mobile single-panel view controlled by bottom thumb-zone tab bar */}
            <div className="lg:hidden">
              {mobileTab === 'feed' && (
                <BallFeedPanel
                  balls={balls}
                  replayedSeqs={replayedSeqs}
                  inningsSummaries={inningsSummaries}
                  loading={loading}
                />
              )}
              {mobileTab === 'scorecard' && <ScorecardPanel scorecard={scorecard} />}
              {mobileTab === 'predict' && (
                <PredictionsPanel
                  matchId={selectedMatchId}
                  scorecard={scorecard}
                  user={user}
                  token={token}
                  leaderboard={leaderboard}
                  myPredictions={myPredictions}
                  onPredictionPlaced={(pred) =>
                    setMyPredictions((prev) => [pred, ...prev])
                  }
                  onRequireSignIn={() => setAuthModalOpen(true)}
                />
              )}
              {mobileTab === 'chat' && (
                <ChatPanel
                  matchId={selectedMatchId}
                  messages={chatMessages}
                  user={user}
                  token={token}
                  onMessageSent={handleChat}
                  onRequireSignIn={() => setAuthModalOpen(true)}
                />
              )}
              {mobileTab === 'ask' && <AskPanel matchId={selectedMatchId} />}
            </div>
          </div>
        )}
      </main>

      {/* Mobile Bottom Tab Bar (Thumb-zone ergonomic navigation) */}
      <nav
        aria-label="Mobile match sections"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 pb-safe backdrop-blur-md lg:hidden dark:border-slate-800 dark:bg-[#0B1722]/95"
      >
        <div className="grid h-15 grid-cols-5">
          {(
            [
              { id: 'feed', label: 'Feed', Icon: Radio },
              { id: 'scorecard', label: 'Score', Icon: ClipboardList },
              { id: 'predict', label: 'Predict', Icon: Trophy },
              { id: 'chat', label: 'Chat', Icon: MessageSquare },
              { id: 'ask', label: 'Ask', Icon: Sparkles },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = mobileTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setMobileTab(id)}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? 'text-[#0D7A4E] dark:text-emerald-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
                aria-current={active ? 'page' : undefined}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Auth Modal */}
      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(newToken, newUser) => {
          setToken(newToken);
          setUser(newUser);
        }}
      />

      {/* iOS Install Guide Modal */}
      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl dark:bg-[#0E1E2B]">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Install Krikbuzz Live on iOS
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
              Tap the <strong>Share</strong> icon in Safari, then choose{' '}
              <strong>Add to Home Screen</strong> for instant offline scorecard access.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="mt-4 min-h-[44px] w-full rounded-lg bg-[#0B1E2D] text-sm font-semibold text-white"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
