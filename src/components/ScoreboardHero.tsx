import { Bell, BellOff, Radio, RotateCcw, Users } from 'lucide-react';
import type { BallEvent, MatchScorecard, MatchSummary } from '../../shared/types';
import type { SocketStatus } from '../hooks/useMatchSocket';

interface ScoreboardHeroProps {
  match: MatchSummary;
  scorecard: MatchScorecard;
  socketStatus: SocketStatus;
  presenceCount: number;
  lastReplayedCount: number;
  wicketAlertsEnabled: boolean;
  onToggleWicketAlerts: () => void;
  notificationSupported: boolean;
}

function ballDiscClass(ball: BallEvent | string): string {
  const label = typeof ball === 'string' ? ball : ball.shortLabel;
  if (label === 'W') return 'bg-[#C81E1E] text-white border-[#C81E1E]';
  if (label === '6') return 'bg-[#0D7A4E] text-white border-[#0D7A4E]';
  if (label === '4') return 'bg-[#1D4ED8] text-white border-[#1D4ED8]';
  if (label.startsWith('Wd') || label.startsWith('Nb')) {
    return 'bg-[#B45309] text-white border-[#B45309]';
  }
  if (label === '0') return 'bg-white/10 text-slate-200 border-white/20';
  return 'bg-white/18 text-white border-white/25';
}

export function ScoreboardHero({
  match,
  scorecard,
  socketStatus,
  presenceCount,
  lastReplayedCount,
  wicketAlertsEnabled,
  onToggleWicketAlerts,
  notificationSupported,
}: ScoreboardHeroProps) {
  const activeInn =
    scorecard.innings.find((i) => i.innings === scorecard.currentInnings) ??
    scorecard.innings[scorecard.innings.length - 1];
  const firstInn = scorecard.innings.find((i) => i.innings === 1);

  const battingShort =
    activeInn?.battingTeam === match.teamA ? match.teamAShort : match.teamBShort;
  const bowlingShort =
    activeInn?.bowlingTeam === match.teamA ? match.teamAShort : match.teamBShort;

  const striker = activeInn?.batters.find((b) => b.isStriker);
  const nonStriker = activeInn?.batters.find((b) => b.isNonStriker);
  const currentBowler = activeInn?.bowlers.find((bw) => bw.isCurrent);

  const currentOverObj = activeInn?.overSummaries.find((o) => o.over === scorecard.currentOver);
  const thisOverBalls = currentOverObj?.balls ?? [];

  const lastBall = scorecard.recentBalls[0] ?? null;

  const connectionLabel =
    socketStatus === 'live'
      ? 'Live stream'
      : socketStatus === 'reconnecting'
        ? 'Reconnecting'
        : socketStatus === 'offline'
          ? 'Offline snapshot'
          : 'Connecting';

  return (
    <section
      aria-label="Live scoreboard"
      className="relative overflow-hidden rounded-2xl bg-[#0B1E2D] text-white shadow-lg"
    >
      {/* Stadium backdrop photograph with measured contrast scrim */}
      <img
        src={match.bannerUrl}
        alt={`${match.venue} stadium backdrop`}
        referrerPolicy="no-referrer"
        className="absolute inset-0 h-full w-full object-cover opacity-30"
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#071622]/95 via-[#0B1E2D]/88 to-[#0B1E2D]/94"
        aria-hidden="true"
      />

      <div className="relative z-10 p-5 sm:p-6">
        {/* Top quiet metadata row (zero pills — clean unboxed typography) */}
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 font-medium text-white">
              <span
                className={`h-2 w-2 rounded-full ${
                  socketStatus === 'live'
                    ? 'bg-[#EF4444]'
                    : socketStatus === 'reconnecting'
                      ? 'bg-[#F59E0B]'
                      : 'bg-slate-400'
                }`}
                aria-hidden="true"
              />
              {connectionLabel}
            </span>
            <span aria-hidden="true" className="text-slate-500">·</span>
            <span className="truncate">{match.series}</span>
            <span aria-hidden="true" className="hidden text-slate-500 sm:inline">·</span>
            <span className="hidden truncate sm:inline">{match.venue}</span>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <span className="inline-flex items-center gap-1.5 font-mono-num text-slate-200" title="Connected fans watching this match">
              <Users className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              {presenceCount}
            </span>
            <span className="font-mono-num text-slate-300">
              Seq {scorecard.lastSeq}
            </span>
            {notificationSupported && (
              <button
                type="button"
                onClick={onToggleWicketAlerts}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-white/10 px-2.5 text-xs font-medium text-white transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 whitespace-nowrap shrink-0"
                aria-pressed={wicketAlertsEnabled}
                aria-label={wicketAlertsEnabled ? 'Disable wicket alerts' : 'Enable wicket alerts'}
              >
                {wicketAlertsEnabled ? (
                  <>
                    <Bell className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
                    <span className="hidden sm:inline">Wicket alerts on</span>
                  </>
                ) : (
                  <>
                    <BellOff className="h-3.5 w-3.5 text-slate-300" aria-hidden="true" />
                    <span className="hidden sm:inline">Wicket alerts</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Replay catch-up toast strip (appears only right after reconnect replay) */}
        {lastReplayedCount > 0 && (
          <div className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-500/20 px-3 py-1.5 text-xs text-emerald-200">
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              Caught up seamlessly — replayed <strong className="font-mono-num">{lastReplayedCount}</strong> missed ball{lastReplayedCount === 1 ? '' : 's'} in order.
            </span>
          </div>
        )}

        {/* Dominant score focal anchor */}
        <div className="mt-4 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
                {match.teamAShort} <span className="text-slate-400 font-semibold">vs</span> {match.teamBShort}
              </h1>
              {scorecard.currentInnings === 2 && firstInn && (
                <span className="font-mono-num text-sm text-slate-300">
                  {match.teamAShort} {firstInn.runs}/{firstInn.wickets} ({firstInn.overs})
                </span>
              )}
            </div>

            <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
              <span className="font-display text-6xl font-extrabold leading-none tracking-tight text-white tabular-nums sm:text-7xl">
                {battingShort} {activeInn?.runs ?? 0}/{activeInn?.wickets ?? 0}
              </span>
              <span className="font-mono-num text-xl font-medium text-emerald-300 sm:text-2xl">
                {activeInn?.overs ?? '0.0'}
                <span className="text-base text-slate-400"> / {scorecard.oversPerInnings} ov</span>
              </span>
            </div>

            <p className="mt-2 text-sm text-slate-200">
              {scorecard.resultText ? (
                <span className="font-semibold text-emerald-300">{scorecard.resultText}</span>
              ) : scorecard.requiredRuns !== null && scorecard.requiredBalls !== null && scorecard.target !== null ? (
                <>
                  <strong className="text-white">{battingShort}</strong> need{' '}
                  <span className="font-mono-num font-semibold text-white">{scorecard.requiredRuns}</span> runs off{' '}
                  <span className="font-mono-num font-semibold text-white">{scorecard.requiredBalls}</span> balls
                  <span className="text-slate-400"> · Target {scorecard.target}</span>
                </>
              ) : (
                <span>
                  {match.toss}
                  {scorecard.cycle > 1 ? ` · Live Cycle ${scorecard.cycle}` : ''}
                </span>
              )}
            </p>
          </div>

          {/* Right metrics + last ball highlight */}
          <div className="flex flex-wrap items-center gap-6 border-t border-white/10 pt-4 lg:border-t-0 lg:pt-0 lg:text-right">
            <div>
              <div className="text-xs text-slate-400">Run rate</div>
              <div className="font-mono-num text-2xl font-semibold text-white">
                {(activeInn?.runRate ?? 0).toFixed(2)}
              </div>
            </div>
            {scorecard.requiredRunRate !== null && scorecard.status === 'live' && (
              <div>
                <div className="text-xs text-slate-400">Req. rate</div>
                <div className="font-mono-num text-2xl font-semibold text-amber-300">
                  {scorecard.requiredRunRate.toFixed(2)}
                </div>
              </div>
            )}
            <div>
              <div className="text-xs text-slate-400">Partnership</div>
              <div className="font-mono-num text-2xl font-semibold text-white">
                {scorecard.partnershipRuns}
                <span className="text-sm font-normal text-slate-400"> ({scorecard.partnershipBalls})</span>
              </div>
            </div>
            {lastBall && (
              <div className="flex items-center gap-3">
                <div
                  className={`flex h-12 w-12 items-center justify-center rounded-full border font-display text-xl font-bold tabular-nums ${ballDiscClass(
                    lastBall
                  )}`}
                  aria-label={`Latest ball: ${lastBall.shortLabel}`}
                >
                  {lastBall.shortLabel}
                </div>
                <div className="text-left">
                  <div className="text-xs text-slate-400">Last ball</div>
                  <div className="font-mono-num text-sm font-medium text-white">
                    {lastBall.overLabel}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Crease & This Over hairline bar */}
        <div className="mt-5 grid gap-4 border-t border-white/12 pt-4 md:grid-cols-[1fr_auto] md:items-center">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            {striker && (
              <div className="flex items-baseline gap-2">
                <span className="font-semibold text-white">{striker.name}*</span>
                <span className="font-mono-num text-emerald-300">
                  {striker.runs} <span className="text-xs text-slate-400">({striker.balls})</span>
                </span>
              </div>
            )}
            {nonStriker && (
              <div className="flex items-baseline gap-2 text-slate-300">
                <span>{nonStriker.name}</span>
                <span className="font-mono-num">
                  {nonStriker.runs} <span className="text-xs text-slate-400">({nonStriker.balls})</span>
                </span>
              </div>
            )}
            {currentBowler && (
              <div className="flex items-baseline gap-2 text-slate-300">
                <span className="text-xs text-slate-400">{bowlingShort} Bowl</span>
                <span className="font-medium text-white">{currentBowler.name}</span>
                <span className="font-mono-num text-slate-200">
                  {currentBowler.wickets}/{currentBowler.runs}{' '}
                  <span className="text-xs text-slate-400">({currentBowler.overs})</span>
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-400 whitespace-nowrap">
              Over {scorecard.currentOver}
            </span>
            <div className="flex items-center gap-1.5" aria-label={`Deliveries in over ${scorecard.currentOver}`}>
              {thisOverBalls.length === 0 ? (
                <span className="inline-flex items-center gap-1 text-xs text-slate-400">
                  <Radio className="h-3 w-3" aria-hidden="true" />
                  Awaiting first ball
                </span>
              ) : (
                thisOverBalls.map((lbl, idx) => (
                  <span
                    key={`${scorecard.currentOver}-${idx}`}
                    className={`flex h-7 min-w-7 items-center justify-center rounded-full border px-1.5 font-mono-num text-xs font-semibold ${ballDiscClass(
                      lbl
                    )}`}
                  >
                    {lbl}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
