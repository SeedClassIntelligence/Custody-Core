import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { getAdminPool, getDbPool, runMigrations } from '../server/db';
import { assertPoolTargetsTestDb } from './support/safety';
import { startHarness, Harness } from './support/apiHarness';
import { newKey } from './support/principalKeys';

/** Roles per project (docs/WORKSPACE.md): people limited to some projects, viewers who are admin of one, and who may change what. */
describe('Roles per project', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let h: Harness;
  let owner: any;
  let projA = '', projB = '', repoA = '', repoB = '';
  const person = (label: string) => ({ userId: `user-${crypto.randomUUID()}`, email: `${label}-${crypto.randomBytes(3).toString('hex')}@example.com`, displayName: label });
  type P = ReturnType<typeof person>;
  const as = (p: P, method: string, path: string, body?: unknown) => h.apiAs(p, method, path, body);
  const ownerApi = (method: string, path: string, body?: unknown) => h.api(owner, method, path, body);
  const memberId = async (p: P) => (await db.query('SELECT id FROM workspace_member WHERE email = lower($1)', [p.email])).rows[0].id as string;
  /** Invited with `role` and optional project entries, and signed in once so they have joined. */
  async function joined(role: 'admin' | 'viewer' | 'projects', projects?: Array<{ project_id: string; role: string }>) {
    const p = person(role);
    const r = await ownerApi('POST', '/team/invitations', { email: p.email, role, ...(projects ? { projects } : {}) });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await as(p, 'GET', '/team/me')).body.me.role).toBe(role);
    return p;
  }
  const door = (project: string, repo: string, email = 'dev@example.com') => ({
    developer_email: email, job_description: 'Fix it', rights_type: 'contribute', expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(), repositories: [{ repository_id: repo, access: 'read' }]
  });
  const agentBody = (project: string) => ({ name: `agent-${crypto.randomUUID().slice(0, 6)}`, kind: 'cursor', project_id: project, access: 'look_only', public_key: newKey('ES256').publicJwk });
  const events = async (action: string) => (await admin.query(`SELECT payload FROM account_event WHERE account_id = $1 AND action = $2 ORDER BY seq`, [owner.userId, action])).rows;

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    h = await startHarness();
    owner = await h.newCreator('owner');
    const mk = async (name: string, n: string) => {
      const p = (await db.query(`INSERT INTO project (creator_id, name, purpose) VALUES ($1, $2, 'x') RETURNING id`, [owner.id, name])).rows[0].id as string;
      const r = (await db.query(`INSERT INTO repository (project_id, github_repo_id, full_name) VALUES ($1, $2, $3) RETURNING id`, [p, n, `org/app-${n}`])).rows[0].id as string;
      return [p, r];
    };
    [projA, repoA] = await mk('Project A', '11');
    [projB, repoB] = await mk('Project B', '12');
  }, 120_000);
  afterAll(async () => {
    await h?.stop();
  });

  describe('a person limited to some projects', () => {
    it('sees only those projects, as a viewer, and finds the others "not found"', async () => {
      const p = await joined('projects', [{ project_id: projA, role: 'viewer' }]);
      const list = await as(p, 'GET', '/projects');
      expect(list.body.projects.map((x: any) => x.id)).toEqual([projA]);
      expect((await ownerApi('GET', '/projects')).body.projects.map((x: any) => x.id)).toEqual(expect.arrayContaining([projA, projB]));
      expect((await as(p, 'GET', `/projects/${projA}/doors`)).status).toBe(200);
      const hidden = await as(p, 'GET', `/projects/${projB}/doors`);
      expect(hidden.status).toBe(404);
      expect(hidden.body.error).toBe('No such project.');
      expect((await as(p, 'GET', `/projects/${projB}/repositories/${repoB}/history`)).status).toBe(404);
      expect((await as(p, 'POST', `/projects/${projB}/doors`, door(projB, repoB))).status).toBe(404); // not even a hint that it exists
      for (const [method, path] of [['POST', `/projects/${projA}/doors`], ['POST', `/projects/${projA}/repositories/${repoA}/restore`]] as const) {
        const r = await as(p, method, path, {});
        expect([r.status, r.body.code], `${method} ${path}`).toEqual([403, 'viewer_read_only']);
      }
      expect((await as(p, 'GET', `/projects/${projA}/snapshots/${crypto.randomUUID()}/bundle`)).body.code).toBe('viewer_no_downloads');
    });

    it('cannot reach anything about the whole workspace: the team, integrations, GitHub, claiming a project', async () => {
      const p = await joined('projects', [{ project_id: projA, role: 'viewer' }]);
      for (const [method, path] of [['GET', '/team'], ['GET', '/webhook-endpoints'], ['GET', '/attestation-authorities'], ['GET', '/github'], ['POST', '/projects'], ['POST', '/team/invitations'], ['GET', '/something-new']] as const) {
        const r = await as(p, method, path, method === 'POST' ? {} : undefined);
        expect([r.status, r.body.code], `${method} ${path}`).toEqual([403, 'no_access']);
      }
      const mine = await as(p, 'GET', '/team/me');
      expect(mine.status).toBe(200);
      expect(mine.body.me.projects).toEqual([{ project_id: projA, role: 'viewer' }]); // so the screens know where they can change things
    });

    it('with no projects yet sees nothing; and being added later takes effect at once', async () => {
      const p = await joined('projects');
      expect((await as(p, 'GET', '/projects')).body.projects).toEqual([]);
      expect((await as(p, 'GET', `/projects/${projA}/doors`)).status).toBe(404);
      const id = await memberId(p);
      expect((await ownerApi('POST', `/team/members/${id}/projects`, { projects: [{ project_id: projA, role: 'viewer' }] })).status).toBe(200);
      expect((await as(p, 'GET', `/projects/${projA}/doors`)).status).toBe(200);
      expect((await ownerApi('POST', `/team/members/${id}/projects`, { projects: [] })).status).toBe(200);
      expect((await as(p, 'GET', `/projects/${projA}/doors`)).status).toBe(404);
    });

    it('can be admin of one project: change it, share it, connect and manage an agent for it, and nothing else', async () => {
      const p = await joined('projects', [{ project_id: projA, role: 'admin' }]);
      const made = await as(p, 'POST', `/projects/${projA}/doors`, door(projA, repoA));
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      expect((await as(p, 'POST', `/projects/${projB}/doors`, door(projB, repoB))).status).toBe(404);
      const agent = await as(p, 'POST', '/agents', agentBody(projA));
      expect(agent.status, JSON.stringify(agent.body)).toBe(201);
      const other = await as(p, 'POST', '/agents', agentBody(projB));
      expect([other.status, other.body.code]).toEqual([403, 'no_access']);
      expect((await as(p, 'POST', `/agents/${agent.body.agent.id}/pause`, {})).body.agent.status).toBe('suspended');
      // An agent of the other project is not theirs: not listed, not readable, not changeable.
      const theirs = await ownerApi('POST', '/agents', agentBody(projB));
      expect(theirs.status).toBe(201);
      expect((await as(p, 'GET', '/agents')).body.agents.map((a: any) => a.id)).toEqual([agent.body.agent.id]);
      expect((await as(p, 'GET', `/agents/${theirs.body.agent.id}`)).status).toBe(404);
      expect((await as(p, 'POST', `/agents/${theirs.body.agent.id}/disconnect`, {})).status).toBe(403);
      // It is recorded under their own name.
      const ev = (await db.query(`SELECT payload FROM event WHERE project_id = $1 AND action = 'door.created' AND subject_id = $2`, [projA, made.body.door.id])).rows[0];
      expect(ev.payload.acting_member.email).toBe(p.email.toLowerCase());
    });
  });

  describe('a viewer who is admin of one project', () => {
    it('can only look at the other projects, and can change that one', async () => {
      const p = await joined('viewer', [{ project_id: projA, role: 'admin' }]);
      expect((await as(p, 'GET', '/projects')).body.projects.length).toBeGreaterThanOrEqual(2); // a viewer sees every project
      expect((await as(p, 'GET', `/projects/${projB}/doors`)).status).toBe(200);
      expect((await as(p, 'POST', `/projects/${projB}/doors`, door(projB, repoB))).body.code).toBe('viewer_read_only');
      expect((await as(p, 'POST', `/projects/${projA}/doors`, door(projA, repoA))).status).toBe(201);
      expect((await as(p, 'POST', '/team/invitations', { email: 'x@example.com', role: 'viewer' })).body.code).toBe('viewer_read_only'); // the team is still not theirs
    });
  });

  describe('who may change access', () => {
    it('only the owner makes or removes an admin of a project; admins can add and remove viewing access', async () => {
      const a = await joined('admin');
      const v = await joined('projects');
      const vId = await memberId(v);
      const asAdmin = (projects: any) => as(a, 'POST', `/team/members/${vId}/projects`, { projects });
      expect((await asAdmin([{ project_id: projA, role: 'viewer' }])).status).toBe(200);
      const denied = await asAdmin([{ project_id: projA, role: 'admin' }]);
      expect([denied.status, denied.body.code]).toEqual([403, 'forbidden']);
      expect((await ownerApi('POST', `/team/members/${vId}/projects`, { projects: [{ project_id: projA, role: 'admin' }, { project_id: projB, role: 'viewer' }] })).status).toBe(200);
      // An admin can keep editing the viewing part while the owner's admin grant stays as it is...
      expect((await asAdmin([{ project_id: projA, role: 'admin' }])).status).toBe(200);
      // ...but cannot take it away.
      expect((await asAdmin([{ project_id: projA, role: 'viewer' }])).status).toBe(403);
      expect((await asAdmin([])).status).toBe(403);
      expect((await as(v, 'GET', '/projects')).body.projects.map((x: any) => x.id)).toEqual([projA]);
      // Inviting with an admin entry is the owner's too.
      const q = person('q');
      expect((await as(a, 'POST', '/team/invitations', { email: q.email, role: 'projects', projects: [{ project_id: projA, role: 'admin' }] })).status).toBe(403);
      expect((await as(a, 'POST', '/team/invitations', { email: q.email, role: 'projects', projects: [{ project_id: projA, role: 'viewer' }] })).status).toBe(201);
    });

    it('refuses bad lists: another workspace\'s project, unknown roles, duplicates, an admin\'s own list', async () => {
      const v = await joined('projects');
      const vId = await memberId(v);
      const stranger = await h.newCreator('stranger'); // another workspace entirely
      const foreign = (await db.query(`INSERT INTO project (creator_id, name, purpose) VALUES ($1, 'Foreign', 'x') RETURNING id`, [stranger.id])).rows[0].id;
      const set = (projects: any) => ownerApi('POST', `/team/members/${vId}/projects`, { projects });
      expect((await set([{ project_id: foreign, role: 'viewer' }])).status).toBe(404);
      expect((await set([{ project_id: projA, role: 'owner' }])).status).toBe(400);
      expect((await set([{ project_id: projA, role: 'viewer' }, { project_id: projA, role: 'viewer' }])).status).toBe(400);
      expect((await set([{ project_id: 'nope', role: 'viewer' }])).status).toBe(400);
      expect((await set([{ project_id: projA, role: 'viewer', extra: 1 }])).status).toBe(400);
      expect((await ownerApi('POST', `/team/members/${vId}/projects`, {})).status).toBe(400);
      const a = await joined('admin');
      const aId = await memberId(a);
      expect((await ownerApi('POST', `/team/members/${aId}/projects`, { projects: [] })).status).toBe(409);
      expect((await ownerApi('POST', '/team/invitations', { email: person('z').email, role: 'admin', projects: [{ project_id: projA, role: 'viewer' }] })).status).toBe(400);
      await expect(admin.query(`INSERT INTO project_member (project_id, member_id, role) VALUES ($1, $2, 'viewer')`, [projA, aId])).rejects.toThrow(/same workspace|already an admin/);
      await expect(admin.query(`INSERT INTO project_member (project_id, member_id, role) VALUES ($1, $2, 'viewer')`, [foreign, vId])).rejects.toThrow(/same workspace/);
    });

    it('changing a role keeps things consistent, and every change is recorded with who made it and what it was', async () => {
      const p = await joined('projects', [{ project_id: projA, role: 'viewer' }]);
      const id = await memberId(p);
      expect((await ownerApi('POST', `/team/members/${id}/role`, { role: 'viewer' })).body.member.role).toBe('viewer');
      expect((await as(p, 'GET', `/projects/${projB}/doors`)).status).toBe(200); // now a viewer of everything
      expect((await ownerApi('POST', `/team/members/${id}/role`, { role: 'admin' })).body.member.role).toBe('admin');
      expect((await db.query('SELECT 1 FROM project_member WHERE member_id = $1', [id])).rowCount).toBe(0); // an admin needs no entries
      expect((await as(p, 'POST', `/projects/${projB}/doors`, door(projB, repoB))).status).toBe(201);
      const team = (await ownerApi('GET', '/team')).body.members.find((m: any) => m.id === id);
      expect(team).toMatchObject({ role: 'admin', projects: [] });
      const changed = await events('workspace.member_projects_changed');
      expect(changed.length).toBeGreaterThan(0);
      const invited = (await events('workspace.member_invited')).find((e) => e.payload.email === p.email.toLowerCase())!;
      expect(invited.payload.projects).toEqual([{ project_id: projA, role: 'viewer' }]);
    });

    it('shows each person\'s project access in the team list', async () => {
      const p = await joined('projects', [{ project_id: projA, role: 'viewer' }, { project_id: projB, role: 'admin' }]);
      const row = (await ownerApi('GET', '/team')).body.members.find((m: any) => m.email === p.email.toLowerCase());
      expect(row.role).toBe('projects');
      expect(row.projects).toEqual(expect.arrayContaining([{ project_id: projA, role: 'viewer' }, { project_id: projB, role: 'admin' }]));
    });
  });
});
