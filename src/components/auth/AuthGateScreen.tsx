import React, { useState } from 'react';
import { AlertTriangle, Eye, EyeOff, Loader2, Lock, ShieldCheck } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { AuthUser } from '../../shared/apiTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface AuthGateScreenProps {
  needsSetup: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

/**
 * Full-screen Sign In / First-Run Admin Setup gate rendered when `AUTH_ENABLED=true`
 * and the visitor does not yet have a valid HttpOnly session cookie.
 */
export const AuthGateScreen: React.FC<AuthGateScreenProps> = ({
  needsSetup,
  onAuthenticated,
}) => {
  const [username, setUsername] = useState(needsSetup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedUser = username.trim();
    if (!trimmedUser) {
      setError('Please enter a username.');
      return;
    }
    if (!password) {
      setError('Please enter a password.');
      return;
    }
    if (needsSetup) {
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const res = needsSetup
        ? await api.setupInitialAdmin({ username: trimmedUser, password })
        : await api.login({ username: trimmedUser, password });
      onAuthenticated(res.user);
    } catch (err: unknown) {
      setError(getErrorMessage(err) || (needsSetup ? 'Failed to create admin account.' : 'Sign in failed.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full bg-zinc-950 text-zinc-100 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-zinc-900/95 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 pt-6 pb-4 border-b border-zinc-800/80 flex items-center gap-3">
          <img
            src="/android-chrome-192x192-dark.png"
            alt=""
            aria-hidden="true"
            className="w-9 h-9 rounded-xl object-contain shrink-0"
          />
          <div className="min-w-0">
            <h1 className="text-base font-display font-bold tracking-tight text-zinc-100">
              {needsSetup ? 'Create Admin Account' : 'Sign in to Couchy'}
            </h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              {needsSetup
                ? 'One-time setup to protect this Couchy instance.'
                : 'Enter your credentials to access this workspace.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          {error && (
            <div className="px-3 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label htmlFor="auth-username" className="block text-[11px] font-medium text-zinc-300 mb-1.5">
              Username
            </label>
            <input
              id="auth-username"
              type="text"
              autoComplete="username"
              autoFocus
              disabled={isSubmitting}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-sm text-zinc-100 placeholder:text-zinc-500"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-[11px] font-medium text-zinc-300 mb-1.5">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete={needsSetup ? 'new-password' : 'current-password'}
                disabled={isSubmitting}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsSetup ? 'At least 8 characters' : 'Enter password'}
                className="w-full pl-3 pr-9 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-sm text-zinc-100 placeholder:text-zinc-500"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-200 p-0.5 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {needsSetup && (
            <div>
              <label
                htmlFor="auth-confirm-password"
                className="block text-[11px] font-medium text-zinc-300 mb-1.5"
              >
                Confirm Password
              </label>
              <input
                id="auth-confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                disabled={isSubmitting}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-sm text-zinc-100 placeholder:text-zinc-500"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium transition-colors cursor-pointer"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : needsSetup ? (
              <ShieldCheck className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
            <span>
              {isSubmitting
                ? needsSetup
                  ? 'Creating Account…'
                  : 'Signing In…'
                : needsSetup
                ? 'Create Admin & Enter'
                : 'Sign In'}
            </span>
          </button>

          <p className="text-[11px] text-zinc-500 text-center pt-1">
            Sessions stay signed in for 30 days on this browser.
          </p>
        </form>
      </div>
    </div>
  );
};
