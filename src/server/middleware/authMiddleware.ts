import type { NextFunction, Request, Response } from 'express';
import { appConfig } from '../config.ts';
import {
  parseSessionCookieToken,
  resolveSessionUser,
} from '../services/authService.ts';
import type { AuthUser, AuthUserRole } from '../../shared/apiTypes.ts';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthUser | null;
      authSessionToken?: string | null;
    }
  }
}

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function getExpectedHost(req: Request): string {
  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (forwardedHost) return forwardedHost;
  return String(req.headers.host || '').trim().toLowerCase();
}

/**
 * Guards cookie-authenticated mutations against cross-site requests by verifying either:
 * 1) `Origin` matches `X-Forwarded-Host` / `Host` (and rejecting immediately if `Origin` mismatches), or
 * 2) a custom `X-Requested-With` header is present when no `Origin` header was sent.
 */
export function isTrustedMutationOrigin(req: Request): boolean {
  const originHeader = String(req.headers.origin || '').trim();
  const expectedHost = getExpectedHost(req);

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      return Boolean(expectedHost) && originHost === expectedHost;
    } catch {
      return false;
    }
  }

  // Fallback for same-origin fetch clients / tests that omit Origin: require custom header or Referer host match
  const xRequestedWith = String(req.headers['x-requested-with'] || '').trim();
  if (xRequestedWith) return true;

  const refererHeader = String(req.headers.referer || '').trim();
  if (refererHeader) {
    try {
      return Boolean(expectedHost) && new URL(refererHeader).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  return false;
}

/**
 * Resolves the `couchy_session` HttpOnly cookie (when `AUTH_ENABLED=true`) and attaches `req.authUser`.
 */
export function attachAuthSession(req: Request, _res: Response, next: NextFunction): void {
  if (!appConfig.authEnabled) {
    req.authUser = null;
    req.authSessionToken = null;
    next();
    return;
  }

  const rawToken = parseSessionCookieToken(req);
  req.authSessionToken = rawToken;
  req.authUser = rawToken ? resolveSessionUser(rawToken) : null;
  next();
}

/**
 * Enforces authentication and same-origin mutation protection across `/api/*` when `AUTH_ENABLED=true`.
 * Allows `GET /api/health` through so Docker healthchecks receive a minimal `{ status: "ok" }` response.
 */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!appConfig.authEnabled) {
    next();
    return;
  }

  // Docker healthcheck stays reachable; systemRoutes returns a minimal unauthenticated payload
  if (req.method === 'GET' && req.path === '/health') {
    next();
    return;
  }

  if (!req.authUser) {
    res.status(401).json({
      error: 'Authentication required',
      code: 'AUTH_REQUIRED',
    });
    return;
  }

  if (MUTATION_METHODS.has(req.method) && !isTrustedMutationOrigin(req)) {
    res.status(403).json({
      error: 'Cross-origin request blocked.',
      code: 'ORIGIN_MISMATCH',
    });
    return;
  }

  next();
}

/**
 * Reusable role guard prepared for future multi-user role expansion (`admin` / `editor` / `viewer`).
 */
export function requireRole(...allowedRoles: AuthUserRole[]) {
  const allowed = new Set<AuthUserRole>(allowedRoles);
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!appConfig.authEnabled) {
      next();
      return;
    }
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required', code: 'AUTH_REQUIRED' });
      return;
    }
    if (!allowed.has(req.authUser.role)) {
      res.status(403).json({ error: 'Insufficient permissions for this action.', code: 'FORBIDDEN' });
      return;
    }
    next();
  };
}
