import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { getAdminPool, getDbPool, runMigrations } from '../server/db';
import { registerPrincipal, addPrincipalKey, setPrincipalStatus, narrowPrincipal, revokeKey } from '../server/servicePrincipals';
import { verifyHashChain } from '../shared/crypto';
import { startHarness, type Harness } from './support/apiHarness';
import { startApp, type RunningApp } from './support/api';
import { assertion, newKey, type TestKey } from './support/principalKeys';
import { assertPoolTargetsTestDb } from './support/safety';

describe('exact-session evidence observation', () => {
  const db = getDbPool()!, admin = getAdminPool()!;
  let h: Harness, app: RunningApp, owner: any, other: any, project: string, repo: string;
  type Caller = { id: string; keyId: string; key: TestKey };
  let requester: Caller;
  async function caller(scopes = ['work-sessions:read', 'work-sessions:observe'], who = owner): Promise<Caller> {
    const p = await registerPrincipal(db, who.id, { name: crypto.randomUUID(), platform_type: 'agent', environment: 'development', allowed_scopes: scopes } as any, 'test');
    const key = newKey('Ed25519');
    return { id: p.id, keyId: (await addPrincipalKey(db, p.id, key.publicJwk, 'test')).key_id, key };
  }
  async function v2(c: Caller, path: string, method = 'GET', body?: unknown) {
    const r = await fetch(`${app.base}/api/v2${path}`, { method, headers: { Authorization: `Bearer ${assertion(c.key, c.keyId, c.id)}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json() as any };
  }
  async function session() {
    const r = await v2(requester, '/work-sessions', 'POST', { project_id: project, repository_id: repo, executor: { type: 'ai_assistant' }, sponsor: { type: 'creator', id: owner.id }, objective: 'Observe accepted evidence', base_commit: 'a'.repeat(40), access: { repository: 'read', allowed_read_paths: ['src/**'] } });
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    return r.body.session_id as string;
  }
  const grant = (c: Caller, sid: string, who = owner, expires = new Date(Date.now() + 3600000).toISOString()) => h.api(who, 'POST', '/session-observation-grants', { principal_id: c.id, work_session_id: sid, expires_at: expires });
  async function reads(c: Caller, sid: string, status: number) {
    for (const suffix of ['', '/commits']) expect((await v2(c, `/work-sessions/${sid}${suffix}`)).status, suffix).toBe(status);
  }
  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    h = await startHarness(); app = await startApp();
    owner = await h.newCreator('observer-owner'); other = await h.newCreator('other');
    project = (await db.query("INSERT INTO project (creator_id,name,purpose) VALUES ($1,'observe','test') RETURNING id", [owner.id])).rows[0].id;
    repo = (await db.query("INSERT INTO repository (project_id,github_repo_id,full_name) VALUES ($1,'991','test/observe') RETURNING id", [project])).rows[0].id;
    requester = await caller(['work-sessions:request', 'work-sessions:read']);
  });
  afterAll(async () => { await app?.stop(); await h?.stop(); });
  it('only an exact owner grant permits a separate authenticated observer to read metadata and commits', async () => {
    const c = await caller(), sid = await session(), hidden = await session();
    await reads(c, sid, 404);
    const g = await grant(c, sid); expect(g.status, JSON.stringify(g.body)).toBe(201);
    await reads(c, sid, 200); await reads(c, hidden, 404); await reads(requester, sid, 200);
    const list = await v2(c, '/work-sessions'); expect(list.body.work_sessions).toEqual([]);
    const metadata = (await v2(c, `/work-sessions/${sid}`)).body;
    expect(JSON.stringify(metadata)).not.toMatch(/credential|private_key|access_token/);
    const sha = 'b'.repeat(40);
    await admin.query("INSERT INTO session_commit (work_session_id,view_sha,real_sha,parent_view_sha,declared_author) VALUES ($1,$2,$2,$3,'test')", [sid,sha,'a'.repeat(40)]);
    expect((await v2(c, `/work-sessions/${sid}/commits`)).body).toMatchObject({ session_id: sid, commits: [{ real_sha: sha }] });
    expect((await h.api(owner, 'POST', `/session-observation-grants/${g.body.grant.id}/revoke`, {})).status).toBe(200);
    await reads(c, sid, 404);
    const events = await db.query("SELECT action FROM event WHERE project_id=$1 AND action LIKE 'session_observation_grant.%'", [project]);
    expect(events.rows.map(r => r.action)).toEqual(expect.arrayContaining(['session_observation_grant.created','session_observation_grant.revoked']));
  });
  it('denies cross-owner grants, missing scopes and expired grants', async () => {
    const sid = await session(), c = await caller();
    expect((await grant(c,sid,other)).status).toBe(404);
    expect((await grant(await caller(undefined,other),sid)).status).toBe(404);
    expect((await grant(await caller(['work-sessions:read']),sid)).status).toBe(422);
    expect((await grant(c,sid,owner,new Date(Date.now()-1000).toISOString())).status).toBe(400);
    const exp = new Date(Date.now()+1500).toISOString();
    expect((await grant(c,sid,owner,exp)).status).toBe(201);
    await new Promise(r => setTimeout(r,1600)); await reads(c,sid,404);
  });
  it('rechecks principal status and project restrictions', async () => {
    const sid = await session(), c = await caller();
    expect((await grant(c,sid)).status).toBe(201);
    await setPrincipalStatus(db,c.id,'suspended','test'); await reads(c,sid,401);
    const c2=await caller(); expect((await grant(c2,sid)).status).toBe(201);
    await narrowPrincipal(db,c2.id,{allowed_project_ids: []},'test'); await reads(c2,sid,404);
  });
  it('grants no mutation or provisioning rights and cannot self-grant', async () => {
    const sid=await session(), c=await caller(); expect((await grant(c,sid)).status).toBe(201);
    for (const suffix of ['close','credential','attestations']) expect((await v2(c,`/work-sessions/${sid}/${suffix}`,'POST',{})).status).toBe(403);
    const r=await fetch(`${app.base}/api/v1/session-observation-grants`, {method:'POST',headers:{Authorization:`Bearer ${assertion(c.key,c.keyId,c.id)}`,'Content-Type':'application/json'},body:JSON.stringify({principal_id:c.id,work_session_id:sid,expires_at:new Date(Date.now()+3600000).toISOString()})});
    if (process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY) {
      expect(r.status).toBe(401);
    } else {
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({error: expect.stringContaining('Login is not configured')});
    }
    const grants = await db.query('SELECT id FROM session_observation_grant WHERE principal_id=$1 AND work_session_id=$2',[c.id,sid]);
    expect(grants.rowCount).toBe(1);
  });
  it('rejects revoked keys and removed scopes on the next read', async () => {
    const sid=await session(), c=await caller(), c2=await caller();
    expect((await grant(c,sid)).status).toBe(201);
    expect((await grant(c2,sid)).status).toBe(201);
    await revokeKey(db,c.keyId,'test'); await reads(c,sid,401);
    await narrowPrincipal(db,c2.id,{allowed_scopes:['work-sessions:read']},'test');
    await reads(c2,sid,404);
  });
  it('retains closed-session evidence and preserves approver access without widening authority', async () => {
    const sid=await session(), c=await caller(), approver=await caller(['work-sessions:read','work-sessions:approve']);
    expect((await grant(c,sid)).status).toBe(201);
    await reads(approver,sid,200);
    const closer=await caller(['work-sessions:read','work-sessions:observe','work-sessions:close-own']);
    expect((await grant(closer,sid)).status).toBe(201);
    expect((await v2(closer,`/work-sessions/${sid}/close`,'POST',{})).status).toBe(404);
    await admin.query("UPDATE work_session SET status='closed',closed_at=now(),closed_reason='test' WHERE id=$1",[sid]);
    await reads(c,sid,200);
    expect((await v2(c,`/work-sessions/${sid}`)).body.work_session.status).toBe('closed');
  });
  it('database rejects mismatched bindings and irreversible grant tampering', async () => {
    const sid=await session(), c=await caller();
    const g=await grant(c,sid); expect(g.status).toBe(201);
    const row=(await db.query('SELECT * FROM session_observation_grant WHERE id=$1',[g.body.grant.id])).rows[0];
    const fields=['creator_id','principal_id','work_session_id','project_id','repository_id','requester_id'];
    for (const field of fields) {
      const bad={...row,[field]:crypto.randomUUID()};
      await expect(db.query(`INSERT INTO session_observation_grant (${fields.join(',')},expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,[...fields.map(f=>bad[f]),row.expires_at])).rejects.toMatchObject({code:'23514'});
    }
    await expect(db.query("UPDATE session_observation_grant SET expires_at=expires_at+interval '1 hour' WHERE id=$1",[row.id])).rejects.toMatchObject({code:'23514'});
    expect((await h.api(other,'POST',`/session-observation-grants/${row.id}/revoke`,{})).status).toBe(404);
    expect((await h.api(owner,'POST',`/session-observation-grants/${row.id}/revoke`,{})).status).toBe(200);
    await expect(db.query('UPDATE session_observation_grant SET revoked_at=NULL WHERE id=$1',[row.id])).rejects.toMatchObject({code:'23514'});
    await expect(db.query('DELETE FROM session_observation_grant WHERE id=$1',[row.id])).rejects.toMatchObject({code:'42501'});
    const events=(await db.query('SELECT * FROM event WHERE project_id=$1 ORDER BY seq',[project])).rows;
    expect((await verifyHashChain(events.map(e=>({...e,seq:Number(e.seq),timestamp:e.hashed_timestamp})))).isValid).toBe(true);
  });
});
