import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express, { type Request } from 'express';
import http from 'http';
import { parseTrustProxyEnv } from '../src/server/config.ts';
import {
  createAuthRateLimiter,
  getRateLimitClientKey,
} from '../src/server/utils/authRateLimiter.ts';

function fakeReq(ip: string | undefined, forwardedFor?: string): Request {
  return {
    ip,
    headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {},
    socket: { remoteAddress: ip },
  } as unknown as Request;
}

async function startTestApp(trustProxy: boolean | number | string) {
  const limiter = createAuthRateLimiter({
    maxFailures: 3,
    windowMs: 60_000,
    maxEntries: 100,
    cleanupIntervalMs: 0,
  });

  const app = express();
  app.set('trust proxy', trustProxy);
  app.post('/login', (req, res) => {
    if (limiter.isRateLimited(req)) {
      res.status(429).json({ error: 'rate limited', ip: getRateLimitClientKey(req) });
      return;
    }
    limiter.recordFailedAttempt(req);
    res.status(401).json({ error: 'invalid', ip: getRateLimitClientKey(req) });
  });

  let server!: http.Server;
  const baseUrl = await new Promise<string>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });

  return {
    baseUrl,
    limiter,
    close: () =>
      new Promise<void>((resolve) => {
        limiter.stop();
        server.close(() => resolve());
      }),
  };
}

describe('parseTrustProxyEnv', () => {
  it('defaults to false and parses boolean, hop count, and subnet strings safely', () => {
    assert.equal(parseTrustProxyEnv(undefined), false);
    assert.equal(parseTrustProxyEnv(''), false);
    assert.equal(parseTrustProxyEnv('false'), false);
    assert.equal(parseTrustProxyEnv('0'), false);
    assert.equal(parseTrustProxyEnv('off'), false);
    assert.equal(parseTrustProxyEnv('true'), true);
    assert.equal(parseTrustProxyEnv('1'), 1);
    assert.equal(parseTrustProxyEnv('2'), 2);
    assert.equal(parseTrustProxyEnv('loopback, 172.16.0.0/12'), 'loopback, 172.16.0.0/12');
  });
});

describe('createAuthRateLimiter', () => {
  it('normalizes IPv4-mapped IPv6 addresses and ignores raw X-Forwarded-For headers', () => {
    assert.equal(getRateLimitClientKey(fakeReq('::ffff:192.168.1.5', '10.0.0.99')), '192.168.1.5');
    assert.equal(getRateLimitClientKey(fakeReq('127.0.0.1', '1.2.3.4')), '127.0.0.1');
  });

  it('prunes expired entries and bounds memory to maxEntries by evicting oldest records', () => {
    let clock = 1_000;
    const limiter = createAuthRateLimiter({
      windowMs: 500,
      maxFailures: 2,
      maxEntries: 3,
      cleanupIntervalMs: 0,
      now: () => clock,
    });

    limiter.recordFailedAttempt(fakeReq('10.0.0.1'));
    limiter.recordFailedAttempt(fakeReq('10.0.0.2'));
    limiter.recordFailedAttempt(fakeReq('10.0.0.3'));
    assert.equal(limiter.size, 3);

    // Adding a 4th unique IP evicts the oldest entry (10.0.0.1) to stay at maxEntries
    limiter.recordFailedAttempt(fakeReq('10.0.0.4'));
    assert.equal(limiter.size, 3);

    // 10.0.0.2 still has 1 recorded failure; a second failure triggers rate limit
    limiter.recordFailedAttempt(fakeReq('10.0.0.2'));
    assert.equal(limiter.isRateLimited(fakeReq('10.0.0.2')), true);

    // After the window expires, pruneExpired removes all stale entries
    clock += 600;
    assert.equal(limiter.pruneExpired(), 3);
    assert.equal(limiter.size, 0);
    assert.equal(limiter.isRateLimited(fakeReq('10.0.0.2')), false);
    limiter.stop();
  });

  it('blocks rotating spoofed X-Forwarded-For headers when trust proxy is disabled (default)', async () => {
    const app = await startTestApp(false);
    try {
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch(`${app.baseUrl}/login`, {
          method: 'POST',
          headers: { 'X-Forwarded-For': `198.51.100.${i}` },
        });
        assert.equal(res.status, 401);
        const body = await res.json();
        assert.equal(body.ip, '127.0.0.1');
      }

      // 4th attempt with yet another spoofed X-Forwarded-For must still be rate-limited
      const blocked = await fetch(`${app.baseUrl}/login`, {
        method: 'POST',
        headers: { 'X-Forwarded-For': '203.0.113.99' },
      });
      assert.equal(blocked.status, 429);
      assert.equal(app.limiter.size, 1);
    } finally {
      await app.close();
    }
  });

  it('resolves the rightmost untrusted hop when trust proxy = 1 (behind a single reverse proxy)', async () => {
    const app = await startTestApp(1);
    try {
      // Attacker varies the leading spoofed IP while proxy appends the real client IP (203.0.113.10)
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch(`${app.baseUrl}/login`, {
          method: 'POST',
          headers: { 'X-Forwarded-For': `198.51.100.${i}, 203.0.113.10` },
        });
        assert.equal(res.status, 401);
        const body = await res.json();
        assert.equal(body.ip, '203.0.113.10');
      }

      const blocked = await fetch(`${app.baseUrl}/login`, {
        method: 'POST',
        headers: { 'X-Forwarded-For': '198.51.100.99, 203.0.113.10' },
      });
      assert.equal(blocked.status, 429);

      // A different real client behind the same proxy still gets its own bucket
      const otherClient = await fetch(`${app.baseUrl}/login`, {
        method: 'POST',
        headers: { 'X-Forwarded-For': '203.0.113.20' },
      });
      assert.equal(otherClient.status, 401);
      assert.equal((await otherClient.json()).ip, '203.0.113.20');
    } finally {
      await app.close();
    }
  });
});
