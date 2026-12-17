import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { gitEnv } from '../server/gateway/mirror';
import { sessionViewPath } from '../server/gateway/realMirror';
import * as database from '../server/db';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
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
    await expect(caller(['work-sessions:read','work-sessions:observe','work-sessions:close-own'])).rejects.toThrow(/dedicated observer/);
    await admin.query("UPDATE work_session SET status='closed',closed_at=now(),closed_reason='test' WHERE id=$1",[sid]);
    await reads(c,sid,200);
    expect((await v2(c,`/work-sessions/${sid}`)).body.work_session.status).toBe('closed');
  });
  it('restricts observation management to the workspace owner, including reads and observer registration', async () => {
    const sid = await session(), c = await caller();
    const path = '/session-observation-grants';
    const g = await grant(c, sid);
    expect(g.status).toBe(201);
    expect((await grant(c, sid)).status).toBe(409);
    const query = path + '?work_session_id=' + sid;
    const details = await h.api(owner, 'GET', query);
    expect(details.body.grants).toHaveLength(1);
    expect(details.body.observers).toContainEqual(expect.objectContaining({ id: c.id }));
    const registration = { name: crypto.randomUUID(), kind: 'observer', project_id: project, access: 'observer', public_key: newKey('Ed25519').publicJwk };
    for (const role of ['admin', 'viewer']) {
      const member = { userId: crypto.randomUUID(), email: crypto.randomUUID() + '@example.com' };
      expect((await h.api(owner, 'POST', '/team/invitations', { email: member.email, role })).status).toBe(201);
      expect((await h.apiAs(member, 'GET', '/team/me')).body.me.role).toBe(role);
      expect((await h.apiAs(member, 'GET', query)).status).toBe(403);
      expect((await h.apiAs(member, 'POST', path, {})).status).toBe(403);
      expect((await h.apiAs(member, 'POST', path + '/' + g.body.grant.id + '/revoke', {})).status).toBe(403);
      expect((await h.apiAs(member, 'POST', '/agents', registration)).status).toBe(403);
    }
    const created = await h.api(owner, 'POST', '/agents', registration);
    expect(created.body.agent.access).toBe('observer');
    const scopes = await db.query('SELECT allowed_scopes FROM service_principal WHERE id=$1', [created.body.agent.id]);
    expect(scopes.rows[0].allowed_scopes.sort()).toEqual(['work-sessions:observe','work-sessions:read']);
    await reads(c, sid, 200);
  });

  it('logs each allowed read once, keeps reports opt-in and removes all access on revocation', async () => {
    const c = await caller(), sid = await session(), base = '/work-sessions/' + sid;
    const path = '/session-observation-grants';
    const g = await grant(c, sid);
    expect(g.body.grant).toMatchObject({ include_evidence: false, source_path: null });
    await reads(c, sid, 200);
    expect((await v2(c, base + '/evidence')).status).toBe(404);
    expect((await v2(c, base + '/observed-source?commit=' + 'a'.repeat(40))).status).toBe(404);
    expect((await h.api(owner, 'POST', path + '/' + g.body.grant.id + '/revoke', {})).status).toBe(200);
    const params = { principal_id: c.id, work_session_id: sid, expires_at: new Date(Date.now()+600000).toISOString(), include_evidence: true };
    expect((await h.api(owner, 'POST', path, { ...params, source_path: 'src/private.txt' })).status).toBe(422);
    const full = await h.api(owner, 'POST', path, params);
    expect(full.status).toBe(201);
    const report = await v2(c, base + '/evidence');
    expect(report.status).toBe(200);
    expect(report.body).toMatchObject({ session_id: sid, submissions: [] });
    expect((await v2(c, base + '/attestations')).status).toBe(404);
    expect((await v2(c, base + '/holds')).status).toBe(404);
    for (let n=0; n<2; n++) expect((await h.api(owner,'POST',path+'/'+full.body.grant.id+'/revoke',{})).status).toBe(200);
    expect((await v2(c, base + '/evidence')).status).toBe(404);
    await reads(c, sid, 404);
    const events = (await db.query("SELECT actor_id, payload FROM event WHERE subject_id=$1 AND action='session_observation.read' ORDER BY seq",[sid])).rows;
    expect(events.map(e=>e.payload.resource)).toEqual(['session','commits','evidence']);
    expect(events.every(e=>e.actor_id==='principal:'+c.id && e.payload.principal_id===c.id)).toBe(true);
    expect(events[2].payload.grant_id).toBe(full.body.grant.id);
    expect(JSON.stringify(events)).not.toMatch(/access_token|external_context|submissions|private_key/);
  });

  it('serves only the granted regular file in a filtered accepted commit and logs no source text', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'observe-'));
    const previous = process.env.GATEWAY_DATA_DIR;
    process.env.GATEWAY_DATA_DIR = tmp;
    try {
      const sid = await session(), c = await caller(), commit = 'c'.repeat(40);
      const dir = sessionViewPath(sid);
      fs.mkdirSync(dir, { recursive: true });
      const git = (args: string[], input?: string) => execFileSync('git', args, {cwd:dir, env:gitEnv(), encoding:'utf8', input}).trim();
      git(['init','--bare','--quiet']);
      const blob = git(['hash-object','-w','--stdin'], 'export const sample = 42;\n');
      const tree = git(['mktree'], '100644 blob ' + blob + '\tapp.ts\n');
      const root = git(['mktree'], '040000 tree ' + tree + '\tsrc\n');
      const view = git(['-c','user.name=Test','-c','user.email=test@example.com','commit-tree',root,'-m','test']);
      const decision = await h.api(owner,'POST','/projects/'+project+'/work-sessions/'+sid+'/approve',{});
      expect(decision.status).toBe(200);
      await admin.query("UPDATE work_session SET status='active' WHERE id=$1",[sid]);
      await admin.query("INSERT INTO session_commit (work_session_id,view_sha,real_sha,parent_view_sha,declared_author) VALUES ($1,$2,$3,$4,'test')",[sid,view,commit,'a'.repeat(40)]);
      const issue = (source_path:string) => h.api(owner,'POST','/session-observation-grants',{
        principal_id:c.id,work_session_id:sid,expires_at:new Date(Date.now()+600000).toISOString(),source_path
      });
      for (const p of ['other.txt','src/../other.txt','src/**','src/./app.ts']) expect((await issue(p)).status).toBe(422);
      const grant = await issue('src/app.ts');
      expect(grant.status).toBe(201);
      const url = '/work-sessions/'+sid+'/observed-source?commit=';
      expect((await v2(c,url+'a'.repeat(40))).status).toBe(404);
      expect((await v2(c,url+commit+'&path=secret')).status).toBe(400);
      const r = await v2(c,url+commit);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({path:'src/app.ts',commit,text:'export const sample = 42;\n'});
      expect(r.body.sha256).toBe(crypto.createHash('sha256').update(r.body.text).digest('hex'));
      await admin.query("UPDATE work_session SET status='closed',closed_at=now(),closed_reason='test' WHERE id=$1",[sid]);
      expect((await v2(c,url+commit)).status).toBe(404);
      const log = (await db.query("SELECT payload FROM event WHERE subject_id=$1 AND action='session_observation.read'",[sid])).rows;
      expect(log).toHaveLength(1);
      expect(log[0].payload).toEqual({resource:'source',principal_id:c.id,grant_id:grant.body.grant.id,commit,path:'src/app.ts'});
    } finally {
      if (previous === undefined) delete process.env.GATEWAY_DATA_DIR;
      else process.env.GATEWAY_DATA_DIR = previous;
      fs.rmSync(tmp, { recursive:true, force:true });
    }
  });

  it('withholds the response if the project read cannot be recorded', async () => {
    const sid = await session(), c = await caller();
    expect((await grant(c,sid)).status).toBe(201);
    const failure = vi.spyOn(database, 'insertEvent').mockRejectedValueOnce(new Error('test audit unavailable'));
    try {
      const r = await v2(c,'/work-sessions/'+sid);
      expect(r.status).toBe(500);
      expect(r.body.work_session).toBeUndefined();
    } finally { failure.mockRestore(); }
    expect((await v2(c,'/work-sessions/'+sid)).status).toBe(200);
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
