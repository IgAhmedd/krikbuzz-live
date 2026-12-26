import { Sparkles } from 'lucide-react';
import type { BallEvent, InningsSummaryRecord } from '../../shared/types';

interface BallFeedPanelProps {
  balls: BallEvent[];
  replayedSeqs: Set<number>;
  inningsSummaries: InningsSummaryRecord[];
  loading: boolean;
}

function outcomeStyle(ball: BallEvent): string {
  if (ball.isWicket) return 'bg-[#C81E1E] text-white';
  if (ball.runsOffBat === 6) return 'bg-[#0D7A4E] text-white';
  if (ball.runsOffBat === 4) return 'bg-[#1D4ED8] text-white';
  if (ball.extraType === 'wide' || ball.extraType === 'noball') {
    return 'bg-[#D97706] text-white';
  }
  if (ball.runsOffBat === 0) {
    return 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  }
  return 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900';
}

export function BallFeedPanel({
  balls,
  replayedSeqs,
  inningsSummaries,
  loading,
}: BallFeedPanelProps) {
  if (loading && balls.length === 0) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading ball-by-ball commentary">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="h-16 animate-pulse rounded-xl bg-slate-200/70 dark:bg-slate-800/70"
          />
        ))}
      </div>
    );
  }

  if (balls.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-[#0E1E2B]">
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
          Waiting for the opening delivery
        </p>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Deliveries and one-line commentary appear here in real time as each ball is bowled.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* AI Innings Summary highlights (G2) */}
      {inningsSummaries.length > 0 && (
        <div className="space-y-3">
          {inningsSummaries.map((sum) => (
            <article
              key={sum.id}
              className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-800 dark:text-emerald-300">
                <span className="font-semibold">
                  Innings {sum.innings} Summary · {sum.battingTeam} {sum.scoreText}
                </span>
                <span>
                  {sum.source === 'gemini' || sum.source === 'groq' || sum.source === 'openrouter'
                    ? `AI summary (${sum.source})`
                    : 'Match summary'}
                </span>
              </div>
              <p className="mt-1.5 text-sm font-medium text-slate-900 dark:text-white">
                {sum.headline}
              </p>
              <ul className="mt-2 space-y-1 text-xs text-slate-700 dark:text-slate-300">
                {sum.highlights.map((h, idx) => (
                  <li key={idx} className="flex gap-2">
                    <span className="font-mono-num font-semibold text-emerald-700 dark:text-emerald-400">
                      {idx + 1}.
                    </span>
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}

      {/* Ball-by-ball timeline */}
      <ol className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#0E1E2B]">
        {balls.map((ball) => {
          const isReplayed = replayedSeqs.has(ball.seq);
          const isEndOfOver = ball.isLegal && ball.ballInOver === 6;

          return (
            <li
              key={`${ball.matchId}-${ball.seq}`}
              className={`animate-ball-in px-4 py-3.5 transition-colors hover:bg-slate-50/80 dark:hover:bg-white/[0.03] ${
                ball.isWicket ? 'bg-red-50/50 dark:bg-red-950/15' : ''
              }`}
            >
              <div className="flex items-start gap-3.5">
                <div className="flex w-12 shrink-0 flex-col items-center pt-0.5">
                  <span className="font-mono-num text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {ball.overLabel}
                  </span>
                  <span
                    className={`mt-1.5 flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 font-display text-sm font-bold tabular-nums ${outcomeStyle(
                      ball
                    )}`}
                    aria-label={ball.isWicket ? 'Wicket' : `${ball.totalRuns} runs`}
                  >
                    {ball.shortLabel}
                  </span>
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                      {ball.bowler} to {ball.batter}
                      {(ball.commentarySource === 'gemini' ||
                        ball.commentarySource === 'groq' ||
                        ball.commentarySource === 'openrouter') && (
                        <Sparkles
                          className="ml-1.5 inline h-3 w-3 text-emerald-600 dark:text-emerald-400"
                          aria-label={`AI commentary (${ball.commentarySource})`}
                        />
                      )}
                    </span>
                    <span className="flex items-center gap-2 font-mono-num shrink-0">
                      {isReplayed && (
                        <span className="text-emerald-700 dark:text-emerald-400">Replayed</span>
                      )}
                      <span>#{ball.seq}</span>
                    </span>
                  </div>

                  <p className="mt-1 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
                    {ball.commentary}
                  </p>

                  {isEndOfOver && (
                    <div className="mt-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                      End of over {ball.over} · {ball.battingTeam}
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
