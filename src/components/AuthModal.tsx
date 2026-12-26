import { X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import type { PublicUser } from '../../shared/types';
import { ApiError, api } from '../lib/api';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (token: string, user: PublicUser) => void;
}

type Mode = 'login' | 'signup' | 'admin';

export function AuthModal({ open, onClose, onAuthenticated }: AuthModalProps) {
  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passcode, setPasscode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canClaimAdmin, setCanClaimAdmin] = useState(false);
  const [needsPasscode, setNeedsPasscode] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    api
      .bootstrapStatus()
      .then((res) => {
        setCanClaimAdmin(!res.adminExists || res.envPasscodeConfigured);
        setNeedsPasscode(res.envPasscodeConfigured);
      })
      .catch(() => setCanClaimAdmin(false));
  }, [open]);

  if (!open) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      let res: { token: string; user: PublicUser };
      if (mode === 'login') {
        res = await api.login({ email: email.trim(), password });
      } else if (mode === 'signup') {
        res = await api.signup({ name: name.trim(), email: email.trim(), password });
      } else {
        res = await api.claimAdmin({
          name: name.trim(),
          email: email.trim(),
          password,
          passcode: needsPasscode ? passcode : undefined,
        });
      }
      onAuthenticated(res.token, res.user);
      setPassword('');
      setPasscode('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-[#0E1E2B]">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="auth-modal-title" className="text-lg font-bold text-slate-900 dark:text-white">
              {mode === 'login'
                ? 'Sign in to Krikbuzz Live'
                : mode === 'signup'
                  ? 'Create fan account'
                  : 'Admin setup'}
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {mode === 'admin'
                ? needsPasscode
                  ? 'Enter the server admin passcode to authorize an admin account.'
                  : 'One-time setup to claim the first admin account for match controls.'
                : 'Predict overs, climb the leaderboard, and join live moderated chat.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Mode switch */}
        <div className="mt-4 flex rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`min-h-[36px] flex-1 rounded-md text-xs font-semibold transition-colors ${
              mode === 'login'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
            className={`min-h-[36px] flex-1 rounded-md text-xs font-semibold transition-colors ${
              mode === 'signup'
                ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Sign up
          </button>
          {canClaimAdmin && (
            <button
              type="button"
              onClick={() => {
                setMode('admin');
                setError(null);
              }}
              className={`min-h-[36px] flex-1 rounded-md text-xs font-semibold transition-colors ${
                mode === 'admin'
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0B1E2D] dark:text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              Admin
            </button>
          )}
        </div>

        <form onSubmit={submit} className="mt-4 space-y-3.5">
          {mode !== 'login' && (
            <div>
              <label
                htmlFor="auth-name"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Display name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Virat Fan"
                className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0D7A4E] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-email"
              className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Email address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0D7A4E] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={mode === 'admin' ? 8 : mode === 'signup' ? 6 : 1}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'admin' ? '8+ characters' : '6+ characters'}
              className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0D7A4E] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
          </div>

          {mode === 'admin' && needsPasscode && (
            <div>
              <label
                htmlFor="auth-passcode"
                className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                Server admin passcode
              </label>
              <input
                id="auth-passcode"
                type="password"
                required
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter admin passcode"
                className="min-h-[44px] w-full rounded-lg border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:border-[#0D7A4E] focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs font-medium text-red-700 dark:text-red-400">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="min-h-[46px] w-full rounded-lg bg-[#0B1E2D] text-sm font-semibold text-white transition-colors hover:bg-[#132f45] disabled:opacity-60 dark:bg-[#0D7A4E] dark:hover:bg-[#0a633f]"
          >
            {busy
              ? 'Please wait...'
              : mode === 'login'
                ? 'Sign in'
                : mode === 'signup'
                  ? 'Create account'
                  : 'Claim admin role'}
          </button>
        </form>
      </div>
    </div>
  );
}
