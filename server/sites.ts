import crypto from 'node:crypto';
import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import { open as openSealed, seal, SecretBoxNotConfigured } from './secretBox';
import { recordAccountEvent } from './servicePrincipals';
import { CloudflareError, cloudflare, type Creds } from './cloudflare';

/**
 * Sites (docs/SITES.md): publish a project's code to Cloudflare Pages from inside Custody Core.
 *
 * What it is designed to do, in one paragraph: the owner connects their Cloudflare account once (an account id and an API token, stored sealed).
 * For a project they pick the repository and the kind of site; Custody Core creates the Cloudflare Pages project, linked to that GitHub repository, set to publish
 * ONLY its default branch (no previews of other branches). Cloudflare builds and publishes; Custody Core does not run builds. Because the default branch only
 * changes when the owner approves a promotion (or when the owner pushes there themselves), what is live is always code the owner approved. Custody Core
 * shows the live address and the latest build, starts a build on request, and attaches the owner's own domain names.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_DOMAINS_PER_SITE = 5;

export class SiteError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

/** The kinds of site we know how to set up. "Custom" lets the owner say the build command and the folder it makes. */
export const PRESETS = {
  static: { label: 'A plain website (HTML, CSS, no build step)', build_command: '', output_dir: '' },
  vite: { label: 'Vite or React (npm run build, folder dist)', build_command: 'npm run build', output_dir: 'dist' },
  create_react_app: { label: 'Create React App (npm run build, folder build)', build_command: 'npm run build', output_dir: 'build' },
  astro: { label: 'Astro (npm run build, folder dist)', build_command: 'npm run build', output_dir: 'dist' },
  next_export: { label: 'Next.js static export (npm run build, folder out)', build_command: 'npm run build', output_dir: 'out' },
  custom: { label: 'Something else (you say the command and the folder)', build_command: '', output_dir: '' }
} as const;
type Preset = keyof typeof PRESETS;

const isActor = (a: { role?: string }) => a.role === 'owner' || a.role === 'admin';
const own = (creatorId: string) => `cloudflare:${creatorId}`;

// --- the connection --------------------------------------------------------------------------------------------------

async function credsOf(pool: pg.Pool, creatorId: string): Promise<Creds | null> {
  const row = (await pool.query('SELECT account_id, token_sealed FROM cloudflare_connection WHERE creator_id = $1', [creatorId])).rows[0];
  if (!row) return null;
  try {
    return { accountId: row.account_id, token: openSealed(row.token_sealed, own(creatorId)) };
  } catch (err) {
    if (err instanceof SecretBoxNotConfigured) throw new SiteError(503, 'The server cannot open stored secrets (its encryption key is missing).', 'server_not_configured');
    throw new SiteError(409, 'The stored Cloudflare token cannot be read. Connect Cloudflare again.', 'token_unreadable');
  }
}

async function connection(pool: pg.Pool, creatorId: string) {
  const row = (await pool.query('SELECT account_id, token_hint FROM cloudflare_connection WHERE creator_id = $1', [creatorId])).rows[0];
  return row ? { account_id: row.account_id as string, token_hint: row.token_hint as string } : null;
}

function fromCloudflare(err: unknown): never {
  if (err instanceof CloudflareError) throw new SiteError(err.status === 404 ? 404 : err.status, err.message, `cloudflare_${err.code}`);
  throw err;
}

export async function connectCloudflare(pool: pg.Pool, actor: { creatorId: string; role?: string }, body: unknown) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can connect Cloudflare.', 'forbidden');
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => !['account_id', 'api_token'].includes(k))) throw new SiteError(400, 'Send { "account_id", "api_token" }.', 'invalid');
  const accountId = typeof b.account_id === 'string' ? b.account_id.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{32}$/.test(accountId)) throw new SiteError(400, 'The account id is 32 letters and digits (Cloudflare dashboard, right side of the Workers & Pages page).', 'invalid');
  const token = typeof b.api_token === 'string' ? b.api_token.trim() : '';
  if (token.length < 20 || token.length > 200 || /\s/.test(token)) throw new SiteError(400, 'That does not look like a Cloudflare API token.', 'invalid');
  try {
    await cloudflare.verify({ accountId, token });
  } catch (err) {
    fromCloudflare(err);
  }
  let sealed: string;
  try {
    sealed = seal(token, own(actor.creatorId));
  } catch (err) {
    if (err instanceof SecretBoxNotConfigured) throw new SiteError(503, 'The server cannot store secrets (its encryption key is missing).', 'server_not_configured');
    throw err;
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `INSERT INTO cloudflare_connection (creator_id, account_id, token_sealed, token_hint) VALUES ($1, $2, $3, $4)
       ON CONFLICT (creator_id) DO UPDATE SET account_id = $2, token_sealed = $3, token_hint = $4, updated_at = now()`,
      [actor.creatorId, accountId, sealed, token.slice(-4)]
    );
    // The record says that it was connected and by whom, never the token.
    await recordAccountEvent(c, actor.creatorId, `creator:${actor.creatorId}`, 'account.cloudflare_connected', { account_id: accountId, token_hint: token.slice(-4) });
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return connection(pool, actor.creatorId);
}

export async function disconnectCloudflare(pool: pg.Pool, actor: { creatorId: string; role?: string }) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can disconnect Cloudflare.', 'forbidden');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const gone = await c.query('DELETE FROM cloudflare_connection WHERE creator_id = $1', [actor.creatorId]);
    if (gone.rowCount) await recordAccountEvent(c, actor.creatorId, `creator:${actor.creatorId}`, 'account.cloudflare_disconnected', {});
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return null;
}

// --- the site ----------------------------------------------------------------------------------------------------------

async function projectOf(pool: pg.Pool, creatorId: string, projectId: string) {
  if (!UUID.test(projectId)) throw new SiteError(404, 'No such project.', 'not_found');
  const row = (await pool.query('SELECT id, name FROM project WHERE id = $1 AND creator_id = $2', [projectId.toLowerCase(), creatorId])).rows[0];
  if (!row) throw new SiteError(404, 'No such project.', 'not_found');
  return row as { id: string; name: string };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
export const pagesNameFor = (projectName: string) => `${slug(projectName) || 'site'}-${crypto.randomBytes(3).toString('hex')}`;

const cleanDir = (v: unknown, what: string): string => {
  if (v === undefined || v === null || v === '') return '';
  if (typeof v !== 'string' || v.length > 200 || /[\u0000-\u001f\\]/.test(v)) throw new SiteError(400, `${what} must be a short folder path.`, 'invalid');
  const t = v.trim().replace(/^\/+|\/+$/g, '');
  if (t.split('/').some((p) => p === '..' || p === '.')) throw new SiteError(400, `${what} cannot contain "." or "..".`, 'invalid');
  return t;
};

export const HOSTNAME = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export async function readSite(pool: pg.Pool, creatorId: string, projectId: string) {
  const p = await projectOf(pool, creatorId, projectId);
  const conn = await connection(pool, creatorId);
  const row = (
    await pool.query(
      `SELECT s.*, r.full_name FROM site s JOIN repository r ON r.id = s.repository_id WHERE s.project_id = $1`,
      [p.id]
    )
  ).rows[0];
  const out: any = { connected: !!conn, connection: conn, presets: Object.entries(PRESETS).map(([id, v]) => ({ id, ...v })), site: null };
  if (!row) return out;
  const domains = (await pool.query('SELECT hostname FROM site_domain WHERE project_id = $1 ORDER BY created_at', [p.id])).rows.map((r) => r.hostname as string);
  out.site = {
    repository: row.full_name,
    pages_project: row.pages_project,
    production_branch: row.production_branch,
    preset: row.preset,
    build_command: row.build_command,
    output_dir: row.output_dir,
    root_dir: row.root_dir,
    live: null as null | object,
    live_error: null as null | string,
    domains: domains.map((name) => ({ name, status: 'unknown', validation: null as string | null }))
  };
  // What Cloudflare says right now. Failing to ask must not hide what we know, so it is reported next to it.
  if (conn) {
    try {
      const creds = (await credsOf(pool, creatorId))!;
      const [live, doms] = await Promise.all([cloudflare.getProject(creds, row.pages_project), cloudflare.domains(creds, row.pages_project)]);
      out.site.live = { address: live.subdomain ? `https://${live.subdomain}` : null, latest: live.latest };
      out.site.domains = domains.map((name) => {
        const d = doms.find((x) => x.name === name);
        return { name, status: d?.status ?? 'unknown', validation: d?.validation ?? null };
      });
    } catch (err: any) {
      out.site.live_error = err instanceof CloudflareError || err instanceof SiteError ? err.message : 'Cloudflare could not be asked right now.';
    }
  } else {
    out.site.live_error = 'Cloudflare is not connected, so the live state cannot be shown.';
  }
  return out;
}

export async function createSite(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string, body: unknown) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can set up a site.', 'forbidden');
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => !['repository_id', 'preset', 'build_command', 'output_dir', 'root_dir'].includes(k))) {
    throw new SiteError(400, 'Send { "repository_id", "preset", "build_command"?, "output_dir"?, "root_dir"? }.', 'invalid');
  }
  if (typeof b.repository_id !== 'string' || !UUID.test(b.repository_id)) throw new SiteError(400, 'repository_id must be a repository of this project.', 'invalid');
  if (typeof b.preset !== 'string' || !(b.preset in PRESETS)) throw new SiteError(400, `preset must be one of: ${Object.keys(PRESETS).join(', ')}.`, 'invalid');
  const preset = b.preset as Preset;
  const p = await projectOf(pool, actor.creatorId, projectId);
  if ((await pool.query('SELECT 1 FROM site WHERE project_id = $1', [p.id])).rowCount) throw new SiteError(409, 'This project already has a site.', 'exists');
  const repo = (await pool.query('SELECT id, full_name, default_branch FROM repository WHERE id = $1 AND project_id = $2', [b.repository_id.toLowerCase(), p.id])).rows[0];
  if (!repo) throw new SiteError(404, 'No such repository in this project.', 'not_found');
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(repo.full_name);
  if (!m) throw new SiteError(422, 'This repository is not a GitHub repository, so it cannot be published this way.', 'not_github');
  const buildCommand = preset === 'custom' ? String(b.build_command ?? '').trim() : PRESETS[preset].build_command;
  if (buildCommand.length > 200 || /[\u0000-\u001f]/.test(buildCommand)) throw new SiteError(400, 'The build command must be one short line.', 'invalid');
  const outputDir = preset === 'custom' ? cleanDir(b.output_dir, 'The output folder') : PRESETS[preset].output_dir;
  const rootDir = cleanDir(b.root_dir, 'The project folder');
  const creds = await credsOf(pool, actor.creatorId);
  if (!creds) throw new SiteError(409, 'Connect Cloudflare first.', 'cloudflare_not_connected');

  const name = pagesNameFor(p.name);
  try {
    await cloudflare.createProject(creds, { name, owner: m[1], repo: m[2], productionBranch: repo.default_branch, buildCommand, outputDir, rootDir });
  } catch (err) {
    if (err instanceof CloudflareError && err.code === 'rejected') {
      throw new SiteError(422, `${err.message} If Cloudflare cannot see the repository: in Cloudflare, go to Workers & Pages, Create, Pages, Connect to Git, and authorize its GitHub app for this repository once.`, 'cloudflare_rejected');
    }
    fromCloudflare(err);
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(
      `INSERT INTO site (project_id, repository_id, pages_project, production_branch, preset, build_command, output_dir, root_dir) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [p.id, repo.id, name, repo.default_branch, preset, buildCommand, outputDir, rootDir]
    );
    await insertEvent(
      { project_id: p.id, actor_type: 'creator', actor_id: actor.creatorId, action: 'site.created', subject_type: 'project', subject_id: p.id, payload: { repository: repo.full_name, pages_project: name, production_branch: repo.default_branch, preset, build_command: buildCommand, output_dir: outputDir, root_dir: rootDir } },
      c
    );
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return readSite(pool, actor.creatorId, p.id);
}

async function siteRow(pool: pg.Pool, creatorId: string, projectId: string) {
  const p = await projectOf(pool, creatorId, projectId);
  const row = (await pool.query('SELECT * FROM site WHERE project_id = $1', [p.id])).rows[0];
  if (!row) throw new SiteError(404, 'This project has no site yet.', 'no_site');
  const creds = await credsOf(pool, creatorId);
  if (!creds) throw new SiteError(409, 'Connect Cloudflare first.', 'cloudflare_not_connected');
  return { p, row, creds };
}

async function recordLatest(pool: pg.Pool, actor: { creatorId: string }, projectId: string, row: any, d: { id: string; stage: string | null; status: string | null; url: string | null }, action: string) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE site SET last_deployment_id = $2, last_deployment_status = $3 WHERE project_id = $1', [projectId, d.id, `${d.stage ?? ''}:${d.status ?? ''}`]);
    await insertEvent(
      { project_id: projectId, actor_type: 'creator', actor_id: actor.creatorId, action, subject_type: 'project', subject_id: projectId, payload: { deployment_id: d.id, branch: row.production_branch, stage: d.stage, status: d.status, url: d.url } },
      c
    );
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** Start a build of the default branch now. (Cloudflare also builds by itself whenever the default branch changes.) */
export async function deploySite(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can start a build.', 'forbidden');
  const { p, row, creds } = await siteRow(pool, actor.creatorId, projectId);
  let d;
  try {
    d = await cloudflare.deploy(creds, row.pages_project, row.production_branch);
  } catch (err) {
    fromCloudflare(err);
  }
  await recordLatest(pool, actor, p.id, row, d, 'site.deploy_requested');
  return readSite(pool, actor.creatorId, p.id);
}

/** Ask Cloudflare for the latest build and write it to the project's record if it changed since the last time. */
export async function checkSite(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can refresh the site.', 'forbidden');
  const { p, row, creds } = await siteRow(pool, actor.creatorId, projectId);
  let live;
  try {
    live = await cloudflare.getProject(creds, row.pages_project);
  } catch (err) {
    fromCloudflare(err);
  }
  const d = live.latest;
  if (d && (d.id !== row.last_deployment_id || `${d.stage ?? ''}:${d.status ?? ''}` !== row.last_deployment_status)) {
    await recordLatest(pool, actor, p.id, row, d, 'site.deploy_status');
  }
  return readSite(pool, actor.creatorId, p.id);
}

export async function addDomain(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string, body: unknown) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can change the site\'s addresses.', 'forbidden');
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'hostname')) throw new SiteError(400, 'Send { "hostname": "www.example.com" }.', 'invalid');
  const hostname = typeof b.hostname === 'string' ? b.hostname.trim().toLowerCase() : '';
  if (!HOSTNAME.test(hostname) || /^\d+(\.\d+){3}$/.test(hostname)) throw new SiteError(400, 'That is not a domain name (for example www.example.com).', 'invalid');
  const { p, row, creds } = await siteRow(pool, actor.creatorId, projectId);
  const have = (await pool.query('SELECT hostname FROM site_domain WHERE project_id = $1', [p.id])).rows.map((r) => r.hostname as string);
  if (have.includes(hostname)) throw new SiteError(409, 'That address is already attached.', 'exists');
  if (have.length >= MAX_DOMAINS_PER_SITE) throw new SiteError(429, `A site can have at most ${MAX_DOMAINS_PER_SITE} addresses.`, 'too_many');
  try {
    await cloudflare.addDomain(creds, row.pages_project, hostname);
  } catch (err) {
    fromCloudflare(err);
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO site_domain (project_id, hostname) VALUES ($1, $2)', [p.id, hostname]);
    await insertEvent({ project_id: p.id, actor_type: 'creator', actor_id: actor.creatorId, action: 'site.domain_added', subject_type: 'project', subject_id: p.id, payload: { hostname } }, c);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return readSite(pool, actor.creatorId, p.id);
}

export async function removeDomain(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string, body: unknown) {
  if (!isActor(actor)) throw new SiteError(403, 'Only the owner or an admin of the workspace can change the site\'s addresses.', 'forbidden');
  const b = body as Record<string, unknown> | null;
  const hostname = b && typeof b === 'object' && typeof b.hostname === 'string' ? b.hostname.trim().toLowerCase() : '';
  if (!hostname) throw new SiteError(400, 'Send { "hostname" }.', 'invalid');
  const { p, row, creds } = await siteRow(pool, actor.creatorId, projectId);
  if (!(await pool.query('SELECT 1 FROM site_domain WHERE project_id = $1 AND hostname = $2', [p.id, hostname])).rowCount) throw new SiteError(404, 'That address is not attached to this site.', 'not_found');
  try {
    await cloudflare.removeDomain(creds, row.pages_project, hostname);
  } catch (err) {
    if (!(err instanceof CloudflareError && err.code === 'not_found')) fromCloudflare(err); // already gone on Cloudflare's side: just forget it here
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('DELETE FROM site_domain WHERE project_id = $1 AND hostname = $2', [p.id, hostname]);
    await insertEvent({ project_id: p.id, actor_type: 'creator', actor_id: actor.creatorId, action: 'site.domain_removed', subject_type: 'project', subject_id: p.id, payload: { hostname } }, c);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  return readSite(pool, actor.creatorId, p.id);
}

// --- routes ----------------------------------------------------------------------------------------------------------

function fail(res: express.Response, err: any, what: string) {
  if (err instanceof SiteError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`[sites] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}
const actorOf = (res: express.Response) => {
  const c = creatorOf(res);
  return { creatorId: c.id, role: c.role };
};
const run = (what: string, f: (pool: pg.Pool, req: express.Request, res: express.Response) => Promise<unknown>, status = 200): express.RequestHandler => async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.status(status).json(await f(pool, req, res));
  } catch (err) {
    fail(res, err, what);
  }
};
const pid = (req: express.Request) => String((req.params as any).id);

/** Mounted at /api/v1/cloudflare. */
export const cloudflareRouter = express.Router();
cloudflareRouter.get('/', run('reading the connection', async (pool, _req, res) => ({ connection: await connection(pool, creatorOf(res).id) })));
cloudflareRouter.post('/', run('connecting', async (pool, req, res) => ({ connection: await connectCloudflare(pool, actorOf(res), req.body) })));
cloudflareRouter.post('/disconnect', run('disconnecting', async (pool, _req, res) => ({ connection: await disconnectCloudflare(pool, actorOf(res)) })));

/** Mounted at /api/v1/projects/:id/site. */
export const siteRouter = express.Router({ mergeParams: true });
siteRouter.get('/', run('reading', (pool, req, res) => readSite(pool, creatorOf(res).id, pid(req))));
siteRouter.post('/', run('creating', (pool, req, res) => createSite(pool, actorOf(res), pid(req), req.body), 201));
siteRouter.post('/deploy', run('deploying', (pool, req, res) => deploySite(pool, actorOf(res), pid(req))));
siteRouter.post('/check', run('checking', (pool, req, res) => checkSite(pool, actorOf(res), pid(req))));
siteRouter.post('/domains', run('adding an address', (pool, req, res) => addDomain(pool, actorOf(res), pid(req), req.body), 201));
siteRouter.post('/domains/remove', run('removing an address', (pool, req, res) => removeDomain(pool, actorOf(res), pid(req), req.body)));
