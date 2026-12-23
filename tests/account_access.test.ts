import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { runMigrations, getAdminPool, getDbPool } from '../server/db';
import { accessRouter } from '../server/accountAccess';
import { validProof } from '../server/accountProof';
import { assertPoolTargetsTestDb } from './support/safety';

describe('Account recovery after primary identity verification', () => {
  const owner = randomUUID(),
    other = randomUUID(),
    limited = randomUUID(),
    root = randomUUID();
  const db = getAdminPool()!;
  let server: Server, base: string;
  // Only the isolated router is mounted here. Production uses authenticateSession.
  beforeAll(async () => {
    await assertPoolTargetsTestDb(db);
    const r = await runMigrations();
    expect(r.success, r.message).toBe(true);
    for (const id of [owner, other, limited]) {
      const factor = (
        await db.query(
          "INSERT INTO mfa_factor(identity_id,secret_ciphertext,status) VALUES($1,'fixture','verified') RETURNING id",
          [id]
        )
      ).rows[0].id;
      if (id === owner)
        await db.query('INSERT INTO mfa_session(session_id,identity_id,factor_id) VALUES($1,$2,$3)', [
          root,
          id,
          factor
        ]);
    }
    const app = express();
    app.use(
      express.json(),
      (req, res, next) => {
        res.locals.session = {
          userId: req.headers['test-user'],
          sessionId: req.headers['test-session'],
          email: 'example@example.test'
        };
        next();
      },
      accessRouter
    );
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error();
    base = 'http://127.0.0.1:' + addr.port;
  });
  afterAll(async () => {
    server?.close();
  });
  async function post(
    action: string,
    body: object = {},
    session = root,
    user = owner,
    cookie = '',
    origin = 'https://custodycore.site'
  ) {
    const res = await fetch(base + '/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'test-user': user, 'test-session': session, origin, cookie },
      body: JSON.stringify(body)
    });
    return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie') ?? '' };
  }
  const passed = async (session: string) => (await getDbPool()!.query(validProof, [session, owner])).rowCount === 1;
  it('requires verified access for management and binds every one-time code to its owner', async () => {
    const session = randomUUID();
    for (const action of ['codes', 'trust', 'list', 'register-options', 'revoke'])
      expect((await post(action, {}, session)).status).toBe(403);
    const { data } = await post('codes');
    expect(data.codes).toHaveLength(8);
    const code = data.codes[0];
    expect((await post('backup', { code }, session, other)).status).toBe(403);
    const results = await Promise.all([post('backup', { code }, session), post('backup', { code }, session)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
    expect(await passed(session)).toBe(true);
    expect((await post('list')).data.remaining).toBe(7);
    await post('codes');
    expect((await post('backup', { code: data.codes[1] }, randomUUID())).status).toBe(403);
    const events = await db.query('SELECT action,payload FROM account_event WHERE account_id=$1', [owner]);
    expect(events.rows.some((e) => e.action === 'account.backup_used')).toBe(true);
    expect(JSON.stringify(events.rows)).not.toContain(code);
  });
  it('uses an expiring, account-bound cookie and revokes dependent sessions immediately', async () => {
    const session = randomUUID();
    const result = await post('trust', { label: 'Laptop' });
    expect(result.cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/i);
    const cookie = result.cookie.split(';')[0];
    expect((await post('device', {}, session, other, cookie)).status).toBe(403);
    expect((await post('device', {}, session, owner, cookie)).status).toBe(200);
    expect(await passed(session)).toBe(true);
    expect((await post('codes', {}, session)).status).toBe(403);
    const method = (await post('list')).data.methods.find((m: any) => m.label === 'Laptop');
    expect(JSON.stringify(method)).not.toContain(cookie.split('=')[1]);
    expect((await post('revoke', { id: method.id })).status).toBe(200);
    expect(await passed(session)).toBe(false);
    expect((await post('device', {}, session, owner, cookie)).status).toBe(403);
    expect(await passed(root)).toBe(true);
  });
  it('requires the right origin, session, user verification and a single-use WebAuthn challenge', async () => {
    expect((await post('register-options', {}, root, owner, '', 'https://example.test')).status).toBe(403);
    const r = await post('register-options');
    expect(r.data.options.rp.id).toBe('custodycore.site');
    expect(r.data.options.authenticatorSelection.userVerification).toBe('required');
    expect((await post('register', { response: {} }, randomUUID())).status).toBe(403);
    expect((await post('register', { response: {} })).status).toBe(403);
    expect((await post('register', { response: {} })).data.error).toMatch(/expired/);
  });
  it('limits repeated invalid recovery codes across sessions without locking other users', async () => {
    for (let i = 0; i < 5; i++)
      expect((await post('backup', { code: 'invalid' }, randomUUID(), limited)).status).toBe(403);
    expect((await post('backup', { code: 'invalid' }, randomUUID(), limited)).status).toBe(429);
    const { data } = await post('codes');
    const session = randomUUID();
    expect((await post('backup', { code: data.codes[0] }, session)).status).toBe(200);
    await db.query("UPDATE account_access_proof SET verified_at=now()-interval '31 minutes' WHERE session_id=$1", [
      session
    ]);
    expect(await passed(session)).toBe(false);
  });
  it('does not grant a session on a password reset report', async () => {
    const session = randomUUID();
    for (let i = 0; i < 2; i++) expect((await post('password-report', {}, session)).status).toBe(200);
    expect(await passed(session)).toBe(false);
    expect(
      (
        await db.query(
          "SELECT 1 FROM account_event WHERE account_id=$1 AND action='account.password_recovery_reported'",
          [owner]
        )
      ).rowCount
    ).toBe(1);
  });
});
