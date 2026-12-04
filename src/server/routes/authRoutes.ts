import { Router, type Request } from 'express';
import { appConfig } from '../config.ts';
import {
  authenticateCredentials,
  buildSessionCookieHeader,
  changeUserPassword,
  claimInitialAdmin,
  getAuthStatus,
  revokeOtherUserSessions,
  revokeSession,
  SESSION_TTL_SECONDS,
} from '../services/authService.ts';
import { isTrustedMutationOrigin } from '../middleware/authMiddleware.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const authRouter = Router();

// Lightweight in-memory rate limiter for failed sign-in / setup attempts (15 attempts / 15 min per IP)
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 15;
const failedAuthAttempts = new Map<string, { count: number; resetAt: number }>();

function getClientKey(req: Request): string {
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  return forwarded || req.ip || 'unknown';
}

function isRateLimited(req: Request): boolean {
  const key = getClientKey(req);
  const entry = failedAuthAttempts.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    failedAuthAttempts.delete(key);
    return false;
  }
  return entry.count >= RATE_LIMIT_MAX_FAILURES;
}

function recordFailedAttempt(req: Request): void {
  const key = getClientKey(req);
  const now = Date.now();
  const entry = failedAuthAttempts.get(key);
  if (!entry || now > entry.resetAt) {
    failedAuthAttempts.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearFailedAttempts(req: Request): void {
  failedAuthAttempts.delete(getClientKey(req));
}

/**
 * GET /api/auth/me
 * Returns current auth mode, first-run setup status, and active user (if signed in).
 */
authRouter.get('/me', (req, res) => {
  res.json(getAuthStatus(req.authUser || null));
});

/**
 * POST /api/auth/setup
 * One-time atomic initial admin creation when AUTH_ENABLED=true and no users exist yet.
 */
authRouter.post('/setup', (req, res) => {
  if (!isTrustedMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  if (isRateLimited(req)) {
    res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
    return;
  }

  try {
    const { username, password } = (req.body || {}) as {
      username?: unknown;
      password?: unknown;
    };
    const { user, rawToken } = claimInitialAdmin(username, password);
    clearFailedAttempts(req);
    res.setHeader('Set-Cookie', buildSessionCookieHeader(req, rawToken, SESSION_TTL_SECONDS));
    res.status(201).json({ user });
  } catch (err: any) {
    recordFailedAttempt(req);
    const status = Number(err?.statusCode) || 400;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to create admin account.') });
  }
});

/**
 * POST /api/auth/login
 * Verifies username + password and sets a 30-day HttpOnly session cookie.
 */
authRouter.post('/login', (req, res) => {
  if (!appConfig.authEnabled) {
    res.status(400).json({ error: 'Authentication is not enabled on this server.' });
    return;
  }
  if (!isTrustedMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  if (isRateLimited(req)) {
    res.status(429).json({ error: 'Too many failed login attempts. Please try again later.' });
    return;
  }

  const { username, password } = (req.body || {}) as {
    username?: unknown;
    password?: unknown;
  };
  const authResult = authenticateCredentials(username, password);
  if (!authResult) {
    recordFailedAttempt(req);
    res.status(401).json({ error: 'Invalid username or password.' });
    return;
  }

  clearFailedAttempts(req);
  res.setHeader('Set-Cookie', buildSessionCookieHeader(req, authResult.rawToken, SESSION_TTL_SECONDS));
  res.json({ user: authResult.user });
});

/**
 * POST /api/auth/logout
 * Revokes the current session token and clears the HttpOnly cookie.
 */
authRouter.post('/logout', (req, res) => {
  if (!isTrustedMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  revokeSession(req.authSessionToken);
  res.setHeader('Set-Cookie', buildSessionCookieHeader(req, '', 0));
  res.json({ ok: true });
});

/**
 * POST /api/auth/change-password
 * Updates the signed-in user's password and signs out all other devices.
 */
authRouter.post('/change-password', (req, res) => {
  if (!appConfig.authEnabled) {
    res.status(400).json({ error: 'Authentication is not enabled on this server.' });
    return;
  }
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    return;
  }
  if (!isTrustedMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  try {
    const { currentPassword, newPassword } = (req.body || {}) as {
      currentPassword?: unknown;
      newPassword?: unknown;
    };
    const result = changeUserPassword(
      req.authUser.id,
      currentPassword,
      newPassword,
      req.authSessionToken
    );
    res.json({ ok: true, ...result });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 400;
    res.status(status).json({ error: getErrorMessage(err, 'Failed to update password.') });
  }
});

/**
 * POST /api/auth/logout-all
 * Revokes all other active sessions for the signed-in user while keeping the current session.
 */
authRouter.post('/logout-all', (req, res) => {
  if (!appConfig.authEnabled) {
    res.status(400).json({ error: 'Authentication is not enabled on this server.' });
    return;
  }
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
    return;
  }
  if (!isTrustedMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }
  const revokedCount = revokeOtherUserSessions(req.authUser.id, req.authSessionToken);
  res.json({ ok: true, revokedCount });
});
