import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import { actingMember } from './actingMember';
import { principalOf, requireScope, type AuthenticatedPrincipal } from './servicePrincipalAuth';
import { scanTextForSecrets } from './textScan';
import { PROTOCOL_PATHS } from './protocolPaths';
import { PathRules } from './pathRules';

/**
 * Holds (docs/HOLDS.md): a question an automated session may not answer for itself.
 *
 * Raised by the agent that requested the session (scope holds:raise) or by the server. While any hold on a session is open, promotion is refused.
 * Cleared only by the project's owner or an admin, with a note, through the signed-in app. No machine route clears a hold, so the principal that
 * raised one (or any other) cannot lift it.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_REASON = 2000;
export const MAX_NOTE = 1000;
export const MAX_OPEN_AGENT_HOLDS = 20;
export type HoldSource = 'agent' | 'protocol_path_refused' | 'gate_failed';

export class HoldError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

export const holdView = (r: any) => ({
  id: r.id,
  work_session_id: r.work_session_id,
  source: r.source as HoldSource,
  raised_by: r.source === 'agent' ? { kind: 'agent', principal_id: r.raised_by_principal_id } : { kind: 'server' },
  reason: r.reason,
  subject_commit: r.subject_commit ?? null,
  status: r.status as 'open' | 'cleared',
  created_at: new Date(r.created_at).toISOString(),
  cleared_at: r.cleared_at ? new Date(r.cleared_at).toISOString() : null,
  clear_note: r.clear_note ?? null,
  cleared_by: r.cleared_by_creator_id ? { creator_id: r.cleared_by_creator_id, member: r.cleared_by_member ?? null } : null
});

/** What an agent sees of a hold: never who cleared it (that is the owner's or a member's name). Its answer, `clear_note`, is shown. */
export const machineHoldView = (r: any) => {
  const { cleared_by: _who, ...rest } = holdView(r);
  return rest;
};

async function inTransaction<T>(pool: pg.Pool, work: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await work(c);
    await c.query('COMMIT');
    return out;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** Open holds on a session (for the promotion checks and the screens). */
export async function openHolds(c: pg.Pool | pg.PoolClient, sessionId: string) {
  return (await c.query(`SELECT * FROM session_hold WHERE work_session_id = $1 AND status = 'open' ORDER BY created_at`, [sessionId])).rows.map(holdView);
}

// --- raising -------------------------------------------------------------------------------------------------------

/** The agent that requested the session raises a hold. */
export async function raiseAgentHold(pool: pg.Pool, principal: AuthenticatedPrincipal, sessionId: string, body: unknown) {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'reason')) throw new HoldError(400, 'Send { "reason": "..." }.', 'invalid');
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (!reason || reason.length > MAX_REASON) throw new HoldError(400, `The reason must be 1 to ${MAX_REASON} characters of plain text.`, 'invalid');
  // Whatever is written goes into the project's permanent record: no secrets (the same scanner as everywhere else).
  const scan = await scanTextForSecrets(reason);
  if (scan.status === 'found') throw new HoldError(400, `The reason appears to contain a secret (${scan.rules.join(', ') || 'unnamed rule'}). Nothing was recorded.`, 'secret_found');
  if (scan.status !== 'clean') throw new HoldError(503, 'The secret scanner is not available, so the hold cannot be recorded. Try again later.', 'scanner_unavailable');

  return inTransaction(pool, async (c) => {
    const s = (
      await c.query(
        `SELECT s.id, s.project_id, s.status FROM work_session s JOIN project p ON p.id = s.project_id
          WHERE s.id = $1 AND s.session_type = 'automated_work_session' AND p.creator_id = $2 AND s.requested_by_principal_id = $3
            AND ($4::uuid[] IS NULL OR s.project_id = ANY($4::uuid[])) FOR UPDATE OF s`,
        [sessionId, principal.creatorId, principal.id, principal.allowedProjectIds]
      )
    ).rows[0];
    if (!s) throw new HoldError(404, 'No such work session.', 'not_found');
    if (!['approved', 'provisioning', 'active', 'awaiting_evidence'].includes(s.status)) throw new HoldError(409, `This session is ${s.status}; holds are raised while it is running.`, 'not_running');
    const open = (await c.query(`SELECT count(*)::int AS n FROM session_hold WHERE work_session_id = $1 AND status = 'open' AND source = 'agent'`, [s.id])).rows[0].n;
    if (open >= MAX_OPEN_AGENT_HOLDS) throw new HoldError(429, `This session already has ${open} open holds. Wait for them to be answered.`, 'too_many');
    const row = (
      await c.query(`INSERT INTO session_hold (work_session_id, project_id, source, raised_by_principal_id, reason) VALUES ($1, $2, 'agent', $3, $4) RETURNING *`, [s.id, s.project_id, principal.id, reason])
    ).rows[0];
    await insertEvent(
      { project_id: s.project_id, actor_type: 'system', actor_id: `principal:${principal.id}`, action: 'hold.raised', subject_type: 'work_session', subject_id: s.id, payload: { hold_id: row.id, source: 'agent', reason, principal_id: principal.id } },
      c
    );
    return machineHoldView(row);
  });
}

/**
 * The server raises a hold (a refused protocol push, a failing gate). At most one open hold of each kind per session and commit, so repeats do not pile up.
 * Never throws: a failure to record a hold is logged and must not break the push or the evidence it came with, but is loud in the log.
 */
export async function raiseServerHold(c: pg.Pool | pg.PoolClient, h: { sessionId: string; projectId: string; source: Exclude<HoldSource, 'agent'>; reason: string; commit?: string | null }): Promise<boolean> {
  const reason = h.reason.slice(0, MAX_REASON);
  const row = (
    await c.query(
      `INSERT INTO session_hold (work_session_id, project_id, source, reason, subject_commit) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (work_session_id, source, coalesce(subject_commit, '')) WHERE status = 'open' AND source <> 'agent' DO NOTHING RETURNING *`,
      [h.sessionId, h.projectId, h.source, reason, h.commit ?? null]
    )
  ).rows[0];
  if (!row) return false;
  await insertEvent(
    { project_id: h.projectId, actor_type: 'system', actor_id: 'server:strict_protocol', action: 'hold.raised', subject_type: 'work_session', subject_id: h.sessionId, payload: { hold_id: row.id, source: h.source, reason, ...(h.commit ? { commit: h.commit } : {}) } },
    c as any
  );
  return true;
}

const PROTOCOL_RULES = new PathRules({ allowedRead: [], allowedWrite: [], prohibited: [...PROTOCOL_PATHS] });
/** Which of the paths a push was refused for belong to the protocol itself. */
export function protocolPathsAmong(paths: unknown): string[] {
  if (!Array.isArray(paths)) return [];
  return paths
    .map((p: any) => (p && typeof p.path === 'string' ? p.path : null))
    .filter((p: string | null): p is string => !!p && (() => { const d = PROTOCOL_RULES.explainRead(p); return !d.allowed && d.reason === 'prohibited'; })());
}

// --- clearing and reading -----------------------------------------------------------------------------------------------

export async function clearHold(pool: pg.Pool, actor: { creatorId: string }, projectId: string, sessionId: string, holdId: string, body: unknown, member?: string | null) {
  if (![projectId, sessionId, holdId].every((x) => UUID.test(x))) throw new HoldError(404, 'No such hold.', 'not_found');
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'note')) throw new HoldError(400, 'Send { "note": "..." }: say why it is cleared.', 'invalid');
  const note = typeof b.note === 'string' ? b.note.trim() : '';
  if (!note || note.length > MAX_NOTE) throw new HoldError(400, `A note of 1 to ${MAX_NOTE} characters is required.`, 'invalid');
  const scan = await scanTextForSecrets(note);
  if (scan.status === 'found') throw new HoldError(400, 'The note appears to contain a secret. Nothing was recorded.', 'secret_found');
  if (scan.status !== 'clean') throw new HoldError(503, 'The secret scanner is not available, so the note cannot be recorded. Try again later.', 'scanner_unavailable');
  return inTransaction(pool, async (c) => {
    const h = (
      await c.query(
        `SELECT h.* FROM session_hold h JOIN project p ON p.id = h.project_id WHERE h.id = $1 AND h.work_session_id = $2 AND h.project_id = $3 AND p.creator_id = $4 FOR UPDATE OF h`,
        [holdId, sessionId, projectId, actor.creatorId]
      )
    ).rows[0];
    if (!h) throw new HoldError(404, 'No such hold.', 'not_found');
    if (h.status !== 'open') throw new HoldError(409, 'This hold is already cleared.', 'already_cleared');
    const row = (
      await c.query(`UPDATE session_hold SET status = 'cleared', cleared_at = now(), cleared_by_creator_id = $2, cleared_by_member = $3, clear_note = $4 WHERE id = $1 RETURNING *`, [h.id, actor.creatorId, member ?? null, note])
    ).rows[0];
    await insertEvent(
      { project_id: projectId, actor_type: 'creator', actor_id: actor.creatorId, action: 'hold.cleared', subject_type: 'work_session', subject_id: sessionId, payload: { hold_id: h.id, source: h.source, note } },
      c
    );
    return holdView(row);
  });
}

export async function listProjectHolds(pool: pg.Pool, creatorId: string, projectId: string, opts: { sessionId?: string; status?: string }) {
  if (!UUID.test(projectId)) throw new HoldError(404, 'No such project.', 'not_found');
  if (!(await pool.query('SELECT 1 FROM project WHERE id = $1 AND creator_id = $2', [projectId, creatorId])).rowCount) throw new HoldError(404, 'No such project.', 'not_found');
  if (opts.status !== undefined && opts.status !== 'open' && opts.status !== 'cleared') throw new HoldError(400, 'status must be open or cleared.', 'invalid');
  if (opts.sessionId !== undefined && !UUID.test(opts.sessionId)) throw new HoldError(404, 'No such work session.', 'not_found');
  const rows = (
    await pool.query(
      `SELECT * FROM session_hold WHERE project_id = $1 AND ($2::uuid IS NULL OR work_session_id = $2) AND ($3::text IS NULL OR status = $3) ORDER BY created_at DESC LIMIT 200`,
      [projectId, opts.sessionId ?? null, opts.status ?? null]
    )
  ).rows;
  return rows.map(holdView);
}

// --- routes ------------------------------------------------------------------------------------------------------------

function fail(res: express.Response, err: any, what: string) {
  if (err instanceof HoldError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`[holds] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}

/** Machine callers. Mounted at /api/v2/work-sessions. They can raise a hold and read their own; there is no route that clears one. */
export const holdsV2Router = express.Router();

holdsV2Router.post('/:id/holds', requireScope('holds:raise'), async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'No such work session.' });
  try {
    res.status(201).json({ hold: await raiseAgentHold(pool, principalOf(res), req.params.id.toLowerCase(), req.body) });
  } catch (err) {
    fail(res, err, 'raising a hold');
  }
});

holdsV2Router.get('/:id/holds', requireScope('work-sessions:read'), async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'No such work session.' });
  try {
    const p = principalOf(res);
    const own = (
      await pool.query(
        `SELECT 1 FROM work_session s JOIN project pr ON pr.id = s.project_id WHERE s.id = $1 AND pr.creator_id = $2 AND s.session_type = 'automated_work_session'
            AND s.requested_by_principal_id = $3 AND ($4::uuid[] IS NULL OR s.project_id = ANY($4::uuid[]))`,
        [req.params.id.toLowerCase(), p.creatorId, p.id, p.allowedProjectIds]
      )
    ).rowCount;
    if (!own) return res.status(404).json({ error: 'No such work session.' });
    const rows = (await pool.query('SELECT * FROM session_hold WHERE work_session_id = $1 ORDER BY created_at', [req.params.id.toLowerCase()])).rows;
    res.json({ holds: rows.map(machineHoldView) });
  } catch (err) {
    fail(res, err, 'reading holds');
  }
});

/** The owner, behind the full login. Mounted at /api/v1/projects/:id. */
export const holdsCreatorRouter = express.Router({ mergeParams: true });
const pid = (req: express.Request) => String((req.params as any).id);

holdsCreatorRouter.get('/holds', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json({ holds: await listProjectHolds(pool, creatorOf(res).id, pid(req), { status: req.query.status === undefined ? undefined : String(req.query.status), sessionId: req.query.session_id === undefined ? undefined : String(req.query.session_id) }) });
  } catch (err) {
    fail(res, err, 'listing holds');
  }
});

holdsCreatorRouter.post('/work-sessions/:sid/holds/:hid/clear', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const c = creatorOf(res);
    res.json({ hold: await clearHold(pool, { creatorId: c.id }, pid(req), req.params.sid, req.params.hid, req.body, actingMember()?.email ?? null) });
  } catch (err) {
    fail(res, err, 'clearing a hold');
  }
});
