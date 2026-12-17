import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import { principalOf, requireScope } from './servicePrincipalAuth';
import { canShareFile, readSessionFile } from './observedSource';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missing = { error: 'No such work session.' };
const eligible = `sp.status = 'active' AND (sp.expires_at IS NULL OR sp.expires_at > statement_timestamp())
  AND sp.allowed_scopes @> ARRAY['work-sessions:read','work-sessions:observe']::text[]
  AND (sp.allowed_project_ids IS NULL OR s.project_id = ANY(sp.allowed_project_ids))`;
const liveKey = `k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > statement_timestamp())`;

// All four observer reads use a separate policy from requesters, approvers and mutations.
// Hold the authorization rows through the audit append. Never send the body before COMMIT.
type Resource = 'session' | 'commits' | 'evidence' | 'source';
export async function readObserved(
  res: express.Response, sessionId: string, resource: Resource,
  load: (client: pg.PoolClient, grant: any) => Promise<any>
) {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  const p = principalOf(res);
  res.set('Cache-Control', 'private, no-store');
  if (!UUID.test(sessionId) || !p.scopes.includes('work-sessions:observe') || !p.scopes.includes('work-sessions:read')) {
    return res.status(404).json(missing);
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const g = (await c.query(
      `SELECT g.*, s.allowed_read_paths, s.allowed_write_paths, s.prohibited_paths, pr.strict_protocol,
              s.status AS session_status, s.expires_at AS session_expires
         FROM session_observation_grant g
         JOIN work_session s ON s.id=g.work_session_id AND s.session_type='automated_work_session'
              AND s.project_id=g.project_id AND s.repository_id=g.repository_id
              AND s.requested_by_principal_id=g.requester_id AND s.sponsor_id=g.creator_id
         JOIN project pr ON pr.id=g.project_id AND pr.creator_id=g.creator_id
         JOIN service_principal sp ON sp.id=g.principal_id AND sp.creator_id=g.creator_id
         JOIN service_principal_key k ON k.principal_id=sp.id AND k.id=$4
        WHERE g.creator_id=$1 AND g.principal_id=$2 AND g.work_session_id=$3
          AND g.revoked_at IS NULL AND g.expires_at > statement_timestamp()
          AND ${eligible} AND ${liveKey}
        FOR SHARE OF g, sp, k, s, pr`,
      [p.creatorId, p.id, sessionId, p.signingKeyId]
    )).rows[0];
    if (!g || (resource === 'evidence' && !g.include_evidence) || (resource === 'source' && !g.source_path)) {
      await c.query('ROLLBACK');
      return res.status(404).json(missing);
    }
    const body = await load(c, g);
    const valid = body && (await c.query(
      `SELECT 1 FROM session_observation_grant g JOIN service_principal sp ON sp.id=g.principal_id
        JOIN service_principal_key k ON k.principal_id=sp.id
        JOIN work_session s ON s.id=g.work_session_id
        WHERE g.id=$1 AND k.id=$2 AND g.expires_at > statement_timestamp() AND ${eligible} AND ${liveKey}
        AND (NOT $3::boolean OR (s.status='active' AND s.expires_at > statement_timestamp()))`,
      [g.id, p.signingKeyId, resource === 'source']
    )).rowCount;
    if (!valid) {
      await c.query('ROLLBACK');
      return res.status(404).json(missing);
    }
    await insertEvent({
      project_id: g.project_id, actor_type: 'system', actor_id: 'principal:' + p.id,
      action: 'session_observation.read', subject_type: 'work_session', subject_id: g.work_session_id,
      payload: { grant_id: g.id, principal_id: p.id, resource,
        commit: body.commit ?? body.evaluation?.commit ?? null, ...(resource === 'source' ? { path: g.source_path } : {}) }
    }, c);
    await c.query('COMMIT');
    return res.json(body);
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally { c.release(); }
}

export const observationSourceRouter = express.Router();
observationSourceRouter.get('/:id/observed-source', requireScope('work-sessions:read'), requireScope('work-sessions:observe'), async (req, res) => {
  const commit = req.query.commit;
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit) || Object.keys(req.query).length !== 1) {
    return res.status(400).json({ error: 'Supply only the real commit ID. The owner selects the file.' });
  }
  try {
    return await readObserved(res, req.params.id, 'source', (c, g) => readSessionFile(c, g, commit));
  } catch (err: any) {
    console.error('[observation] source read failed', err.code);
    return res.status(503).json({ error: 'Unable to provide an audited source read.' });
  }
});

export const observationGrantsRouter = express.Router();
observationGrantsRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const actor = creatorOf(res);
  if (actor.role !== 'owner' || actor.memberId) return res.status(403).json({ error: 'Only the workspace owner may manage observation grants.' });
  next();
});

function view(r: any) {
  return {
    id: r.id, principal_id: r.principal_id, work_session_id: r.work_session_id,
    project_id: r.project_id, repository_id: r.repository_id, requester_id: r.requester_id,
    created_at: new Date(r.created_at).toISOString(), expires_at: new Date(r.expires_at).toISOString(),
    revoked_at: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    include_evidence: r.include_evidence, source_path: r.source_path
  };
}

observationGrantsRouter.get('/', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  const sid = req.query.work_session_id;
  if (sid !== undefined && (typeof sid !== 'string' || !UUID.test(sid))) return res.status(400).json(missing);
  const owner = creatorOf(res).id;
  try {
    // Always include all live grants, even after a long history of revoked or expired grants.
    const rows = await pool.query(
      `SELECT g.*, sp.name FROM session_observation_grant g JOIN service_principal sp ON sp.id=g.principal_id
        WHERE g.creator_id=$1 AND ($2::uuid IS NULL OR g.work_session_id=$2)
        ORDER BY g.created_at DESC`, [owner, sid ?? null]);
    const observers = sid ? (await pool.query(
      `SELECT sp.id, sp.name FROM work_session s JOIN project pr ON pr.id=s.project_id
        JOIN service_principal sp ON sp.creator_id=pr.creator_id
        WHERE s.id=$2 AND pr.creator_id=$1 AND s.sponsor_id=$1 AND s.session_type='automated_work_session'
          AND sp.id<>s.requested_by_principal_id AND ${eligible}
          AND EXISTS (SELECT 1 FROM service_principal_key k WHERE k.principal_id=sp.id AND ${liveKey})
        ORDER BY sp.name`, [owner, sid])).rows : [];
    res.json({ grants: rows.rows.map(r => ({ ...view(r), name: r.name })), observers });
  } catch { res.status(500).json({ error: 'Unable to list observation grants.' }); }
});

async function recordGrant(c: pg.PoolClient, row: any, action: 'created' | 'revoked') {
  await insertEvent({ project_id: row.project_id, actor_type: 'creator', actor_id: row.creator_id,
    action: 'session_observation_grant.' + action, subject_type: 'work_session',
    subject_id: row.work_session_id, payload: view(row) }, c);
}

observationGrantsRouter.post('/', async (req, res) => {
  const b = req.body;
  if (!b || typeof b !== 'object' || Array.isArray(b)
    || Object.keys(b).some(k => !['principal_id','work_session_id','expires_at','include_evidence','source_path'].includes(k))
    || typeof b.principal_id !== 'string' || !UUID.test(b.principal_id)
    || typeof b.work_session_id !== 'string' || !UUID.test(b.work_session_id)
    || (b.include_evidence !== undefined && typeof b.include_evidence !== 'boolean')
    || (b.source_path !== undefined && typeof b.source_path !== 'string')
    || typeof b.expires_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(b.expires_at)
    || !Number.isFinite(Date.parse(b.expires_at)) || Date.parse(b.expires_at) <= Date.now()) {
    return res.status(400).json({ error: 'Send a principal, session, future UTC expiry and optional report or file permissions.' });
  }
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  let c: pg.PoolClient | undefined;
  try {
    c = await pool.connect();
    await c.query('BEGIN');
    const owner = creatorOf(res).id;
    const s = (await c.query(
      `SELECT s.*, pr.strict_protocol, (${eligible} AND EXISTS (
          SELECT 1 FROM service_principal_key k WHERE k.principal_id=sp.id AND ${liveKey})) AS eligible
       FROM work_session s JOIN project pr ON pr.id=s.project_id
       JOIN service_principal sp ON sp.creator_id=pr.creator_id
       WHERE sp.id=$1 AND s.id=$2 AND pr.creator_id=$3 AND s.sponsor_id=$3
         AND s.session_type='automated_work_session' AND sp.id<>s.requested_by_principal_id
       FOR UPDATE OF sp FOR SHARE OF s, pr`, [b.principal_id, b.work_session_id, owner])).rows[0];
    if (!s) { await c.query('ROLLBACK'); return res.status(404).json(missing); }
    if (!s.eligible || (b.source_path !== undefined && (!canShareFile(s, b.source_path) || s.status !== 'active' || new Date(s.expires_at).getTime() <= Date.now()))) {
      await c.query('ROLLBACK');
      return res.status(422).json({ error: 'Use a dedicated active observer. Files must be readable in an active session.' });
    }
    const row = (await c.query(
      `INSERT INTO session_observation_grant
       (creator_id,principal_id,work_session_id,project_id,repository_id,requester_id,expires_at,include_evidence,source_path)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [owner,b.principal_id,s.id,s.project_id,s.repository_id,s.requested_by_principal_id,b.expires_at,b.include_evidence ?? false,b.source_path ?? null])).rows[0];
    await recordGrant(c, row, 'created');
    await c.query('COMMIT');
    res.status(201).json({ grant: view(row) });
  } catch (err: any) {
    await c?.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'Revoke the previous grant first.' });
    res.status(err.code === '23514' ? 422 : 500).json({ error: 'Unable to create observation grant.' });
  } finally { c?.release(); }
});

observationGrantsRouter.post('/:id/revoke', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'No such grant.' });
  let c: pg.PoolClient | undefined;
  try {
    c = await pool.connect();
    await c.query('BEGIN');
    const owner = creatorOf(res).id;
    let row = (await c.query('SELECT * FROM session_observation_grant WHERE id=$1 AND creator_id=$2 FOR UPDATE', [req.params.id, owner])).rows[0];
    if (!row) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'No such grant.' }); }
    if (!row.revoked_at) {
      row = (await c.query('UPDATE session_observation_grant SET revoked_at=statement_timestamp() WHERE id=$1 RETURNING *', [row.id])).rows[0];
      await recordGrant(c, row, 'revoked');
    }
    await c.query('COMMIT');
    res.json({ grant: view(row) });
  } catch {
    await c?.query('ROLLBACK');
    res.status(500).json({ error: 'Unable to revoke observation grant.' });
  } finally { c?.release(); }
});
