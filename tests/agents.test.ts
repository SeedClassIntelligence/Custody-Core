import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { getAdminPool, getDbPool, runMigrations } from '../server/db';
import { assertPoolTargetsTestDb } from './support/safety';
import { startHarness, Harness } from './support/apiHarness';
import { startApp, RunningApp } from './support/api';
import { assertion, newKey, TestKey } from './support/principalKeys';
import { agentFile, makeAgentKey } from '../src/utils/agentKey';

/** "Connect my agent" (docs/OWNER_AGENTS.md), on the real routes: the owner registers an agent with a public key, and the agent can then really sign in. */
describe('Connecting an agent', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let h: Harness;
  let app: RunningApp;
  let creator: any, other: any;
  let projectA = '', projectB = '', otherProject = '';
  const name = (s = 'Claude Code') => `${s} ${crypto.randomUUID().slice(0, 6)}`;
  const connect = (body: Record<string, unknown>, who = creator) => h.api(who, 'POST', '/agents', body);
  const body = (key: TestKey, over: Record<string, unknown> = {}) => ({ name: name(), kind: 'claude-code', project_id: projectA, access: 'propose', public_key: key.publicJwk, ...over });
  const whoami = async (keyId: string, principalId: string, key: TestKey) => {
    const res = await fetch(`${app.base}/api/v2/whoami`, { headers: { Authorization: `Bearer ${assertion(key, keyId, principalId)}` } });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const accountEvents = async (principalId: string) => (await admin.query(`SELECT action, actor_type, actor_id FROM account_event WHERE payload->>'principal_id' = $1 ORDER BY created_at`, [principalId])).rows;

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    h = await startHarness();
    app = await startApp();
    creator = await h.newCreator('owner');
    other = await h.newCreator('other');
    const mk = async (o: any, n: string) => (await db.query(`INSERT INTO project (creator_id, name, purpose) VALUES ($1, $2, 'x') RETURNING id`, [o.id, n])).rows[0].id as string;
    projectA = await mk(creator, 'A');
    projectB = await mk(creator, 'B');
    otherProject = await mk(other, 'Other');
  }, 120_000);
  afterAll(async () => {
    await app?.stop();
    await h?.stop();
  });

  it('registers an agent for one project with plain choices, and the agent can then sign in with its own key', async () => {
    const key = newKey('ES256');
    const r = await connect(body(key));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.agent).toMatchObject({ kind: 'claude-code', status: 'active', access: 'propose', project_ids: [projectA], last_seen_at: null });
    expect(r.body.algorithm).toBe('ES256');
    expect(r.body.agent.key_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    const id = r.body.agent.id;
    // Stored exactly as chosen: ordinary scopes, one project, nothing that approves, promotes or manages.
    const row = (await db.query('SELECT allowed_scopes, allowed_project_ids, environment FROM service_principal WHERE id = $1', [id])).rows[0];
    expect(row.allowed_scopes.sort()).toEqual(['holds:raise', 'repositories:push-session', 'work-sessions:close-own', 'work-sessions:read', 'work-sessions:request']);
    expect(row.allowed_project_ids).toEqual([projectA]);
    // Not yet seen; then it signs in, and the owner can see that it reached us.
    expect((await h.api(creator, 'GET', `/agents/${id}`)).body.agent.last_seen_at).toBeNull();
    const me = await whoami(r.body.key_id, id, key);
    expect(me.status).toBe(200);
    expect(me.body.principal).toMatchObject({ id, allowed_project_ids: [projectA] });
    await expect.poll(async () => (await h.api(creator, 'GET', `/agents/${id}`)).body.agent.last_seen_at).not.toBeNull();
    // Recorded on the owner's account record as the owner's own action.
    const ev = await accountEvents(id);
    expect(ev.map((e) => e.action)).toEqual(expect.arrayContaining(['service_principal.registered', 'service_principal.key_added']));
    for (const e of ev) expect(e).toMatchObject({ actor_type: 'creator', actor_id: creator.id });
  });

  it('a key made by the wizard\'s own code, and the file it hands over, really sign in', async () => {
    const made = await makeAgentKey(); // exactly what the browser does
    const r = await connect({ name: name(), kind: 'cursor', project_id: projectA, access: 'propose', public_key: made.publicJwk });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const file = JSON.parse(agentFile({ origin: app.base, projectId: projectA, projectName: 'A', principalId: r.body.agent.id, keyId: r.body.key_id, privateJwk: made.privateJwk }));
    const key: TestKey = { alg: 'ES256', privateKey: crypto.createPrivateKey({ key: file.private_key_jwk, format: 'jwk' }), publicJwk: made.publicJwk } as any;
    const me = await whoami(file.key_id, file.principal_id, key);
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body.principal.id).toBe(r.body.agent.id);
  });

  it('"look only" cannot push; the choices are the only ones', async () => {
    const r = await connect(body(newKey('ES256'), { access: 'look_only' }));
    expect(r.status).toBe(201);
    expect(r.body.agent.access).toBe('look_only');
    const scopes = (await db.query('SELECT allowed_scopes FROM service_principal WHERE id = $1', [r.body.agent.id])).rows[0].allowed_scopes;
    expect(scopes).not.toContain('repositories:push-session');
    for (const access of ['everything', 'work-sessions:approve', '', 5]) expect((await connect(body(newKey('ES256'), { access }))).status).toBe(400);
  });

  it('lists the owner\'s agents for a project, and shows nothing to another owner', async () => {
    const mine = await connect(body(newKey('ES256'), { project_id: projectB }));
    const list = await h.api(creator, 'GET', `/agents?project_id=${projectB}`);
    expect(list.body.agents.map((a: any) => a.id)).toEqual([mine.body.agent.id]);
    expect((await h.api(creator, 'GET', `/agents?project_id=${projectA}`)).body.agents.map((a: any) => a.id)).not.toContain(mine.body.agent.id);
    expect((await h.api(other, 'GET', '/agents')).body.agents).toEqual([]);
    expect((await h.api(other, 'GET', `/agents/${mine.body.agent.id}`)).status).toBe(404);
    expect((await h.api(creator, 'GET', '/agents?project_id=nope')).status).toBe(400);
  });

  it('refuses another owner\'s project, a private key, a malformed request, and a repeated name; nothing half-made is left', async () => {
    expect((await connect(body(newKey('ES256'), { project_id: otherProject }))).status).toBe(404);
    const priv = { ...newKey('ES256').publicJwk, d: crypto.randomBytes(32).toString('base64url') };
    expect((await connect(body(newKey('ES256'), { public_key: priv }))).status).toBe(400);
    expect((await connect(body(newKey('ES256'), { public_key: { kty: 'RSA' } }))).status).toBe(400);
    for (const over of [{ name: '' }, { name: 'x'.repeat(101) }, { kind: 'Not Valid!' }, { project_id: 'x' }, { extra: 1 }]) expect((await connect(body(newKey('ES256'), over))).status, JSON.stringify(over)).toBe(400);
    const fixed = name('Same');
    expect((await connect(body(newKey('ES256'), { name: fixed }))).status).toBe(201);
    const dup = await connect(body(newKey('ES256'), { name: fixed }));
    expect(dup.status).toBe(409);
    // A registration whose key was refused is taken back (revoked): no active agent is left without a key.
    const orphans = (await db.query(`SELECT count(*)::int AS n FROM service_principal p WHERE p.creator_id = $1 AND p.status = 'active' AND NOT EXISTS (SELECT 1 FROM service_principal_key k WHERE k.principal_id = p.id)`, [creator.id])).rows[0].n;
    expect(orphans).toBe(0);
  });

  it('can be paused, resumed and disconnected; a paused or disconnected agent can no longer sign in', async () => {
    const key = newKey('ES256');
    const r = await connect(body(key));
    const id = r.body.agent.id;
    expect((await whoami(r.body.key_id, id, key)).status).toBe(200);
    const paused = await h.api(creator, 'POST', `/agents/${id}/pause`, {});
    expect(paused.body.agent.status).toBe('suspended');
    expect((await whoami(r.body.key_id, id, key)).status).toBe(401);
    expect((await h.api(creator, 'POST', `/agents/${id}/resume`, {})).body.agent.status).toBe('active');
    expect((await whoami(r.body.key_id, id, key)).status).toBe(200);
    expect((await h.api(other, 'POST', `/agents/${id}/disconnect`, {})).status).toBe(404);
    const gone = await h.api(creator, 'POST', `/agents/${id}/disconnect`, {});
    expect(gone.body.agent.status).toBe('revoked');
    expect((await whoami(r.body.key_id, id, key)).status).toBe(401);
    const again = await h.api(creator, 'POST', `/agents/${id}/resume`, {});
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('revoked');
    expect((await accountEvents(id)).map((e) => e.action)).toEqual(expect.arrayContaining(['service_principal.suspended', 'service_principal.reactivated', 'service_principal.revoked']));
  });

  it('the agent cannot widen what it was given, whatever it sends', async () => {
    const key = newKey('ES256');
    const r = await connect(body(key, { access: 'look_only' }));
    const res = await fetch(`${app.base}/api/v2/work-sessions/${crypto.randomUUID()}/close`, { method: 'POST', headers: { Authorization: `Bearer ${assertion(key, r.body.key_id, r.body.agent.id)}` } });
    expect([403, 404]).toContain(res.status); // it may close its own sessions, and this one is not its
    const promote = await fetch(`${app.base}/api/v2/work-sessions/${crypto.randomUUID()}/promote`, { method: 'POST', headers: { Authorization: `Bearer ${assertion(key, r.body.key_id, r.body.agent.id)}`, 'Content-Type': 'application/json' }, body: '{}' });
    expect(promote.status).toBe(403);
  });
});
