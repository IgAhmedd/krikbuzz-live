import { useState } from 'react';
import type { MatchScorecard } from '../../shared/types';

interface ScorecardPanelProps {
  scorecard: MatchScorecard;
}

export function ScorecardPanel({ scorecard }: ScorecardPanelProps) {
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(scorecard.currentInnings);

  const activeInn =
    scorecard.innings.find((i) => i.innings === selectedInnings) ?? scorecard.innings[0];

  if (!activeInn) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-[#0E1E2B] dark:text-slate-400">
        Scorecard will appear once the match begins.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Innings switcher */}
      {scorecard.innings.length > 1 && (
        <div
          className="inline-flex rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80"
          role="tablist"
          aria-label="Innings selector"
        >
          {scorecard.innings.map((inn) => (
            <button
              key={inn.innings}
              type="button"
              role="tab"
              aria-selected={activeInn.innings === inn.innings}
              onClick={() => setSelectedInnings(inn.innings)}
              className={`min-h-[38px] rounded-md px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                activeInn.innings === inn.innings
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
              }`}
            >
              {inn.battingTeam} · {inn.runs}/{inn.wickets} ({inn.overs})
            </button>
          ))}
        </div>
      )}

      {/* Batting Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0E1E2B]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {activeInn.battingTeam} Batting
          </h2>
          <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400">
            {activeInn.runs}/{activeInn.wickets} in {activeInn.overs} ov · Extras {activeInn.extras} · RR {activeInn.runRate.toFixed(2)}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-2 font-medium">Batter</th>
                <th className="px-2 py-2.5 text-right font-medium">R</th>
                <th className="px-2 py-2.5 text-right font-medium">B</th>
                <th className="hidden px-2 py-2.5 text-right font-medium sm:table-cell">4s</th>
                <th className="hidden px-2 py-2.5 text-right font-medium sm:table-cell">6s</th>
                <th className="py-2.5 pl-2 pr-4 text-right font-medium">SR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {activeInn.batters.map((b) => (
                <tr
                  key={b.name}
                  className={b.isStriker ? 'bg-emerald-50/40 dark:bg-emerald-950/15' : ''}
                >
                  <td className="py-2.5 pl-4 pr-2">
                    <div className="font-medium text-slate-900 dark:text-white">
                      {b.name}
                      {b.isStriker ? '*' : ''}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {b.isOut ? b.dismissal : b.isStriker || b.isNonStriker ? 'batting' : 'not out'}
                    </div>
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono-num font-semibold text-slate-900 dark:text-white">
                    {b.runs}
                  </td>
                  <td className="px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300">
                    {b.balls}
                  </td>
                  <td className="hidden px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300 sm:table-cell">
                    {b.fours}
                  </td>
                  <td className="hidden px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300 sm:table-cell">
                    {b.sixes}
                  </td>
                  <td className="py-2.5 pl-2 pr-4 text-right font-mono-num text-slate-600 dark:text-slate-300">
                    {b.strikeRate.toFixed(1)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Bowling Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0E1E2B]">
        <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            {activeInn.bowlingTeam} Bowling
          </h2>
        </div>

        {activeInn.bowlers.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
            No overs bowled yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="py-2.5 pl-4 pr-2 font-medium">Bowler</th>
                  <th className="px-2 py-2.5 text-right font-medium">O</th>
                  <th className="px-2 py-2.5 text-right font-medium">M</th>
                  <th className="px-2 py-2.5 text-right font-medium">R</th>
                  <th className="px-2 py-2.5 text-right font-medium">W</th>
                  <th className="py-2.5 pl-2 pr-4 text-right font-medium">Econ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {activeInn.bowlers.map((bw) => (
                  <tr
                    key={bw.name}
                    className={bw.isCurrent ? 'bg-slate-50 dark:bg-white/[0.03]' : ''}
                  >
                    <td className="py-2.5 pl-4 pr-2 font-medium text-slate-900 dark:text-white">
                      {bw.name}
                      {bw.isCurrent ? '*' : ''}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {bw.overs}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {bw.maidens}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {bw.runs}
                    </td>
                    <td className="px-2 py-2.5 text-right font-mono-num font-semibold text-slate-900 dark:text-white">
                      {bw.wickets}
                    </td>
                    <td className="py-2.5 pl-2 pr-4 text-right font-mono-num text-slate-600 dark:text-slate-300">
                      {bw.economy.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Over-by-over summary & Fall of Wickets */}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0E1E2B]">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Over breakdown</h3>
          {activeInn.overSummaries.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No overs completed yet.</p>
          ) : (
            <div className="mt-3 space-y-2.5">
              {activeInn.overSummaries.map((ov) => (
                <div key={ov.over} className="flex items-center gap-3 text-xs">
                  <span className="w-11 shrink-0 font-mono-num font-semibold text-slate-600 dark:text-slate-300">
                    Ov {ov.over}
                  </span>
                  <div className="flex-1 overflow-hidden rounded-full bg-slate-100 h-2.5 dark:bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        ov.wickets > 0 ? 'bg-[#C81E1E]' : ov.runs >= 11 ? 'bg-[#0D7A4E]' : 'bg-[#0B1E2D] dark:bg-sky-500'
                      }`}
                      style={{ width: `${Math.min(100, (ov.runs / 20) * 100)}%` }}
                    />
                  </div>
                  <span className="w-14 shrink-0 text-right font-mono-num text-slate-700 dark:text-slate-200">
                    {ov.runs}r{ov.wickets > 0 ? ` · ${ov.wickets}w` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0E1E2B]">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Fall of wickets</h3>
          {activeInn.fallOfWickets.length === 0 ? (
            <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No wickets lost yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-slate-100 text-xs dark:divide-slate-800">
              {activeInn.fallOfWickets.map((fow) => (
                <li key={fow.wicketNum} className="flex items-center justify-between gap-2 py-2">
                  <span className="text-slate-800 dark:text-slate-200">
                    <strong className="font-mono-num">{fow.score}-{fow.wicketNum}</strong> · {fow.batter}
                  </span>
                  <span className="font-mono-num text-slate-500 dark:text-slate-400">
                    {fow.overLabel} ov
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
