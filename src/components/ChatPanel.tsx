import { AlertCircle, Send } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import type { ChatMessage, PublicUser } from '../../shared/types';
import { ApiError, api } from '../lib/api';

interface ChatPanelProps {
  matchId: string;
  messages: ChatMessage[];
  user: PublicUser | null;
  token: string | null;
  onMessageSent: (msg: ChatMessage) => void;
  onRequireSignIn: () => void;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function ChatPanel({
  matchId,
  messages,
  user,
  token,
  onMessageSent,
  onRequireSignIn,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ title: string; detail?: string; status?: number } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!user || !token) {
      onRequireSignIn();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    try {
      const res = await api.sendChat(matchId, trimmed, token);
      onMessageSent(res.message);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          setError({
            title: 'Blocked by moderation',
            detail: err.reason || 'Keep fan chat respectful and free of abuse.',
            status: 422,
          });
        } else if (err.status === 429) {
          setError({
            title: 'Slow down a moment',
            detail: err.message,
            status: 429,
          });
        } else {
          setError({ title: err.message, status: err.status });
        }
      } else {
        setError({ title: 'Could not send message. Check your connection.' });
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-[520px] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0E1E2B]">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Fan chat</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Moderated live · 5 msgs / 10 sec limit
          </p>
        </div>
        <span className="font-mono-num text-xs text-slate-500 dark:text-slate-400">
          {messages.length}
        </span>
      </div>

      <div
        className="flex-1 space-y-3 overflow-y-auto px-4 py-3"
        aria-live="polite"
        aria-label="Live fan chat messages"
      >
        {messages.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
              No messages yet
            </p>
            <p className="mt-1 max-w-[240px] text-xs text-slate-500 dark:text-slate-400">
              Cheer your team or call the next boundary. Messages are screened automatically.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            const mine = user?.id === msg.userId;
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
              >
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    {msg.userName}
                    {msg.userRole === 'admin' ? ' · Admin' : ''}
                  </span>
                  <span className="font-mono-num">{formatTime(msg.createdAt)}</span>
                </div>
                <div
                  className={`mt-1 max-w-[88%] rounded-2xl px-3.5 py-2 text-sm leading-snug ${
                    mine
                      ? 'rounded-tr-sm bg-[#0B1E2D] text-white dark:bg-[#0D7A4E]'
                      : 'rounded-tl-sm bg-slate-100 text-slate-800 dark:bg-slate-800/90 dark:text-slate-100'
                  }`}
                >
                  {msg.text}
                </div>
              </div>
            );
          })
        )}
        <div ref={endRef} />
      </div>

      <div className="border-t border-slate-200 p-3 dark:border-slate-800">
        {error && (
          <div
            role="alert"
            className={`mb-2.5 flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${
              error.status === 422
                ? 'bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300'
                : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
            }`}
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <div>
              <strong className="font-semibold">{error.title}</strong>
              {error.detail && <div className="mt-0.5">{error.detail}</div>}
            </div>
          </div>
        )}

        {!user ? (
          <button
            type="button"
            onClick={onRequireSignIn}
            className="min-h-[44px] w-full rounded-lg bg-[#0B1E2D] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#132f45] dark:bg-[#0D7A4E] dark:hover:bg-[#0a633f]"
          >
            Sign in to join fan chat
          </button>
        ) : (
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <label htmlFor="fan-chat-input" className="sr-only">
              Chat message
            </label>
            <input
              id="fan-chat-input"
              type="text"
              maxLength={320}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Write a message..."
              className="min-h-[44px] flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0D7A4E] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:placeholder:text-slate-500"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              aria-label="Send message"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-[#0D7A4E] text-white transition-colors hover:bg-[#0a633f] disabled:opacity-50"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
