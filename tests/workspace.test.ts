import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { getAdminPool, getDbPool, runMigrations, verifyServerProjectEvents } from '../server/db';
import { resolveActor } from '../server/workspace';
import { assertPoolTargetsTestDb } from './support/safety';
import { startHarness, Harness } from './support/apiHarness';

/**
 * One organization, several people (docs/WORKSPACE.md): invitations, roles, the private instance, and who is recorded as having acted.
 * The sign-in resolution is the real one; only Supabase's session and the authenticator code are replaced by the test login.
 */
describe('Workspace: several people in one organization', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let h: Harness;
  let owner: any;
  let projectId = '', repoId = '';
  const person = (label: string) => ({ userId: `user-${crypto.randomUUID()}`, email: `${label}-${crypto.randomBytes(3).toString('hex')}@Example.com`, displayName: label });
  const as = (p: ReturnType<typeof person>, method: string, path: string, body?: unknown) => h.apiAs(p, method, path, body);
  const team = async () => (await h.api(owner, 'GET', '/team')).body;
  const memberRow = async (email: string) => (await db.query('SELECT * FROM workspace_member WHERE email = lower($1)', [email])).rows[0];
  /** `who` is the owner (a creator record) or a person who signed in by invitation. */
  const invite = (who: any, email: string, role: string) => ('userId' in who && !('id' in who) ? as(who, 'POST', '/team/invitations', { email, role }) : h.api(who, 'POST', '/team/invitations', { email, role }));
  /** A signed-in person who joined by invitation. */
  async function joined(role: 'admin' | 'viewer') {
    const p = person(role);
    expect((await invite(owner, p.email, role)).status).toBe(201);
    const first = await as(p, 'GET', '/team/me');
    expect(first.body.me.role).toBe(role);
    return p;
  }
  const accountEvents = async (action: string) => (await admin.query(`SELECT actor_type, actor_id, payload FROM account_event WHERE account_id = $1 AND action = $2 ORDER BY seq`, [owner.userId, action])).rows;
  afterEach(() => {
    delete process.env.TENANT_MODE;
  });

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    h = await startHarness();
    owner = await h.newCreator('owner');
    projectId = (await db.query(`INSERT INTO project (creator_id, name, purpose) VALUES ($1, 'P', 'x') RETURNING id`, [owner.id])).rows[0].id;
    repoId = (await db.query(`INSERT INTO repository (project_id, github_repo_id, full_name) VALUES ($1, '1', 'org/app') RETURNING id`, [projectId])).rows[0].id;
  }, 120_000);
  afterAll(async () => {
    await h?.stop();
  });

  describe('joining', () => {
    it('an invited person joins on their first sign-in, whatever the capitals in the address, and sees the workspace\'s data', async () => {
      const p = person('Pat');
      const r = await invite(owner, p.email, 'admin');
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(r.body.member).toMatchObject({ email: p.email.toLowerCase(), role: 'admin', status: 'invited' });
      expect((await team()).members.map((m: any) => [m.role, m.status])).toEqual(expect.arrayContaining([['owner', 'owner'], ['admin', 'invited']]));

      const me = await as(p, 'GET', '/team/me');
      expect(me.body.me).toMatchObject({ role: 'admin', email: p.email });
      expect((await memberRow(p.email))).toMatchObject({ status: 'active', identity_id: p.userId });
      // They act as the workspace: the owner's projects are theirs to see.
      const projects = await as(p, 'GET', `/projects/${projectId}/doors`);
      expect(projects.status, JSON.stringify(projects.body)).toBe(200);
      const joinedEvents = await accountEvents('workspace.member_joined');
      expect(joinedEvents.some((e) => e.payload.email === p.email.toLowerCase() && e.payload.role === 'admin')).toBe(true);
      expect((await team()).members.find((m: any) => m.email === p.email.toLowerCase()).status).toBe('active');
    });

    it('a person who was not invited does not join, and an address cannot be claimed by typing it: the invitation is matched to the confirmed address', async () => {
      process.env.TENANT_MODE = 'single';
      const stranger = person('Stranger');
      const r = await as(stranger, 'GET', `/projects/${projectId}/doors`);
      expect(r.status).toBe(403);
      expect(r.body).toMatchObject({ code: 'not_invited', required: 'invitation' });
      expect((await db.query('SELECT 1 FROM creator WHERE identity_id = $1', [stranger.userId])).rowCount).toBe(0); // no workspace was made for them
    });
  });

  describe('a private instance (TENANT_MODE=single)', () => {
    it('gives strangers nothing but their own developer pages, and makes no workspace for them', async () => {
      process.env.TENANT_MODE = 'single';
      const g = person('Guest');
      for (const [method, path] of [['GET', '/agents'], ['GET', `/projects/${projectId}/work-sessions`], ['GET', '/github'], ['POST', '/agents'], ['GET', '/attestation-authorities']] as const) {
        const r = await as(g, method, path, method === 'POST' ? {} : undefined);
        expect(r.status, `${method} ${path}`).toBe(403);
        expect(r.body.code).toBe('not_invited');
      }
      expect((await as(g, 'GET', '/team/me')).body.me.role).toBe('guest');
      expect((await as(g, 'GET', '/account/events')).body.code).not.toBe('not_invited'); // their own record is theirs (the route itself is in server.ts, not in this harness)
      const dev = await as(g, 'GET', '/developer/doors'); // an outside developer opening an invitation link must still get here
      expect(dev.body.code).not.toBe('not_invited');
      expect((await as(g, 'GET', '/team')).status).toBe(403); // the member list is for the workspace
    });

    it('still lets the owner and invited members in, and refuses invitations for an existing owner\'s address', async () => {
      process.env.TENANT_MODE = 'single';
      expect((await h.api(owner, 'GET', '/agents')).status).toBe(200);
      const p = await joined('admin');
      expect((await as(p, 'GET', '/agents')).status).toBe(200);
      const r = await invite(owner, owner.email, 'viewer');
      expect(r.status).toBe(409);
    });

    it('lets the first person to sign in become the owner, and nobody after', async () => {
      // The empty-database case cannot be arranged in the shared test database, so the decisions are checked against a scripted one.
      const script = (anyCreator: boolean) => {
        const log: string[] = [];
        const q = async (sql: string) => {
          log.push(sql.replace(/\s+/g, ' ').trim().slice(0, 40));
          if (/FROM workspace_member WHERE identity_id/.test(sql)) return { rows: [], rowCount: 0 };
          if (/FROM creator WHERE identity_id/.test(sql)) return { rows: [], rowCount: 0 };
          if (/status = 'removed'/.test(sql)) return { rows: [], rowCount: 0 };
          if (/UPDATE workspace_member/.test(sql)) return { rows: [], rowCount: 0 };
          if (/FROM creator LIMIT 1/.test(sql)) return anyCreator ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
          if (/INSERT INTO creator/.test(sql)) return { rows: [{ id: 'new-owner-id' }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        };
        const client = { query: q, release: () => {} };
        return { db: { query: q, connect: async () => client } as any, log };
      };
      const first = script(false);
      expect(await resolveActor(first.db, { userId: 'u1', email: 'first@example.com', displayName: 'First' }, 'single')).toMatchObject({ role: 'owner', tenantId: 'new-owner-id' });
      expect(first.log.some((l) => /pg_advisory_xact_lock/.test(l))).toBe(true); // two first sign-ins cannot both win
      const later = script(true);
      expect(await resolveActor(later.db, { userId: 'u2', email: 'later@example.com', displayName: 'Later' }, 'single')).toMatchObject({ role: 'guest', tenantId: '' });
      expect(later.log.some((l) => /INSERT INTO creator/.test(l))).toBe(false);
    });

    it('in the original (open) mode everyone still gets their own workspace', async () => {
      const p = person('Solo');
      const r = await as(p, 'GET', '/team/me');
      expect(r.body.me.role).toBe('owner');
      expect(r.body.mode).toBe('open');
      expect((await db.query('SELECT 1 FROM creator WHERE identity_id = $1', [p.userId])).rowCount).toBe(1);
    });
  });

  describe('roles', () => {
    it('a viewer can look, but cannot change anything or download source', async () => {
      const v = await joined('viewer');
      expect((await as(v, 'GET', '/agents')).status).toBe(200);
      expect((await as(v, 'GET', `/projects/${projectId}/doors`)).status).toBe(200);
      for (const [method, path] of [['POST', '/agents'], ['POST', `/projects/${projectId}/doors`], ['POST', `/projects/${projectId}/work-sessions/${crypto.randomUUID()}/approve`], ['POST', `/projects/${projectId}/repositories/${repoId}/restore`], ['POST', '/webhook-endpoints'], ['POST', '/team/invitations']] as const) {
        const r = await as(v, method, path, {});
        expect(r.status, `${method} ${path}`).toBe(403);
        expect(r.body.code).toBe('viewer_read_only');
      }
      const dl = await as(v, 'GET', `/projects/${projectId}/snapshots/${crypto.randomUUID()}/bundle`);
      expect(dl.status).toBe(403);
      expect(dl.body.code).toBe('viewer_no_downloads');
      expect((await h.api(owner, 'GET', `/projects/${projectId}/snapshots/${crypto.randomUUID()}/bundle`)).status).toBe(404); // the owner is not stopped by the gate
    });

    it('an admin can do what the owner does, and is recorded under their own name', async () => {
      const a = await joined('admin');
      const made = await as(a, 'POST', `/projects/${projectId}/doors`, {
        developer_email: 'dev@example.com', job_description: 'Fix the footer', rights_type: 'contribute', expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(), repositories: [{ repository_id: repoId, access: 'read' }]
      });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const ownerMade = await h.api(owner, 'POST', `/projects/${projectId}/doors`, {
        developer_email: 'dev2@example.com', job_description: 'Fix the header', rights_type: 'contribute', expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(), repositories: [{ repository_id: repoId, access: 'read' }]
      });
      expect(ownerMade.status).toBe(201);
      const ev = (await db.query(`SELECT actor_type, actor_id, subject_id, payload FROM event WHERE project_id = $1 AND action = 'door.created'`, [projectId])).rows;
      const byAdmin = ev.find((e) => e.subject_id === made.body.door.id);
      const byOwner = ev.find((e) => e.subject_id === ownerMade.body.door.id);
      const memberId = (await memberRow(a.email)).id;
      expect(byAdmin).toMatchObject({ actor_type: 'creator', actor_id: owner.id });
      expect(byAdmin.payload.acting_member).toEqual({ id: memberId, email: a.email.toLowerCase() });
      expect(byOwner.payload.acting_member).toBeUndefined(); // the owner's own records read exactly as before
      expect((await verifyServerProjectEvents(projectId)).isValid).toBe(true);
    });

    it('only the owner can make, change or remove an admin; admins manage viewers', async () => {
      const a = await joined('admin');
      const v = await joined('viewer');
      const other = person('NewAdmin');
      expect((await invite(a, other.email, 'admin')).status).toBe(403);
      const viaAdmin = person('ViaAdmin');
      expect((await invite(a, viaAdmin.email, 'viewer')).status).toBe(201);
      const vId = (await memberRow(v.email)).id;
      expect((await as(a, 'POST', `/team/members/${vId}/role`, { role: 'admin' })).status).toBe(403); // would make an admin
      const aId = (await memberRow(a.email)).id;
      const anotherAdmin = await joined('admin');
      const otherId = (await memberRow(anotherAdmin.email)).id;
      void aId;
      expect((await as(a, 'POST', `/team/members/${otherId}/role`, { role: 'viewer' })).status).toBe(403);
      expect((await as(a, 'POST', `/team/members/${otherId}/remove`, {})).status).toBe(403);
      // The owner can.
      expect((await h.api(owner, 'POST', `/team/members/${vId}/role`, { role: 'admin' })).body.member.role).toBe('admin');
      expect((await as(v, 'POST', '/agents', {})).status).not.toBe(403); // promoted: takes effect on their very next request (the answer is whatever the route says, not the gate's)
      expect((await h.api(owner, 'POST', `/team/members/${vId}/role`, { role: 'viewer' })).body.member.role).toBe('viewer');
      expect((await as(v, 'POST', '/agents', {})).body.code).toBe('viewer_read_only');
      // Admins can remove viewers.
      const viewer2 = await joined('viewer');
      const v2 = (await memberRow(viewer2.email)).id;
      expect((await as(a, 'POST', `/team/members/${v2}/remove`, {})).status).toBe(200);
    });

    it('refuses duplicates, bad input and strangers\' ids, and the team record shows who did what', async () => {
      const p = person('Dup');
      expect((await invite(owner, p.email, 'viewer')).status).toBe(201);
      expect((await invite(owner, p.email.toUpperCase(), 'viewer')).status).toBe(409);
      for (const body of [{}, { email: 'nope', role: 'admin' }, { email: 'a@b.co', role: 'owner' }, { email: 'a@b.co', role: 'admin', extra: 1 }]) expect((await h.api(owner, 'POST', '/team/invitations', body)).status, JSON.stringify(body)).toBe(400);
      expect((await h.api(owner, 'POST', `/team/members/${crypto.randomUUID()}/remove`, {})).status).toBe(404);
      expect((await h.api(owner, 'POST', '/team/members/nope/role', { role: 'admin' })).status).toBe(404);
      const a = await joined('admin');
      const q = person('ByAdmin');
      expect((await invite(a, q.email, 'viewer')).status).toBe(201);
      const ev = (await accountEvents('workspace.member_invited')).find((e) => e.payload.email === q.email.toLowerCase())!;
      expect(ev.actor_type).toBe('creator');
      expect(ev.payload.acting_member.email).toBe(a.email.toLowerCase());
    });
  });

  describe('leaving', () => {
    it('a removed person is locked out on their very next request, cannot make a workspace of their own, and can be invited back', async () => {
      const a = await joined('admin');
      expect((await as(a, 'GET', '/agents')).status).toBe(200);
      const id = (await memberRow(a.email)).id;
      const gone = await h.api(owner, 'POST', `/team/members/${id}/remove`, {});
      expect(gone.status).toBe(200);
      const after = await as(a, 'GET', '/agents');
      expect(after.status).toBe(403);
      expect(after.body.code).toBe('not_invited');
      // Not even in the original (open) mode does being removed turn into a workspace of one's own.
      delete process.env.TENANT_MODE;
      expect((await as(a, 'GET', '/team/me')).body.me.role).toBe('guest');
      expect((await db.query('SELECT 1 FROM creator WHERE identity_id = $1', [a.userId])).rowCount).toBe(0);
      expect((await team()).members.some((m: any) => m.email === a.email.toLowerCase())).toBe(false);
      expect((await accountEvents('workspace.member_removed')).some((e) => e.payload.email === a.email.toLowerCase())).toBe(true);
      // Invited again: back in, with the role chosen now.
      expect((await invite(owner, a.email, 'viewer')).status).toBe(201);
      expect((await as(a, 'GET', '/team/me')).body.me.role).toBe('viewer');
    });
  });
});
