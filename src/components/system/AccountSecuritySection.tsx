import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  LogOut,
  ShieldCheck,
  User,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { AuthUser } from '../../shared/apiTypes.ts';
import type { AppToastMessage } from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface AccountSecuritySectionProps {
  authUser: AuthUser;
  envAdminManaged: boolean;
  onLogout: () => Promise<void>;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

/**
 * Account & Session management tab inside System (rendered only when `AUTH_ENABLED=true`).
 */
export const AccountSecuritySection: React.FC<AccountSecuritySectionProps> = ({
  authUser,
  envAdminManaged,
  onLogout,
  onPushToast,
}) => {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isUpdating, setIsUpdating] = useState(false);
  const [isRevokingOthers, setIsRevokingOthers] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!currentPassword) {
      setError('Enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }

    setIsUpdating(true);
    try {
      const res = await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      const msg =
        res.revokedOtherSessions > 0
          ? `Password updated and signed out ${res.revokedOtherSessions} other session(s).`
          : 'Password updated successfully.';
      setSuccessMsg(msg);
      onPushToast?.('Account password updated', 'success');
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to update password.'));
    } finally {
      setIsUpdating(false);
    }
  };

  const handleLogoutOthers = async () => {
    setError(null);
    setSuccessMsg(null);
    setIsRevokingOthers(true);
    try {
      const res = await api.logoutOtherSessions();
      const msg =
        res.revokedCount > 0
          ? `Signed out ${res.revokedCount} other browser session(s).`
          : 'No other active sessions found.';
      setSuccessMsg(msg);
      onPushToast?.(msg, 'info');
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to sign out other sessions.'));
    } finally {
      setIsRevokingOthers(false);
    }
  };

  const handleSignOut = async () => {
    setIsSigningOut(true);
    try {
      await onLogout();
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Signed-in Account Summary */}
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
            <User className="w-5 h-5 text-indigo-300" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-display font-semibold text-zinc-100">
                {authUser.username}
              </h3>
              <span className="px-2 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/35 text-[10px] font-mono uppercase text-indigo-300">
                {authUser.role}
              </span>
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Authenticated via 30-day HttpOnly session cookie.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isRevokingOthers}
            onClick={() => void handleLogoutOthers()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {isRevokingOthers ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5 text-zinc-400" />
            )}
            <span>Sign Out Other Devices</span>
          </button>
          <button
            type="button"
            disabled={isSigningOut}
            onClick={() => void handleSignOut()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/35 hover:bg-rose-500/25 text-rose-200 text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {isSigningOut ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <LogOut className="w-3.5 h-3.5" />
            )}
            <span>Sign Out</span>
          </button>
        </div>
      </section>

      {/* Change Password Card */}
      <section className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-4 h-4 text-indigo-400" />
          <div>
            <h3 className="text-sm font-display font-semibold text-zinc-100">Change Password</h3>
            <p className="text-[11px] text-zinc-400">
              Updating your password immediately signs out any other active browser sessions.
            </p>
          </div>
        </div>

        {envAdminManaged && (
          <div className="px-3.5 py-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 flex items-start gap-2 text-[11px]">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              <code className="font-mono text-amber-100">AUTH_ADMIN_PASSWORD</code> is currently set
              in your <code className="font-mono text-amber-100">.env</code> file. Remove it from{' '}
              <code className="font-mono text-amber-100">.env</code> if you want password changes
              made here to persist across server restarts.
            </span>
          </div>
        )}

        {error && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="px-3.5 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        <form onSubmit={handleChangePassword} className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Current Password</label>
            <input
              type="password"
              autoComplete="current-password"
              disabled={isUpdating}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">New Password</label>
            <input
              type="password"
              autoComplete="new-password"
              disabled={isUpdating}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="At least 8 characters"
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
            />
          </div>
          <div>
            <label className="block text-[11px] text-zinc-400 mb-1">Confirm New Password</label>
            <input
              type="password"
              autoComplete="new-password"
              disabled={isUpdating}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100"
            />
          </div>
          <div className="md:col-span-3 flex justify-end pt-1">
            <button
              type="submit"
              disabled={isUpdating}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
            >
              {isUpdating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <KeyRound className="w-3.5 h-3.5" />
              )}
              <span>{isUpdating ? 'Updating…' : 'Update Password'}</span>
            </button>
          </div>
        </form>
      </section>
    </div>
  );
};
