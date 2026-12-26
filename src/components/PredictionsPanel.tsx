import { Lock, Trophy } from 'lucide-react';
import { useState } from 'react';
import type {
  LeaderboardEntry,
  MatchScorecard,
  PredictionBucket,
  PredictionRecord,
  PublicUser,
} from '../../shared/types';
import { ApiError, api } from '../lib/api';

interface PredictionsPanelProps {
  matchId: string;
  scorecard: MatchScorecard;
  user: PublicUser | null;
  token: string | null;
  leaderboard: LeaderboardEntry[];
  myPredictions: PredictionRecord[];
  onPredictionPlaced: (pred: PredictionRecord) => void;
  onRequireSignIn: () => void;
}

const BUCKETS: Array<{ value: PredictionBucket; label: string; hint: string }> = [
  { value: '0-5', label: '0–5 runs', hint: 'Tight over' },
  { value: '6-10', label: '6–10 runs', hint: 'Balanced over' },
  { value: '11+', label: '11+ runs', hint: 'Big over' },
];

export function PredictionsPanel({
  matchId,
  scorecard,
  user,
  token,
  leaderboard,
  myPredictions,
  onPredictionPlaced,
  onRequireSignIn,
}: PredictionsPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<PredictionBucket>('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const targetOver = scorecard.nextPredictableOver;
  const targetInnings = scorecard.currentInnings;
  const existingForTarget = myPredictions.find(
    (p) =>
      p.cycle === scorecard.cycle &&
      p.innings === targetInnings &&
      p.over === targetOver
  );

  const submit = async () => {
    setError(null);
    setSuccess(null);
    if (!user || !token) {
      onRequireSignIn();
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.placePrediction(
        matchId,
        { innings: targetInnings, over: targetOver, bucket: selectedBucket },
        token
      );
      onPredictionPlaced(res.prediction);
      setSuccess(`Locked in ${selectedBucket} runs for Over ${targetOver}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save prediction.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Prediction Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0E1E2B]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Predict Over {scorecard.canPredictNextOver ? targetOver : scorecard.currentOver}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Innings {targetInnings} · +10 pts exact bucket · +3 pts adjacent bucket · Locks at first ball
            </p>
          </div>
          {!scorecard.canPredictNextOver && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 dark:text-amber-400">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Final over in progress
            </span>
          )}
        </div>

        {!scorecard.canPredictNextOver ? (
          <p className="mt-4 text-sm text-slate-600 dark:text-slate-300">
            All overs in the current innings have started. Predictions reopen when the next innings or match cycle begins.
          </p>
        ) : existingForTarget ? (
          <div className="mt-4 rounded-lg bg-emerald-50 p-3.5 text-sm text-emerald-900 dark:bg-emerald-950/35 dark:text-emerald-200">
            Your prediction for <strong>Innings {targetInnings}, Over {targetOver}</strong> is locked at{' '}
            <strong className="font-mono-num">{existingForTarget.bucket} runs</strong>. Scored automatically when the over finishes.
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-3 gap-2.5" role="radiogroup" aria-label="Runs bucket prediction">
              {BUCKETS.map((b) => {
                const active = selectedBucket === b.value;
                return (
                  <button
                    key={b.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setSelectedBucket(b.value)}
                    className={`min-h-[60px] rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 ${
                      active
                        ? 'border-[#0D7A4E] bg-[#0D7A4E] text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200'
                    }`}
                  >
                    <div className="font-mono-num text-sm font-semibold">{b.label}</div>
                    <div
                      className={`mt-0.5 text-xs ${
                        active ? 'text-emerald-100' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {b.hint}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={submit}
                className="min-h-[44px] rounded-lg bg-[#0B1E2D] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#132f45] disabled:opacity-60 dark:bg-[#0D7A4E] dark:hover:bg-[#0a633f]"
              >
                {!user
                  ? 'Sign in to predict'
                  : submitting
                    ? 'Locking prediction...'
                    : `Lock ${selectedBucket} for Over ${targetOver}`}
              </button>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                One prediction per fan per over
              </span>
            </div>

            {error && (
              <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
                {error}
              </p>
            )}
            {success && (
              <p role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {success}
              </p>
            )}
          </div>
        )}
      </div>

      {/* My Recent Predictions */}
      {user && myPredictions.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0E1E2B]">
          <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Your picks</h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {myPredictions.slice(0, 6).map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="text-slate-700 dark:text-slate-200">
                  Inn {p.innings} · Over <strong className="font-mono-num">{p.over}</strong> · Pick{' '}
                  <strong className="font-mono-num">{p.bucket}</strong>
                </span>
                <span className="font-mono-num font-semibold">
                  {p.status === 'pending' ? (
                    <span className="text-slate-500 dark:text-slate-400">Pending</span>
                  ) : (
                    <span
                      className={
                        (p.points ?? 0) === 10
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : (p.points ?? 0) === 3
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {p.actualRuns}r ({p.actualBucket}) · +{p.points} pts
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Live Leaderboard */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0E1E2B]">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Trophy className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            Live leaderboard
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {leaderboard.length} fan{leaderboard.length === 1 ? '' : 's'}
          </span>
        </div>

        {leaderboard.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No predictions placed yet for this match. Be the first on the board!
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2.5 pl-4 pr-2 font-medium">#</th>
                  <th className="px-2 py-2.5 font-medium">Fan</th>
                  <th className="px-2 py-2.5 text-right font-medium">Exact</th>
                  <th className="px-2 py-2.5 text-right font-medium">Adj.</th>
                  <th className="py-2.5 pl-2 pr-4 text-right font-medium">Pts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {leaderboard.map((entry) => (
                  <tr
                    key={entry.userId}
                    className={
                      user?.id === entry.userId
                        ? 'bg-emerald-50/60 dark:bg-emerald-950/20'
                        : ''
                    }
                  >
                    <td className="py-2.5 pl-4 pr-2 font-mono-num text-slate-500 dark:text-slate-400">
                      {entry.rank}
                    </td>
                    <td className="px-2 py-2.5 font-medium text-slate-900 dark:text-white">
                      {entry.name}
                      {user?.id === entry.userId ? ' (You)' : ''}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {entry.exactHits}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {entry.adjacentHits}
                    </td>
                    <td className="py-2.5 pl-2 pr-4 text-right font-mono-num font-bold text-[#0D7A4E] dark:text-emerald-400">
                      {entry.points}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
