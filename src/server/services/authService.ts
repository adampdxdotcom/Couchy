import crypto from 'crypto';
import type { Request } from 'express';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import { logger } from '../logger.ts';
import type { AuthStatusResponse, AuthUser, AuthUserRole } from '../../shared/apiTypes.ts';

export const SESSION_COOKIE_NAME = 'couchy_session';
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_SECONDS = SESSION_TTL_DAYS * 24 * 60 * 60;
export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;
const USERNAME_REGEX = /^[a-zA-Z0-9._-]{2,32}$/;

// Precomputed dummy scrypt hash so unknown usernames take the same verification time as real accounts
const DUMMY_PASSWORD_HASH = hashPassword('couchy-timing-normalization-placeholder');

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: string;
  created_at: string;
}

interface SessionLookupRow {
  session_id: number;
  expires_at: string;
  last_seen_at: string;
  user_id: number;
  username: string;
  role: string;
  created_at: string;
}

function normalizeRole(raw: string): AuthUserRole {
  if (raw === 'editor' || raw === 'viewer') return raw;
  return 'admin';
}

function toAuthUser(row: {
  id: number;
  username: string;
  role: string;
  created_at: string;
}): AuthUser {
  return {
    id: row.id,
    username: row.username,
    role: normalizeRole(row.role),
    createdAt: row.created_at,
  };
}

/**
 * Hashes a plaintext password using Node's built-in scrypt with a unique 16-byte random salt.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

/**
 * Verifies a plaintext password against a stored scrypt hash using constant-time comparison.
 */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function validateUsername(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!USERNAME_REGEX.test(trimmed)) {
    throw new Error(
      'Username must be 2–32 characters and use only letters, numbers, dots, hyphens, or underscores.'
    );
  }
  return trimmed;
}

export function validatePassword(raw: unknown): string {
  const pwd = String(raw ?? '');
  if (pwd.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
  if (pwd.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`);
  }
  return pwd;
}

export function countUsers(): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number };
  return Number(row?.c || 0);
}

/**
 * Synchronizes an optional `AUTH_ADMIN_USERNAME` + `AUTH_ADMIN_PASSWORD` bootstrap account
 * when `AUTH_ENABLED=true`. Never logs plaintext credentials.
 */
export function syncEnvAdminBootstrap(): void {
  if (!appConfig.authEnabled || !appConfig.authAdminPassword) {
    return;
  }
  const username = validateUsername(appConfig.authAdminUsername || 'admin');
  const password = validatePassword(appConfig.authAdminPassword);
  const existing = db
    .prepare('SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?')
    .get(username) as UserRow | undefined;

  if (existing) {
    if (!verifyPassword(password, existing.password_hash) || existing.role !== 'admin') {
      db.prepare(
        `UPDATE users SET password_hash = ?, role = 'admin', updated_at = datetime('now') WHERE id = ?`
      ).run(hashPassword(password), existing.id);
      logger.info('Auth', `Synchronized admin account "${username}" from environment configuration.`);
    }
    return;
  }

  db.prepare(
    `INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')`
  ).run(username, hashPassword(password));
  logger.info('Auth', `Bootstrapped initial admin account "${username}" from environment configuration.`);
}

export function getAuthStatus(currentUser: AuthUser | null): AuthStatusResponse {
  const authEnabled = Boolean(appConfig.authEnabled);
  const envAdminManaged = Boolean(authEnabled && appConfig.authAdminPassword);
  const needsSetup = authEnabled && !envAdminManaged && countUsers() === 0;
  return {
    authEnabled,
    needsSetup,
    envAdminManaged,
    user: authEnabled ? currentUser : null,
  };
}

function createSessionForUser(userId: number): { rawToken: string; expiresAt: string } {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  db.prepare(
    `INSERT INTO user_sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)`
  ).run(userId, tokenHash, expiresAt);
  return { rawToken, expiresAt };
}

/**
 * Atomically claims the one-time initial admin account when `AUTH_ENABLED=true` and no users exist.
 * Locks itself immediately once any user row exists or when `AUTH_ADMIN_PASSWORD` is configured.
 */
export function claimInitialAdmin(
  rawUsername: unknown,
  rawPassword: unknown
): { user: AuthUser; rawToken: string } {
  if (!appConfig.authEnabled) {
    throw Object.assign(new Error('Authentication is not enabled on this server.'), {
      statusCode: 400,
    });
  }
  if (appConfig.authAdminPassword) {
    throw Object.assign(
      new Error('Initial admin account is managed via AUTH_ADMIN_PASSWORD in .env.'),
      { statusCode: 409 }
    );
  }

  const username = validateUsername(rawUsername);
  const password = validatePassword(rawPassword);
  const passwordHash = hashPassword(password);

  const tx = db.transaction(() => {
    if (countUsers() > 0) {
      throw Object.assign(new Error('Admin account has already been initialized.'), {
        statusCode: 409,
      });
    }
    const info = db
      .prepare(`INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')`)
      .run(username, passwordHash);
    const created = db
      .prepare('SELECT id, username, role, created_at FROM users WHERE id = ?')
      .get(Number(info.lastInsertRowid)) as {
      id: number;
      username: string;
      role: string;
      created_at: string;
    };
    const { rawToken } = createSessionForUser(created.id);
    return { user: toAuthUser(created), rawToken };
  });

  return tx();
}

/**
 * Authenticates username + password and mints a 30-day session token.
 */
export function authenticateCredentials(
  rawUsername: unknown,
  rawPassword: unknown
): { user: AuthUser; rawToken: string } | null {
  const username = String(rawUsername ?? '').trim();
  const password = String(rawPassword ?? '');
  if (!username || !password) return null;

  const row = db
    .prepare('SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?')
    .get(username) as UserRow | undefined;

  if (!row) {
    // Normalize verification time so invalid usernames don't short-circuit faster
    verifyPassword(password, DUMMY_PASSWORD_HASH);
    return null;
  }

  if (!verifyPassword(password, row.password_hash)) {
    return null;
  }

  const { rawToken } = createSessionForUser(row.id);
  return { user: toAuthUser(row), rawToken };
}

/**
 * Resolves a valid, unexpired session cookie token to its AuthUser.
 */
export function resolveSessionUser(rawToken: string | null | undefined): AuthUser | null {
  if (!rawToken || !appConfig.authEnabled) return null;
  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, s.last_seen_at,
              u.id AS user_id, u.username, u.role, u.created_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?
       LIMIT 1`
    )
    .get(tokenHash) as SessionLookupRow | undefined;

  if (!row) return null;

  const expiresMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    db.prepare('DELETE FROM user_sessions WHERE id = ?').run(row.session_id);
    return null;
  }

  // Throttle last_seen_at updates to at most once per hour to avoid SQLite write noise on thumbnail requests
  const lastSeenMs = Date.parse(row.last_seen_at);
  if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs > 60 * 60 * 1000) {
    db.prepare(`UPDATE user_sessions SET last_seen_at = datetime('now') WHERE id = ?`).run(
      row.session_id
    );
  }

  return toAuthUser({
    id: row.user_id,
    username: row.username,
    role: row.role,
    created_at: row.created_at,
  });
}

export function revokeSession(rawToken: string | null | undefined): void {
  if (!rawToken) return;
  db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(hashSessionToken(rawToken));
}

export function revokeOtherUserSessions(userId: number, currentRawToken?: string | null): number {
  if (currentRawToken) {
    const info = db
      .prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?')
      .run(userId, hashSessionToken(currentRawToken));
    return info.changes;
  }
  const info = db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
  return info.changes;
}

/**
 * Verifies the user's current password, updates their scrypt hash, and invalidates all other active sessions.
 */
export function changeUserPassword(
  userId: number,
  currentPassword: unknown,
  newPassword: unknown,
  currentRawToken?: string | null
): { revokedOtherSessions: number } {
  const row = db
    .prepare('SELECT id, password_hash FROM users WHERE id = ?')
    .get(userId) as { id: number; password_hash: string } | undefined;
  if (!row) {
    throw Object.assign(new Error('Account not found.'), { statusCode: 404 });
  }
  if (!verifyPassword(String(currentPassword ?? ''), row.password_hash)) {
    throw Object.assign(new Error('Current password is incorrect.'), { statusCode: 401 });
  }
  const validatedNext = validatePassword(newPassword);
  db.prepare(
    `UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`
  ).run(hashPassword(validatedNext), userId);
  const revokedOtherSessions = revokeOtherUserSessions(userId, currentRawToken);
  return { revokedOtherSessions };
}

export function parseSessionCookieToken(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  const pairs = header.split(';');
  for (const part of pairs) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === SESSION_COOKIE_NAME) {
      const value = part.slice(eqIdx + 1).trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwardedProto === 'https';
}

/**
 * Formats the HttpOnly session cookie header.
 * Uses `Secure; SameSite=None; Partitioned` over HTTPS (works for both TLS reverse proxies
 * and embedded preview iframes), and `SameSite=Lax` over plain LAN HTTP so non-TLS Docker hosts work.
 */
export function buildSessionCookieHeader(
  req: Request,
  rawToken: string,
  maxAgeSeconds: number = SESSION_TTL_SECONDS
): string {
  const encoded = encodeURIComponent(rawToken);
  const parts = [`${SESSION_COOKIE_NAME}=${encoded}`, 'Path=/', 'HttpOnly', `Max-Age=${maxAgeSeconds}`];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}
