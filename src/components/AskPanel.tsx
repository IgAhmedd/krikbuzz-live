import { ArrowUp, Mic, MicOff, ShieldCheck } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { AskResponse } from '../../shared/types';
import { ApiError, api } from '../lib/api';

interface AskPanelProps {
  matchId: string;
}

interface QAItem {
  id: string;
  question: string;
  response: AskResponse;
}

const SUGGESTIONS = [
  'Who is the top scorer?',
  'Who is the best bowler so far?',
  'What is the current score and run rate?',
  'What is the weather forecast tomorrow?',
];

type SpeechRecCtor = new () => {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

export function AskPanel({ matchId }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [items, setItems] = useState<QAItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const recRef = useRef<InstanceType<SpeechRecCtor> | null>(null);

  useEffect(() => {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecCtor;
      webkitSpeechRecognition?: SpeechRecCtor;
    };
    setVoiceSupported(Boolean(win.SpeechRecognition || win.webkitSpeechRecognition));
    return () => {
      recRef.current?.stop();
    };
  }, []);

  const ask = async (raw: string) => {
    const q = raw.trim();
    if (!q || loading) return;
    setError(null);
    setLoading(true);
    try {
      const response = await api.askMatch(matchId, q);
      setItems((prev) => [{ id: `${Date.now()}`, question: q, response }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to query match data.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  const toggleVoice = () => {
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecCtor;
      webkitSpeechRecognition?: SpeechRecCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) return;

    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript ?? '';
      if (transcript.trim()) {
        setQuestion(transcript.trim());
        void ask(transcript.trim());
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    setListening(true);
    rec.start();
  };

  return (
    <div className="flex h-[520px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0E1E2B]">
      <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Ask the match</h2>
          <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Grounded only
          </span>
        </div>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          Answers come strictly from stored ball data. Refuses unknown questions.
        </p>
      </div>

      {/* Quick question prompts */}
      <div className="flex gap-1.5 overflow-x-auto border-b border-slate-100 px-3 py-2.5 dark:border-slate-800/80">
        {SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            disabled={loading}
            onClick={() => void ask(s)}
            className="min-h-[34px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-700 transition-colors hover:border-[#0D7A4E] hover:text-[#0D7A4E] whitespace-nowrap shrink-0 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
          >
            {s}
          </button>
        ))}
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {loading && (
          <div className="rounded-xl bg-slate-100 p-3.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            Checking stored match scorecard...
          </div>
        )}

        {items.length === 0 && !loading ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              Ask any stat about this match
            </p>
            <p className="mt-1 max-w-[260px] text-xs text-slate-500 dark:text-slate-400">
              Try asking for the top scorer, best bowler, run rate, or test our guardrail with a weather question.
            </p>
          </div>
        ) : (
          items.map((item) => (
            <article
              key={item.id}
              className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60"
            >
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                {item.question}
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-900 dark:text-slate-100">
                {item.response.answer}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span>
                  {item.response.refusal ? 'Refused — not in match data' : 'Verified from match data'}
                </span>
                {item.response.groundedFacts.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-num">
                      {item.response.groundedFacts.join(' · ')}
                    </span>
                  </>
                )}
              </div>
            </article>
          ))
        )}
      </div>

      <div className="border-t border-slate-200 p-3 dark:border-slate-800">
        {error && (
          <p role="alert" className="mb-2 text-xs font-medium text-red-700 dark:text-red-400">
            {error}
          </p>
        )}
        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <label htmlFor="ask-match-input" className="sr-only">
            Ask a question about the match
          </label>
          <input
            id="ask-match-input"
            type="text"
            maxLength={280}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={listening ? 'Listening...' : 'Ask about runs, wickets, overs...'}
            className="min-h-[44px] flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0D7A4E] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:placeholder:text-slate-500"
          />
          {voiceSupported && (
            <button
              type="button"
              onClick={toggleVoice}
              aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
              aria-pressed={listening}
              className={`flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border transition-colors ${
                listening
                  ? 'border-[#C81E1E] bg-[#C81E1E] text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
            </button>
          )}
          <button
            type="submit"
            disabled={loading || question.trim().length < 2}
            aria-label="Submit question"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-[#0B1E2D] text-white transition-colors hover:bg-[#132f45] disabled:opacity-50 dark:bg-[#0D7A4E] dark:hover:bg-[#0a633f]"
          >
            <ArrowUp className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </div>
  );
}
