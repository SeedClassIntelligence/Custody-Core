import express from 'express';
import type pg from 'pg';
import { getDbPool } from './db';
import { creatorOf } from './auth';
import { reliabilityRecord } from './reliability';
import { PrincipalError, addPrincipalKey, registerPrincipal, setPrincipalStatus } from './servicePrincipals';

/**
 * "Connect my agent" (docs/OWNER_AGENTS.md): the owner's way to give an automated assistant access, without keys, scopes or command lines.
 *
 * The owner's browser makes the key pair and sends only the PUBLIC half; the private half goes into a file the owner hands to the agent and is never
 * seen by this server. What the agent may do is one of a few plain choices, always limited to the one project, and every session it asks for
 * still waits for the owner's approval, and nothing reaches the default branch without the owner's say (work sessions, promotion).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_AGENTS_PER_OWNER = 50;
/** The choices. These end up as ordinary scopes of a service principal; neither can approve, promote or manage anything. */
export const AGENT_PRESETS = {
  observer: {
    label: 'Observe a session',
    scopes: ['work-sessions:read', 'work-sessions:observe']
  },
  propose: {
    label: 'Work on my code',
    scopes: ['work-sessions:request', 'work-sessions:read', 'work-sessions:close-own', 'repositories:push-session', 'holds:raise']
  },
  look_only: {
    label: 'Look only',
    scopes: ['work-sessions:request', 'work-sessions:read', 'work-sessions:close-own', 'repositories:read-session', 'holds:raise']
  }
} as const;
type Preset = keyof typeof AGENT_PRESETS;

export class AgentError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

// holds:raise is not part of what tells the two choices apart (agents connected before it existed do not have it).
const presetOf = (all: string[]): Preset | 'custom' => {
  if (all.includes('work-sessions:observe') && all.includes('work-sessions:read')) return 'observer';
  const scopes = all.filter((x) => x !== 'holds:raise');
  const base = (p: Preset) => AGENT_PRESETS[p].scopes.filter((x) => x !== 'holds:raise');
  return scopes.includes('repositories:push-session') ? 'propose' : base('look_only').every((x) => scopes.includes(x)) && scopes.length === base('look_only').length ? 'look_only' : 'custom';
};

const agentView = (r: any) => ({
  id: r.id,
  name: r.name,
  kind: r.platform_type,
  status: r.status as 'active' | 'suspended' | 'revoked',
  access: presetOf(r.allowed_scopes),
  project_ids: r.allowed_project_ids as string[] | null,
  created_at: new Date(r.created_at).toISOString(),
  last_seen_at: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
  key_fingerprint: (r.key_fingerprint as string | null) ?? null
});

const SELECT = `SELECT p.*, (SELECT k.fingerprint FROM service_principal_key k WHERE k.principal_id = p.id AND k.revoked_at IS NULL ORDER BY k.created_at DESC LIMIT 1) AS key_fingerprint FROM service_principal p`;

function fromPrincipalError(err: unknown): never {
  if (err instanceof PrincipalError) {
    const status = err.code === 'not_found' ? 404 : err.code === 'conflict' ? 409 : 400;
    throw new AgentError(status, err.message, err.code);
  }
  throw err;
}

/** `accessible`: for a member limited to some projects, only agents that work on those (and only on projects of theirs); null for everyone else. */
export async function listAgents(pool: pg.Pool, creatorId: string, projectId?: string, accessible: string[] | null = null) {
  const rows = (
    await pool.query(
      `${SELECT} WHERE p.creator_id = $1 AND ($2::uuid IS NULL OR p.allowed_project_ids IS NULL OR $2 = ANY (p.allowed_project_ids))
         AND ($3::uuid[] IS NULL OR (p.allowed_project_ids IS NOT NULL AND p.allowed_project_ids && $3::uuid[])) ORDER BY p.created_at DESC`,
      [creatorId, projectId ?? null, accessible]
    )
  ).rows;
  return rows.map(agentView);
}

async function ownAgent(pool: pg.Pool, creatorId: string, id: string) {
  if (!UUID.test(id)) throw new AgentError(404, 'No such agent.', 'not_found');
  const row = (await pool.query(`${SELECT} WHERE p.id = $1 AND p.creator_id = $2`, [id.toLowerCase(), creatorId])).rows[0];
  if (!row) throw new AgentError(404, 'No such agent.', 'not_found');
  return row;
}

export async function connectAgent(pool: pg.Pool, creatorId: string, body: unknown) {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => !['name', 'kind', 'project_id', 'access', 'public_key'].includes(k))) {
    throw new AgentError(400, 'Send { "name", "kind", "project_id", "access", "public_key" }.', 'invalid');
  }
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 100) throw new AgentError(400, 'The name must be 1 to 100 characters.', 'invalid');
  const kind = typeof b.kind === 'string' ? b.kind.trim().toLowerCase() : '';
  if (!/^[a-z][a-z0-9_-]{0,49}$/.test(kind)) throw new AgentError(400, 'kind must be lowercase letters, digits, "-" or "_" (for example "claude-code").', 'invalid');
  if (typeof b.project_id !== 'string' || !UUID.test(b.project_id)) throw new AgentError(400, 'project_id must be a project id.', 'invalid');
  if (typeof b.access !== 'string' || !Object.hasOwn(AGENT_PRESETS, b.access)) throw new AgentError(400, `access must be one of: ${Object.keys(AGENT_PRESETS).join(', ')}.`, 'invalid');
  const projectId = b.project_id.toLowerCase();
  if (!(await pool.query('SELECT 1 FROM project WHERE id = $1 AND creator_id = $2', [projectId, creatorId])).rowCount) throw new AgentError(404, 'No such project.', 'not_found');
  if (((await pool.query(`SELECT count(*)::int AS n FROM service_principal WHERE creator_id = $1 AND status <> 'revoked'`, [creatorId])).rows[0].n as number) >= MAX_AGENTS_PER_OWNER) {
    throw new AgentError(429, `You already have ${MAX_AGENTS_PER_OWNER} connected agents. Disconnect one you no longer use.`, 'too_many');
  }
  const by = `creator:${creatorId}`;
  let principal;
  try {
    principal = await registerPrincipal(pool, creatorId, { name, platform_type: kind, environment: 'production', allowed_scopes: [...AGENT_PRESETS[b.access as Preset].scopes], allowed_project_ids: [projectId] }, by);
  } catch (err) {
    fromPrincipalError(err);
  }
  try {
    const key = await addPrincipalKey(pool, principal.id, b.public_key, by);
    return { agent: agentView({ ...principal, key_fingerprint: key.fingerprint }), key_id: key.key_id, algorithm: key.algorithm };
  } catch (err) {
    // An agent without a key is useless and confusing: take it back (revoked is final, and recorded).
    await setPrincipalStatus(pool, principal.id, 'revoked', by).catch(() => undefined);
    return fromPrincipalError(err);
  }
}

export async function changeAgent(pool: pg.Pool, creatorId: string, id: string, action: 'pause' | 'resume' | 'disconnect') {
  const row = await ownAgent(pool, creatorId, id);
  if (row.status === 'revoked') throw new AgentError(409, 'This agent has been disconnected for good. Connect a new one.', 'revoked');
  try {
    await setPrincipalStatus(pool, row.id, action === 'pause' ? 'suspended' : action === 'resume' ? 'active' : 'revoked', `creator:${creatorId}`);
  } catch (err) {
    fromPrincipalError(err);
  }
  return agentView(await ownAgent(pool, creatorId, id));
}

// --- routes ---------------------------------------------------------------------------------------------------------------

function fail(res: express.Response, err: any, what: string) {
  if (err instanceof AgentError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`[agents] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}
const db = (res: express.Response) => {
  const pool = getDbPool();
  if (!pool) res.status(503).json({ error: 'Database not connected.' });
  return pool;
};

/** The owner, behind the full login. Mounted at /api/v1/agents. */
export const agentsRouter = express.Router();

agentsRouter.get('/', async (req, res) => {
  const pool = db(res);
  if (!pool) return;
  try {
    const project = req.query.project_id === undefined ? undefined : String(req.query.project_id);
    if (project !== undefined && !UUID.test(project)) return res.status(400).json({ error: 'project_id must be a project id.' });
    res.json({ agents: await listAgents(pool, creatorOf(res).id, project?.toLowerCase(), (res.locals.accessibleProjects as string[] | null | undefined) ?? null) });
  } catch (err) {
    fail(res, err, 'listing agents');
  }
});

agentsRouter.post('/', async (req, res) => {
  const pool = db(res);
  if (!pool) return;
  try {
    if (req.body?.access === 'observer' && creatorOf(res).role !== 'owner') {
      return res.status(403).json({ error: 'Only the workspace owner may connect an observer.' });
    }
    res.status(201).json(await connectAgent(pool, creatorOf(res).id, req.body));
  } catch (err) {
    fail(res, err, 'connecting an agent');
  }
});

agentsRouter.get('/:id/record', async (req, res) => {
  const pool = db(res);
  if (!pool) return;
  try {
    const row = await ownAgent(pool, creatorOf(res).id, req.params.id);
    // A member limited to some projects sees only agents that work on those (the same rule as the list).
    const accessible = (res.locals.accessibleProjects as string[] | null | undefined) ?? null;
    if (accessible && !(row.allowed_project_ids && (row.allowed_project_ids as string[]).some((p) => accessible.includes(p)))) throw new AgentError(404, 'No such agent.', 'not_found');
    res.json({ agent: { id: row.id, name: row.name }, record: await reliabilityRecord(pool, creatorOf(res).id, row.id) });
  } catch (err) {
    fail(res, err, 'reading an agent\'s record');
  }
});

agentsRouter.get('/:id', async (req, res) => {
  const pool = db(res);
  if (!pool) return;
  try {
    res.json({ agent: agentView(await ownAgent(pool, creatorOf(res).id, req.params.id)) });
  } catch (err) {
    fail(res, err, 'reading an agent');
  }
});

for (const action of ['pause', 'resume', 'disconnect'] as const) {
  agentsRouter.post(`/:id/${action}`, async (req, res) => {
    const pool = db(res);
    if (!pool) return;
    try {
      res.json({ agent: await changeAgent(pool, creatorOf(res).id, req.params.id, action) });
    } catch (err) {
      fail(res, err, `${action} an agent`);
    }
  });
}
