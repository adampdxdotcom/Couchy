import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'http';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let server: http.Server;
let baseUrl = '';
let appConfig: typeof import('../src/server/config.ts').appConfig;
let syncEnvAdminBootstrap: typeof import('../src/server/services/authService.ts').syncEnvAdminBootstrap;
let SESSION_COOKIE_NAME: string;
let SESSION_TTL_SECONDS: number;

const originalAuthConfig = {
  authEnabled: false,
  authAdminUsername: '',
  authAdminPassword: '',
};

function extractCookiePair(res: Response): string {
  const setCookie = res.headers.get('set-cookie') || '';
  return setCookie.split(';')[0] || '';
}

before(async () => {
  ctx = await initTempDb('couchy-auth-test');
  ({ appConfig } = await import('../src/server/config.ts'));
  const authService = await import('../src/server/services/authService.ts');
  syncEnvAdminBootstrap = authService.syncEnvAdminBootstrap;
  SESSION_COOKIE_NAME = authService.SESSION_COOKIE_NAME;
  SESSION_TTL_SECONDS = authService.SESSION_TTL_SECONDS;

  const { attachAuthSession, requireAuth } = await import('../src/server/middleware/authMiddleware.ts');
  const { authRouter } = await import('../src/server/routes/authRoutes.ts');
  const { systemRouter } = await import('../src/server/routes/systemRoutes.ts');

  originalAuthConfig.authEnabled = appConfig.authEnabled;
  originalAuthConfig.authAdminUsername = appConfig.authAdminUsername;
  originalAuthConfig.authAdminPassword = appConfig.authAdminPassword;

  appConfig.authEnabled = false;
  appConfig.authAdminUsername = '';
  appConfig.authAdminPassword = '';

  const app = express();
  app.use(express.json());
  app.use('/api', attachAuthSession);
  app.use('/api/auth', authRouter);
  app.use('/api', requireAuth);
  app.use('/api', systemRouter);
  app.get('/api/protected-ping', (req, res) => {
    res.json({ ok: true, user: req.authUser?.username ?? null });
  });
  app.post('/api/protected-mutate', (req, res) => {
    res.json({ ok: true, user: req.authUser?.username ?? null });
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  if (appConfig) {
    appConfig.authEnabled = originalAuthConfig.authEnabled;
    appConfig.authAdminUsername = originalAuthConfig.authAdminUsername;
    appConfig.authAdminPassword = originalAuthConfig.authAdminPassword;
  }
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  ctx?.cleanup();
});

describe('opt-in authentication flow', () => {
  it('allows full access and full /api/health payload when AUTH_ENABLED=false', async () => {
    appConfig.authEnabled = false;

    const meRes = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(meRes.status, 200);
    const me = await meRes.json();
    assert.equal(me.authEnabled, false);
    assert.equal(me.needsSetup, false);
    assert.equal(me.user, null);

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.authEnabled, false);
    assert.ok(health.counts && typeof health.counts.images === 'number');
    assert.ok(health.config && health.config.authEnabled === false);

    const pingRes = await fetch(`${baseUrl}/api/protected-ping`);
    assert.equal(pingRes.status, 200);
  });

  it('enforces setup, minimal /api/health, 30-day HttpOnly cookie, origin checks, password changes, and non-destructive toggle', async () => {
    appConfig.authEnabled = true;

    // 1. Before any user exists, /api/auth/me reports needsSetup and /api/health is minimal
    const preMe = await (await fetch(`${baseUrl}/api/auth/me`)).json();
    assert.equal(preMe.authEnabled, true);
    assert.equal(preMe.needsSetup, true);
    assert.equal(preMe.user, null);

    const minHealth = await (await fetch(`${baseUrl}/api/health`)).json();
    assert.deepEqual(minHealth, { status: 'ok', authEnabled: true });
    assert.equal('counts' in minHealth, false);
    assert.equal('config' in minHealth, false);

    const blockedRes = await fetch(`${baseUrl}/api/protected-ping`);
    assert.equal(blockedRes.status, 401);
    const blockedBody = await blockedRes.json();
    assert.equal(blockedBody.code, 'AUTH_REQUIRED');

    // 2. Atomic first-run setup succeeds once and locks out a second attempt
    const setupRes = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Couchy' },
      body: JSON.stringify({ username: 'owner', password: 'initial-password-123' }),
    });
    assert.equal(setupRes.status, 201);
    const setupSetCookie = setupRes.headers.get('set-cookie') || '';
    assert.ok(setupSetCookie.includes(`${SESSION_COOKIE_NAME}=`));
    assert.ok(setupSetCookie.includes('HttpOnly'));
    assert.ok(setupSetCookie.includes(`Max-Age=${SESSION_TTL_SECONDS}`));

    const firstCookie = extractCookiePair(setupRes);
    const setupBody = await setupRes.json();
    assert.equal(setupBody.user.username, 'owner');
    assert.equal(setupBody.user.role, 'admin');

    const secondSetup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Couchy' },
      body: JSON.stringify({ username: 'attacker', password: 'attacker-password-123' }),
    });
    assert.equal(secondSetup.status, 409);

    // 3. Valid session cookie unlocks protected routes and full /api/health payload
    const authedPing = await fetch(`${baseUrl}/api/protected-ping`, {
      headers: { Cookie: firstCookie },
    });
    assert.equal(authedPing.status, 200);
    assert.equal((await authedPing.json()).user, 'owner');

    const fullHealth = await (
      await fetch(`${baseUrl}/api/health`, { headers: { Cookie: firstCookie } })
    ).json();
    assert.equal(fullHealth.authEnabled, true);
    assert.ok(fullHealth.counts && typeof fullHealth.counts.images === 'number');
    assert.equal(fullHealth.config.authEnabled, true);

    // 4. Cross-origin cookie-authenticated mutation is rejected with 403
    const crossOriginMutate = await fetch(`${baseUrl}/api/protected-mutate`, {
      method: 'POST',
      headers: {
        Cookie: firstCookie,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(crossOriginMutate.status, 403);

    const sameOriginMutate = await fetch(`${baseUrl}/api/protected-mutate`, {
      method: 'POST',
      headers: {
        Cookie: firstCookie,
        Origin: baseUrl,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    assert.equal(sameOriginMutate.status, 200);

    // 5. Login rejects wrong password and accepts correct password (second session)
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Couchy' },
      body: JSON.stringify({ username: 'owner', password: 'wrong-password' }),
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Couchy' },
      body: JSON.stringify({ username: 'owner', password: 'initial-password-123' }),
    });
    assert.equal(goodLogin.status, 200);
    const secondCookie = extractCookiePair(goodLogin);
    assert.notEqual(secondCookie, firstCookie);

    // 6. Changing password on session 2 revokes session 1 and updates credentials
    const changePwdRes = await fetch(`${baseUrl}/api/auth/change-password`, {
      method: 'POST',
      headers: {
        Cookie: secondCookie,
        'Content-Type': 'application/json',
        'X-Requested-With': 'Couchy',
      },
      body: JSON.stringify({
        currentPassword: 'initial-password-123',
        newPassword: 'rotated-password-456',
      }),
    });
    assert.equal(changePwdRes.status, 200);
    const changeBody = await changePwdRes.json();
    assert.equal(changeBody.revokedOtherSessions, 1);

    const revokedSessionRes = await fetch(`${baseUrl}/api/protected-ping`, {
      headers: { Cookie: firstCookie },
    });
    assert.equal(revokedSessionRes.status, 401);

    // 7. Logout invalidates the active session and clears the cookie
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: secondCookie, 'X-Requested-With': 'Couchy' },
    });
    assert.equal(logoutRes.status, 200);
    assert.ok((logoutRes.headers.get('set-cookie') || '').includes('Max-Age=0'));

    const postLogoutPing = await fetch(`${baseUrl}/api/protected-ping`, {
      headers: { Cookie: secondCookie },
    });
    assert.equal(postLogoutPing.status, 401);

    // 8. Toggling AUTH_ENABLED off and back on preserves existing user accounts (no re-setup)
    appConfig.authEnabled = false;
    assert.equal((await fetch(`${baseUrl}/api/protected-ping`)).status, 200);

    appConfig.authEnabled = true;
    const restoredMe = await (await fetch(`${baseUrl}/api/auth/me`)).json();
    assert.equal(restoredMe.needsSetup, false);

    const relogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Couchy' },
      body: JSON.stringify({ username: 'owner', password: 'rotated-password-456' }),
    });
    assert.equal(relogin.status, 200);
  });

  it('bootstraps or updates the admin account from AUTH_ADMIN_USERNAME and AUTH_ADMIN_PASSWORD', async () => {
    appConfig.authEnabled = true;
    appConfig.authAdminUsername = 'envadmin';
    appConfig.authAdminPassword = 'env-bootstrap-password-999';

    syncEnvAdminBootstrap();

    const me = await (await fetch(`${baseUrl}/api/auth/me`)).json();
    assert.equal(me.envAdminManaged, true);
    assert.equal(me.needsSetup, false);

    const envLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'Couchy' },
      body: JSON.stringify({ username: 'envadmin', password: 'env-bootstrap-password-999' }),
    });
    assert.equal(envLogin.status, 200);
    const body = await envLogin.json();
    assert.equal(body.user.username, 'envadmin');
    assert.equal(body.user.role, 'admin');
  });
});
