import { Pause, Play, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { ApiError, api } from '../lib/api';

interface AdminControlsProps {
  matchId: string;
  autoSimulate: boolean;
  token: string;
  onAutoChange: (auto: boolean) => void;
}

const OUTCOMES = ['0', '1', '2', '3', '4', '6', 'W', 'Wd', 'Nb'] as const;

export function AdminControls({
  matchId,
  autoSimulate,
  token,
  onAutoChange,
}: AdminControlsProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (payload: { action?: 'ball' | 'reset' | 'auto_on' | 'auto_off'; outcome?: string }) => {
    setError(null);
    setBusy(true);
    try {
      const res = await api.simulate(matchId, payload, token);
      if (typeof res.autoSimulate === 'boolean') {
        onAutoChange(res.autoSimulate);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Simulation failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Admin simulator controls"
      className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0E1E2B]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Admin match controls
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Trigger specific deliveries, toggle auto-play, or start a fresh match cycle (keeps seq increasing).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void run({ action: autoSimulate ? 'auto_off' : 'auto_on' })}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            {autoSimulate ? (
              <>
                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                Pause auto
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                Resume auto
              </>
            )}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run({ action: 'reset' })}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            New cycle
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {OUTCOMES.map((out) => (
          <button
            key={out}
            type="button"
            disabled={busy}
            onClick={() => void run({ action: 'ball', outcome: out })}
            className={`min-h-[38px] min-w-[44px] rounded-lg px-2.5 font-mono-num text-xs font-semibold transition-colors disabled:opacity-50 ${
              out === 'W'
                ? 'bg-[#C81E1E] text-white hover:bg-[#a91919]'
                : out === '6'
                  ? 'bg-[#0D7A4E] text-white hover:bg-[#0a633f]'
                  : out === '4'
                    ? 'bg-[#1D4ED8] text-white hover:bg-[#1e40af]'
                    : 'bg-slate-100 text-slate-900 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700'
            }`}
          >
            {out}
          </button>
        ))}
        <button
          type="button"
          disabled={busy}
          onClick={() => void run({ action: 'ball' })}
          className="min-h-[38px] rounded-lg bg-[#0B1E2D] px-3.5 text-xs font-semibold text-white hover:bg-[#132f45] dark:bg-slate-200 dark:text-slate-900"
        >
          Random ball
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-2 text-xs font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}
