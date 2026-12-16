import { Router } from 'express';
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
import { createAuthRateLimiter } from '../utils/authRateLimiter.ts';
import { getErrorMessage, getErrorStatus } from '../utils/httpError.ts';

export const authRouter = Router();

// Bounded, self-cleaning rate limiter for failed sign-in / setup attempts (15 attempts / 15 min per client IP)
export const authRateLimiter = createAuthRateLimiter();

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
  if (authRateLimiter.isRateLimited(req)) {
    res.status(429).json({ error: 'Too many attempts. Please try again in a few minutes.' });
    return;
  }

  try {
    const { username, password } = (req.body || {}) as {
      username?: unknown;
      password?: unknown;
    };
    const { user, rawToken } = claimInitialAdmin(username, password);
    authRateLimiter.clearFailedAttempts(req);
    res.setHeader('Set-Cookie', buildSessionCookieHeader(req, rawToken, SESSION_TTL_SECONDS));
    res.status(201).json({ user });
  } catch (err: unknown) {
    authRateLimiter.recordFailedAttempt(req);
    const status = getErrorStatus(err) || 400;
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
  if (authRateLimiter.isRateLimited(req)) {
    res.status(429).json({ error: 'Too many failed login attempts. Please try again later.' });
    return;
  }

  const { username, password } = (req.body || {}) as {
    username?: unknown;
    password?: unknown;
  };
  const authResult = authenticateCredentials(username, password);
  if (!authResult) {
    authRateLimiter.recordFailedAttempt(req);
    res.status(401).json({ error: 'Invalid username or password.' });
    return;
  }

  authRateLimiter.clearFailedAttempts(req);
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
  } catch (err: unknown) {
    const status = getErrorStatus(err) || 400;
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
