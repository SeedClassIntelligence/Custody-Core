import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { getAdminPool, getDbPool, runMigrations, verifyServerProjectEvents } from '../server/db';
import { PRESETS, pagesNameFor } from '../server/sites';
import { assertPoolTargetsTestDb } from './support/safety';
import { startHarness, Harness } from './support/apiHarness';
import { startCloudflareStandIn, CloudflareStandIn } from './support/cloudflareStandIn';

/** Sites (docs/SITES.md), against a stand-in for Cloudflare that checks the token the way Cloudflare does and records what it was sent. */
describe('Sites: publishing a project to Cloudflare Pages', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let h: Harness;
  let cf: CloudflareStandIn;
  let owner: any;
  let projectId = '', repoId = '';
  const saved = { ...process.env };
  const person = (label: string) => ({ userId: `user-${crypto.randomUUID()}`, email: `${label}-${crypto.randomBytes(3).toString('hex')}@example.com`, displayName: label });
  const connect = (token = cf.token, accountId = cf.accountId, who = owner) => h.api(who, 'POST', '/cloudflare', { account_id: accountId, api_token: token });
  const site = (p = projectId) => h.api(owner, 'GET', `/projects/${p}/site`);
  const events = async (like: string) => (await db.query(`SELECT action, payload FROM event WHERE project_id = $1 AND action LIKE $2 ORDER BY seq`, [projectId, like])).rows;

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    process.env.MFA_ENCRYPTION_KEY = process.env.MFA_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
    expect((await runMigrations()).success).toBe(true);
    cf = await startCloudflareStandIn();
    process.env.CLOUDFLARE_API_BASE = cf.base;
    h = await startHarness();
    owner = await h.newCreator('site-owner');
    projectId = (await db.query(`INSERT INTO project (creator_id, name, purpose, status) VALUES ($1, 'My Shop & Co!', 'x', 'active') RETURNING id`, [owner.id])).rows[0].id;
    repoId = (await db.query(`INSERT INTO repository (project_id, github_repo_id, full_name, default_branch) VALUES ($1, '99', 'acme/shop', 'main') RETURNING id`, [projectId])).rows[0].id;
  }, 120_000);
  afterAll(async () => {
    await h?.stop();
    await cf?.stop();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  });

  it('names Cloudflare projects safely and knows its kinds of site', () => {
    for (const n of ['My Shop & Co!', '###', 'a'.repeat(300), 'ünï-cödé']) expect(pagesNameFor(n), n).toMatch(/^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]$/);
    expect(Object.keys(PRESETS)).toEqual(['static', 'vite', 'create_react_app', 'astro', 'next_export', 'custom']);
  });

  describe('connecting Cloudflare', () => {
    it('starts not connected, and refuses bad input, a wrong token and a wrong account without storing anything', async () => {
      expect((await site()).body).toMatchObject({ connected: false, site: null });
      for (const body of [undefined, {}, { account_id: 'x', api_token: cf.token }, { account_id: cf.accountId, api_token: 'short' }, { account_id: cf.accountId, api_token: cf.token, extra: 1 }]) {
        expect((await h.api(owner, 'POST', '/cloudflare', body)).status, JSON.stringify(body)).toBe(400);
      }
      const wrong = await connect('not-the-right-token-0123456789');
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('cloudflare_unauthorized');
      expect(wrong.body.error).toMatch(/Cloudflare Pages: Edit/);
      expect((await connect(cf.token, 'b'.repeat(32))).status).toBe(422);
      expect((await db.query('SELECT 1 FROM cloudflare_connection WHERE creator_id = $1', [owner.id])).rowCount).toBe(0);
    });

    it('stores the token sealed, shows only its last four characters, and never records or returns it', async () => {
      const r = await connect();
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.connection).toEqual({ account_id: cf.accountId, token_hint: cf.token.slice(-4) });
      const row = (await db.query('SELECT token_sealed FROM cloudflare_connection WHERE creator_id = $1', [owner.id])).rows[0];
      expect(row.token_sealed).not.toContain(cf.token);
      expect(JSON.stringify((await h.api(owner, 'GET', '/cloudflare')).body)).not.toContain(cf.token);
      expect(JSON.stringify((await site()).body)).not.toContain(cf.token);
      const acct = (await admin.query(`SELECT payload FROM account_event WHERE account_id = $1 AND action = 'account.cloudflare_connected'`, [owner.userId])).rows;
      expect(acct).toHaveLength(1);
      expect(JSON.stringify(acct)).not.toContain(cf.token);
      expect(acct[0].payload).toMatchObject({ account_id: cf.accountId, token_hint: cf.token.slice(-4) });
      // The token only ever went to Cloudflare in the Authorization header.
      expect(cf.requests.every((q) => q.auth === `Bearer ${cf.token}` || q.auth === 'Bearer not-the-right-token-0123456789')).toBe(true);
    });

    it('cannot be opened by another workspace\'s row: a sealed token moved to someone else does not decrypt', async () => {
      const other = await h.newCreator('site-other');
      const sealed = (await db.query('SELECT token_sealed FROM cloudflare_connection WHERE creator_id = $1', [owner.id])).rows[0].token_sealed;
      await db.query('INSERT INTO cloudflare_connection (creator_id, account_id, token_sealed, token_hint) VALUES ($1, $2, $3, $4)', [other.id, cf.accountId, sealed, 'abcd']);
      const p2 = (await db.query(`INSERT INTO project (creator_id, name, purpose, status) VALUES ($1, 'Theirs', 'x', 'active') RETURNING id`, [other.id])).rows[0].id;
      const r2 = (await db.query(`INSERT INTO repository (project_id, github_repo_id, full_name) VALUES ($1, '98', 'acme/theirs') RETURNING id`, [p2])).rows[0].id;
      const made = await h.api(other, 'POST', `/projects/${p2}/site`, { repository_id: r2, preset: 'static' });
      expect([made.status, made.body.code]).toEqual([409, 'token_unreadable']);
    });
  });

  describe('a site', () => {
    it('is refused to anyone but the owner or a workspace admin, and for other people\'s projects', async () => {
      const stranger = await h.newCreator('site-stranger');
      expect((await h.api(stranger, 'GET', `/projects/${projectId}/site`)).status).toBe(404);
      expect((await h.api(stranger, 'POST', `/projects/${projectId}/site`, { repository_id: repoId, preset: 'static' })).status).toBe(404);
      const v = person('viewer');
      expect((await h.api(owner, 'POST', '/team/invitations', { email: v.email, role: 'viewer' })).status).toBe(201);
      expect((await h.apiAs(v, 'GET', '/team/me')).status).toBe(200);
      expect((await h.apiAs(v, 'POST', `/projects/${projectId}/site`, { repository_id: repoId, preset: 'static' })).body.code).toBe('viewer_read_only');
      expect((await h.apiAs(v, 'GET', `/projects/${projectId}/site`)).status).toBe(200); // looking is fine
      const pa = person('projadmin');
      expect((await h.api(owner, 'POST', '/team/invitations', { email: pa.email, role: 'projects', projects: [{ project_id: projectId, role: 'admin' }] })).status).toBe(201);
      expect((await h.apiAs(pa, 'GET', '/team/me')).status).toBe(200);
      expect((await h.apiAs(pa, 'POST', `/projects/${projectId}/site`, { repository_id: repoId, preset: 'static' })).body.code).toBe('forbidden');
      expect((await h.apiAs(pa, 'POST', '/cloudflare', { account_id: cf.accountId, api_token: cf.token })).status).toBe(403); // the workspace's own gate: not theirs to reach
    });

    it('refuses bad input before asking Cloudflare anything', async () => {
      const before = cf.requests.length;
      for (const body of [undefined, {}, { repository_id: repoId }, { repository_id: repoId, preset: 'nope' }, { repository_id: 'x', preset: 'static' }, { repository_id: repoId, preset: 'custom', output_dir: '../x' }, { repository_id: repoId, preset: 'static', extra: 1 }, { repository_id: repoId, preset: 'custom', build_command: 'a\nb' }]) {
        expect((await h.api(owner, 'POST', `/projects/${projectId}/site`, body)).status, JSON.stringify(body)).toBe(400);
      }
      expect((await h.api(owner, 'POST', `/projects/${projectId}/site`, { repository_id: crypto.randomUUID(), preset: 'static' })).status).toBe(404);
      expect(cf.requests.length).toBe(before);
    });

    it('says what to do when Cloudflare cannot see the repository, and records nothing', async () => {
      cf.failCreateWith = 'The GitHub app is not installed on this repository';
      const r = await h.api(owner, 'POST', `/projects/${projectId}/site`, { repository_id: repoId, preset: 'vite' });
      cf.failCreateWith = null;
      expect(r.status).toBe(422);
      expect(r.body.error).toMatch(/GitHub app is not installed/);
      expect(r.body.error).toMatch(/Connect to Git/);
      expect((await db.query('SELECT 1 FROM site WHERE project_id = $1', [projectId])).rowCount).toBe(0);
      expect(await events('site.%')).toHaveLength(0);
    });

    it('creates a Pages project linked to the repository, publishing only the default branch, and records it', async () => {
      const r = await h.api(owner, 'POST', `/projects/${projectId}/site`, { repository_id: repoId, preset: 'vite' });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const s = r.body.site;
      expect(s).toMatchObject({ repository: 'acme/shop', production_branch: 'main', preset: 'vite', build_command: 'npm run build', output_dir: 'dist', root_dir: '' });
      expect(s.pages_project).toMatch(/^my-shop-co-[0-9a-f]{6}$/);
      expect(s.live.address).toBe(`https://${s.pages_project}.pages.dev`);
      const sent = cf.requests.filter((q) => q.method === 'POST' && q.path.endsWith('/pages/projects')).at(-1)!.body;
      expect(sent).toMatchObject({
        name: s.pages_project, production_branch: 'main', build_config: { build_command: 'npm run build', destination_dir: 'dist', root_dir: '' },
        source: { type: 'github', config: { owner: 'acme', repo_name: 'shop', production_branch: 'main', preview_deployment_setting: 'none', pr_comments_enabled: false, production_deployments_enabled: true } }
      });
      const ev = await events('site.created');
      expect(ev).toHaveLength(1);
      expect(ev[0].payload).toMatchObject({ repository: 'acme/shop', pages_project: s.pages_project, production_branch: 'main' });
      expect((await h.api(owner, 'POST', `/projects/${projectId}/site`, { repository_id: repoId, preset: 'static' })).status).toBe(409);
    });

    it('starts a build of the default branch, then shows its progress and records each change once', async () => {
      const started = await h.api(owner, 'POST', `/projects/${projectId}/site/deploy`, {});
      expect(started.status, JSON.stringify(started.body)).toBe(200);
      const asked = cf.requests.filter((q) => q.path.endsWith('/deployments'));
      expect(asked).toHaveLength(1);
      expect(asked[0].body).toEqual({ branch: 'main' });
      expect((await events('site.deploy_requested'))).toHaveLength(1);
      // Each check moves the stand-in's build one step: queued, build, deploy (success). A repeat of the same state is not recorded again.
      const states: string[] = [];
      for (let i = 0; i < 5; i++) {
        const c = await h.api(owner, 'POST', `/projects/${projectId}/site/check`, {});
        expect(c.status).toBe(200);
        states.push(`${c.body.site.live.latest.stage}:${c.body.site.live.latest.status}`);
      }
      expect(states[0]).toMatch(/^(build|deploy):/);
      expect(states.at(-1)).toBe('deploy:success');
      const recorded = (await events('site.deploy_status')).map((e) => `${e.payload.stage}:${e.payload.status}`);
      expect(new Set(recorded).size).toBe(recorded.length); // never twice for the same state
      expect(recorded.at(-1)).toBe('deploy:success');
      expect((await verifyServerProjectEvents(projectId)).isValid).toBe(true);
    });

    it('attaches and removes your own address, validated, limited, and shows what Cloudflare still needs', async () => {
      for (const bad of ['', 'localhost', '10.0.0.1', 'a b.com', 'http://x.com', '-x.com', 'x.c']) {
        expect((await h.api(owner, 'POST', `/projects/${projectId}/site/domains`, { hostname: bad })).status, bad).toBe(400);
      }
      const added = await h.api(owner, 'POST', `/projects/${projectId}/site/domains`, { hostname: 'WWW.Example.com' });
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      expect(added.body.site.domains).toEqual([{ name: 'www.example.com', status: 'pending', validation: 'CNAME record not set' }]);
      expect((await h.api(owner, 'POST', `/projects/${projectId}/site/domains`, { hostname: 'www.example.com' })).status).toBe(409);
      for (const n of ['a', 'b', 'c', 'd']) expect((await h.api(owner, 'POST', `/projects/${projectId}/site/domains`, { hostname: `${n}.example.com` })).status).toBe(201);
      expect((await h.api(owner, 'POST', `/projects/${projectId}/site/domains`, { hostname: 'f.example.com' })).status).toBe(429);
      const gone = await h.api(owner, 'POST', `/projects/${projectId}/site/domains/remove`, { hostname: 'a.example.com' });
      expect(gone.status).toBe(200);
      expect(gone.body.site.domains.map((d: any) => d.name)).not.toContain('a.example.com');
      expect((await h.api(owner, 'POST', `/projects/${projectId}/site/domains/remove`, { hostname: 'zzz.example.com' })).status).toBe(404);
      expect((await events('site.domain_%')).map((e) => e.action)).toEqual(['site.domain_added', 'site.domain_added', 'site.domain_added', 'site.domain_added', 'site.domain_added', 'site.domain_removed']);
    });

    it('still shows what it knows when Cloudflare cannot be asked, and says why', async () => {
      const before = cf.token;
      cf.token = 'changed-on-cloudflares-side-0123456789';
      const r = await site();
      cf.token = before;
      expect(r.status).toBe(200);
      expect(r.body.site.pages_project).toMatch(/^my-shop-co-/);
      expect(r.body.site.live).toBeNull();
      expect(r.body.site.live_error).toMatch(/did not accept the token/);
      expect(r.body.site.domains.every((d: any) => d.status === 'unknown')).toBe(true);
    });

    it('is disconnected by the owner, which is recorded, and the site then asks to connect again', async () => {
      const r = await h.api(owner, 'POST', '/cloudflare/disconnect', {});
      expect(r.status).toBe(200);
      expect((await db.query('SELECT 1 FROM cloudflare_connection WHERE creator_id = $1', [owner.id])).rowCount).toBe(0);
      expect((await admin.query(`SELECT 1 FROM account_event WHERE account_id = $1 AND action = 'account.cloudflare_disconnected'`, [owner.userId])).rowCount).toBe(1);
      expect((await h.api(owner, 'POST', `/projects/${projectId}/site/deploy`, {})).body.code).toBe('cloudflare_not_connected');
      expect((await site()).body.site.live_error).toMatch(/not connected/);
    });
  });
});
