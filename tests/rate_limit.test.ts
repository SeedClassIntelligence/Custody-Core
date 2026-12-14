import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { getAdminPool, getDbPool, runMigrations } from '../server/db';
import { addPrincipalKey, registerPrincipal } from '../server/servicePrincipals';
import { assertPoolTargetsTestDb } from './support/safety';
import { startApp, RunningApp } from './support/api';
import { assertion, newKey } from './support/principalKeys';
import { TokenBuckets, RATE_DEFAULTS, limit, limitFailures, rateConfig, rateConfigProblems, resetRateLimits, trustProxyHops, byAddress, byPerson } from '../server/rateLimit';

/**
 * Rate limits (docs/RATE_LIMITS.md). They are switched off for the rest of the test suite (tests/setupEnv.ts); here they are switched on, with small
 * numbers, and what they refuse and what they leave alone is checked.
 */
const ON: Record<string, string | undefined> = { RATE_LIMIT_DISABLED: undefined };
const saved = { ...process.env };
const setEnv = (vals: Record<string, string | undefined>) => {
  for (const [k, v] of Object.entries(vals)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
};
afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  resetRateLimits();
});

describe('Token buckets', () => {
  const rule = { max: 3, windowMs: 60_000 };
  it('allow a burst up to the limit, then refuse, saying when to come back', () => {
    const b = new TokenBuckets();
    const t0 = 1_000_000;
    expect([1, 2, 3].map(() => b.consume('k', rule, t0).ok)).toEqual([true, true, true]);
    const refused = b.consume('k', rule, t0);
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterMs).toBe(20_000); // one token back after a third of the window
  });
  it('refill evenly, and never beyond the limit', () => {
    const b = new TokenBuckets();
    const t0 = 5_000;
    for (let i = 0; i < 3; i++) b.consume('k', rule, t0);
    expect(b.consume('k', rule, t0 + 19_999).ok).toBe(false);
    expect(b.consume('k', rule, t0 + 20_000).ok).toBe(true);
    expect(b.consume('k', rule, t0 + 20_001).ok).toBe(false);
    // After a long quiet time the bucket is full again, not fuller.
    expect([1, 2, 3, 4].map(() => b.consume('k', rule, t0 + 10_000_000).ok)).toEqual([true, true, true, false]);
  });
  it('keep keys apart, and peeking takes nothing', () => {
    const b = new TokenBuckets();
    for (let i = 0; i < 3; i++) b.consume('a', rule, 0);
    expect(b.consume('b', rule, 0).ok).toBe(true);
    for (let i = 0; i < 10; i++) expect(b.peek('c', rule, 0).ok).toBe(true);
    expect([1, 2, 3, 4].map(() => b.consume('c', rule, 0).ok)).toEqual([true, true, true, false]);
  });
  it('are bounded: the least recently used keys are dropped when there are too many', () => {
    const b = new TokenBuckets(100);
    for (let i = 0; i < 1000; i++) b.consume(`k${i}`, rule, 0);
    expect(b.size).toBe(100);
  });
});

describe('Settings', () => {
  it('have sensible defaults, can be set, and a bad value falls back (and is reported)', () => {
    expect(rateConfig({}).apiPerMin).toBe(RATE_DEFAULTS.apiPerMin);
    expect(rateConfig({ RATE_LIMIT_API_PER_MIN: '7' }).apiPerMin).toBe(7);
    expect(rateConfig({ RATE_LIMIT_API_PER_MIN: '-1' }).apiPerMin).toBe(RATE_DEFAULTS.apiPerMin);
    expect(rateConfig({ RATE_LIMIT_API_PER_MIN: '1e3' }).apiPerMin).toBe(RATE_DEFAULTS.apiPerMin);
    expect(rateConfigProblems({ RATE_LIMIT_API_PER_MIN: '0', RATE_LIMIT_GIT_PER_MIN: 'many', RATE_LIMIT_IP_PER_MIN: '5' }).map((p) => p.split(' ')[0]).sort()).toEqual(['RATE_LIMIT_API_PER_MIN', 'RATE_LIMIT_GIT_PER_MIN']);
    expect(rateConfigProblems({})).toEqual([]);
    for (const v of ['1', 'true', 'YES']) expect(rateConfig({ RATE_LIMIT_DISABLED: v }).disabled).toBe(true);
    for (const v of ['', '0', 'no', undefined]) expect(rateConfig({ RATE_LIMIT_DISABLED: v }).disabled).toBe(false);
  });
  it('trust the proxy in front of the server only when told to (or on Render), never by a header', () => {
    expect(trustProxyHops({})).toBe(0);
    expect(trustProxyHops({ RENDER: 'true' })).toBe(1);
    expect(trustProxyHops({ TRUST_PROXY: '2' })).toBe(2);
    expect(trustProxyHops({ TRUST_PROXY: '0', RENDER: 'true' })).toBe(0);
    expect(trustProxyHops({ TRUST_PROXY: 'yes' })).toBe(0);
  });
});

describe('The limiters, on a small app', () => {
  let server: http.Server;
  let base = '';
  const start = async (trustProxy: number | boolean = 0) => {
    const a = express();
    a.set('trust proxy', trustProxy);
    // A stand-in for the sign-in steps: the header says who, "bad" is a failed sign-in.
    a.use((req, res, next) => {
      const who = req.header('x-who');
      if (who) res.locals.creator = { userId: who };
      next();
    });
    a.use('/open', limit({ name: 'ip', key: byAddress, rule: (c) => ({ max: c.ipPerMin, windowMs: 60_000 }) }), (_req, res) => res.json({ ok: true }));
    a.use('/git', limit({ name: 'git', key: byAddress, rule: (c) => ({ max: c.gitPerMin, windowMs: 60_000 }), format: 'text' }), (_req, res) => res.send('git ok'));
    a.use('/me', limit({ name: 'api', key: byPerson, rule: (c) => ({ max: c.apiPerMin, windowMs: 60_000 }) }), (_req, res) => res.json({ ok: true }));
    a.use(
      '/login',
      limitFailures({ name: 'auth', key: byAddress, rule: (c) => ({ max: c.authFailPerMin, windowMs: 60_000 }) }),
      (req, res) => (req.header('authorization') === 'bad' ? res.status(401).json({ error: 'no' }) : req.header('authorization') === 'forbidden' ? res.status(403).json({ error: 'not yet' }) : res.json({ ok: true }))
    );
    server = http.createServer(a);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  };
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${base}${path}`, { headers });
  afterEach(async () => {
    await new Promise<void>((r) => server?.close(() => r()));
  });

  it('refuse past the limit with 429, Retry-After and a stable code, in JSON; and git gets plain text', async () => {
    setEnv({ ...ON, RATE_LIMIT_IP_PER_MIN: '3', RATE_LIMIT_GIT_PER_MIN: '2' });
    await start();
    for (let i = 0; i < 3; i++) expect((await get('/open')).status).toBe(200);
    const r = await get('/open');
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(await r.json()).toMatchObject({ code: 'rate_limited', retry_after_seconds: expect.any(Number), error: expect.stringMatching(/Too many requests/) });
    await get('/git');
    await get('/git');
    const g = await get('/git');
    expect(g.status).toBe(429);
    expect(g.headers.get('content-type')).toMatch(/text\/plain/);
    expect(await g.text()).toMatch(/Too many requests\. Try again in \d+ seconds?\./);
  });

  it('do nothing when switched off', async () => {
    setEnv({ RATE_LIMIT_DISABLED: '1', RATE_LIMIT_IP_PER_MIN: '1' });
    await start();
    for (let i = 0; i < 20; i++) expect((await get('/open')).status).toBe(200);
  });

  it('count each person separately, and never a request with no person', async () => {
    setEnv({ ...ON, RATE_LIMIT_API_PER_MIN: '2' });
    await start();
    for (const who of ['ann', 'bob']) {
      expect((await get('/me', { 'x-who': who })).status).toBe(200);
      expect((await get('/me', { 'x-who': who })).status).toBe(200);
      expect((await get('/me', { 'x-who': who })).status).toBe(429);
    }
    for (let i = 0; i < 5; i++) expect((await get('/me')).status).toBe(200); // not signed in: this limiter has no key, another one handles that
  });

  it('read an address from a forwarding header only when the proxy is trusted', async () => {
    setEnv({ ...ON, RATE_LIMIT_IP_PER_MIN: '1' });
    await start(0); // not trusted: the header is ignored, so everyone here is one address
    expect((await get('/open', { 'x-forwarded-for': '1.1.1.1' })).status).toBe(200);
    expect((await get('/open', { 'x-forwarded-for': '2.2.2.2' })).status).toBe(429);
    await new Promise<void>((r) => server.close(() => r()));
    resetRateLimits();
    await start(1); // trusted: each forwarded address has its own allowance
    expect((await get('/open', { 'x-forwarded-for': '1.1.1.1' })).status).toBe(200);
    expect((await get('/open', { 'x-forwarded-for': '2.2.2.2' })).status).toBe(200);
    expect((await get('/open', { 'x-forwarded-for': '1.1.1.1' })).status).toBe(429);
  });

  it('count only failed sign-ins, and then refuse everything from that address for a while, a correct credential too', async () => {
    setEnv({ ...ON, RATE_LIMIT_AUTH_FAIL_PER_MIN: '3' });
    await start();
    for (let i = 0; i < 20; i++) expect((await get('/login', { authorization: 'good' })).status).toBe(200); // successes never count
    for (let i = 0; i < 5; i++) expect((await get('/login', { authorization: 'forbidden' })).status).toBe(403); // a 403 (not signed in fully yet) is not a guess
    for (let i = 0; i < 3; i++) expect((await get('/login', { authorization: 'bad' })).status).toBe(401);
    const blocked = await get('/login', { authorization: 'good' });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBeTruthy();
  });
});

describe('On the real server', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let app: RunningApp;
  let creatorId = '';
  const principal = async (scopes: string[]) => {
    const p = await registerPrincipal(db, creatorId, { name: `p-${crypto.randomUUID().slice(0, 8)}`, platform_type: 'agent', environment: 'development', allowed_scopes: scopes } as any, 'test');
    const key = newKey('Ed25519');
    return { id: p.id, keyId: (await addPrincipalKey(db, p.id, key.publicJwk, 'test')).key_id, key };
  };
  type Cred = Awaited<ReturnType<typeof principal>>;
  const v2 = (c: Cred, method: string, path: string, body?: unknown) =>
    fetch(`${app.base}/api/v2${path}`, { method, headers: { Authorization: `Bearer ${assertion(c.key, c.keyId, c.id)}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    app = await startApp();
    creatorId = (await db.query(`INSERT INTO creator (identity_id, display_name, email) VALUES ($1, 'rl', $2) RETURNING id`, [`user-${crypto.randomUUID()}`, `rl_${Date.now()}@example.com`])).rows[0].id;
  }, 120_000);
  afterAll(async () => {
    await app?.stop();
  });
  beforeEach(() => resetRateLimits());

  it('machine callers: guessing credentials is stopped, and a correct credential has its own allowance', async () => {
    setEnv({ ...ON, RATE_LIMIT_AUTH_FAIL_PER_MIN: '3', RATE_LIMIT_MACHINE_PER_MIN: '4' });
    const bad = () => fetch(`${app.base}/api/v2/whoami`, { headers: { Authorization: 'Bearer not.a.token' } });
    expect([(await bad()).status, (await bad()).status, (await bad()).status]).toEqual([401, 401, 401]);
    const stopped = await bad();
    expect(stopped.status).toBe(429);
    expect((await stopped.json()).code).toBe('rate_limited');
    resetRateLimits();
    // A valid credential is counted on its own: the fifth call within the minute is refused, another credential is not.
    const a = await principal(['work-sessions:read']);
    const b = await principal(['work-sessions:read']);
    for (let i = 0; i < 4; i++) expect((await v2(a, 'GET', '/whoami')).status).toBe(200);
    const over = await v2(a, 'GET', '/whoami');
    expect(over.status).toBe(429);
    expect(over.headers.get('retry-after')).toBeTruthy();
    expect((await v2(b, 'GET', '/whoami')).status).toBe(200);
  });

  it('machine callers: only so many new work sessions an hour, counted even when a request is refused for another reason', async () => {
    setEnv({ ...ON, RATE_LIMIT_SESSIONS_PER_HOUR: '2' });
    const a = await principal(['work-sessions:request', 'work-sessions:read']);
    const status = async () => (await v2(a, 'POST', '/work-sessions', {})).status;
    expect(await status()).toBe(400); // not a valid request, but it was still a request
    expect(await status()).toBe(400);
    expect(await status()).toBe(429);
    expect((await v2(a, 'GET', '/whoami')).status).toBe(200); // everything else is unaffected
  });

  it('the git gateway (doors and sessions): wrong credentials are stopped, in plain text, and pushes are limited more tightly than the rest', async () => {
    const refs = (prefix: string) => `${app.base}/git${prefix}/${crypto.randomUUID()}/acme/app.git/info/refs?service=git-upload-pack`;
    for (const prefix of ['', '/sessions']) {
      resetRateLimits();
      setEnv({ ...ON, RATE_LIMIT_GIT_FAIL_PER_MIN: '3' });
      const url = refs(prefix);
      // No credential at all: the real gateway answers 401 each time.
      expect([(await fetch(url)).status, (await fetch(url)).status, (await fetch(url)).status]).toEqual([401, 401, 401]);
      const refused = await fetch(url);
      expect(refused.status, prefix || 'doors').toBe(429);
      expect(refused.headers.get('content-type')).toMatch(/text\/plain/);
      expect(await refused.text()).toMatch(/Too many requests/);
    }
    resetRateLimits();
    setEnv({ ...ON, RATE_LIMIT_GIT_PUSH_PER_MIN: '2' });
    const push = () => fetch(`${app.base}/git/${crypto.randomUUID()}/acme/app.git/git-receive-pack`, { method: 'POST' }).then((r) => r.status);
    expect(await push()).toBe(401);
    expect(await push()).toBe(401);
    expect(await push()).toBe(429);
    // Fetching is not a push: it is still answered by the gateway itself.
    expect((await fetch(refs(''))).status).toBe(401);
  });

  it('the authenticator-code endpoints and the flood guard in front of everything', async () => {
    setEnv({ ...ON, RATE_LIMIT_MFA_PER_MIN: '2' });
    const mfa = () => fetch(`${app.base}/api/v1/mfa/status`).then((r) => r.status);
    await mfa();
    await mfa();
    expect(await mfa()).toBe(429);
    resetRateLimits();
    setEnv({ ...ON, RATE_LIMIT_IP_PER_MIN: '3' });
    for (let i = 0; i < 3; i++) expect((await fetch(`${app.base}/api/v1/health`)).status).toBe(200);
    expect((await fetch(`${app.base}/api/v1/health`)).status).toBe(429);
  });

  it('when switched off (as for every other test) nothing is limited', async () => {
    setEnv({ RATE_LIMIT_DISABLED: '1', RATE_LIMIT_IP_PER_MIN: '1', RATE_LIMIT_AUTH_FAIL_PER_MIN: '1' });
    for (let i = 0; i < 10; i++) expect((await fetch(`${app.base}/api/v2/whoami`, { headers: { Authorization: 'Bearer x.y.z' } })).status).toBe(401);
  });
});
