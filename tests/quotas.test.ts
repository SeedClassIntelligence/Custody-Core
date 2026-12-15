import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { getAdminPool, getDbPool, runMigrations } from '../server/db';
import { QUOTAS, QuotaError, enforceQuota, quotaConfigProblems, quotaLimit, usageOf } from '../server/quotas';
import { assertPoolTargetsTestDb } from './support/safety';
import { startHarness, Harness } from './support/apiHarness';

/** Quotas (docs/QUOTAS.md): what one workspace may hold, counted in the database. */
describe('Quotas', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let h: Harness;
  let owner: any, stranger: any;
  let projectId = '';
  const repoIds: string[] = [];
  const saved = { ...process.env };
  afterEach(() => {
    for (const q of Object.values(QUOTAS)) delete process.env[q.env];
  });

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    h = await startHarness();
    owner = await h.newCreator('quota-owner');
    stranger = await h.newCreator('quota-other');
    projectId = (await db.query(`INSERT INTO project (creator_id, name, purpose, status) VALUES ($1, 'Q', 'x', 'active') RETURNING id`, [owner.id])).rows[0].id;
    for (const n of ['a', 'b', 'c']) repoIds.push((await db.query(`INSERT INTO repository (project_id, github_repo_id, full_name) VALUES ($1, $2, $3) RETURNING id`, [projectId, `${Date.now()}${n}`, `acme/q-${n}-${Date.now()}`])).rows[0].id);
  }, 120_000);
  afterAll(async () => {
    await h?.stop();
    Object.assign(process.env, saved);
  });

  const door = (extra: object = {}) => ({
    developer_email: 'dev@example.com', job_description: 'A job', rights_type: 'contribute', expires_at: new Date(Date.now() + 86400_000).toISOString(),
    repositories: [{ repository_id: repoIds[0], access: 'write' }], ...extra
  });

  it('reads its settings, and refuses to start on one that is not a positive whole number', () => {
    expect(quotaLimit('projects', {})).toBe(50);
    expect(quotaLimit('projects', { QUOTA_PROJECTS: '7' })).toBe(7);
    expect(quotaConfigProblems({})).toEqual([]);
    for (const bad of ['0', '-1', '2.5', 'many', '1e3']) expect(quotaConfigProblems({ QUOTA_DOORS: bad }), bad).toHaveLength(1);
    expect(quotaLimit('doors', { QUOTA_DOORS: 'many' })).toBe(200); // never "no limit" by accident
  });

  it('counts per workspace, only what is still in use, and shows it to the signed-in person', async () => {
    const u = await usageOf(db, owner.id);
    expect(u.projects.used).toBe(1);
    expect(u.repositories.used).toBe(3);
    expect(u.doors.used).toBe(0);
    expect((await usageOf(db, stranger.id)).projects.used).toBe(0);
    const r = await h.api(owner, 'GET', '/usage');
    expect(r.status).toBe(200);
    expect(r.body.usage.repositories).toEqual({ used: 3, limit: 300 });
  });

  it('refuses what would go over, with a plain message, and lets it through up to the limit', async () => {
    process.env.QUOTA_PROJECTS = '1';
    await expect(enforceQuota(db, owner.id, 'projects')).rejects.toBeInstanceOf(QuotaError);
    await expect(enforceQuota(db, owner.id, 'projects')).rejects.toThrow(/limit of 1 projects/);
    await expect(enforceQuota(db, stranger.id, 'projects')).resolves.toBeUndefined(); // somebody else's workspace is unaffected
    process.env.QUOTA_REPOSITORIES = '5';
    await expect(enforceQuota(db, owner.id, 'repositories', 2)).resolves.toBeUndefined();
    await expect(enforceQuota(db, owner.id, 'repositories', 3)).rejects.toBeInstanceOf(QuotaError);
  });

  it('stops a new door at the limit (429, quota_exceeded), counts open ones only, and a closed door frees its place', async () => {
    process.env.QUOTA_DOORS = '1';
    const first = await h.api(owner, 'POST', `/projects/${projectId}/doors`, door());
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await h.api(owner, 'POST', `/projects/${projectId}/doors`, door({ developer_email: 'dev2@example.com' }));
    expect(second.status).toBe(429);
    expect(second.body).toMatchObject({ code: 'quota_exceeded', quota: 'doors', limit: 1 });
    expect(second.body.error).toMatch(/limit of 1/);
    expect((await db.query('SELECT count(*)::int AS n FROM door WHERE project_id = $1', [projectId])).rows[0].n).toBe(1); // nothing half-made
    await db.query(`UPDATE door SET status = 'closed' WHERE id = $1`, [first.body.door.id]);
    expect((await h.api(owner, 'POST', `/projects/${projectId}/doors`, door({ developer_email: 'dev3@example.com' }))).status).toBe(201);
  });
});
