import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import type { AuthenticatedPrincipal } from './servicePrincipalAuth';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only the two exact-session evidence GET routes use this policy. Never use it to authorize a mutation. */
export function evidenceVisibleTo(p: AuthenticatedPrincipal) {
  return {
    params: [p.creatorId, p.id, p.scopes.includes('work-sessions:approve'), p.allowedProjectIds, p.scopes.includes('work-sessions:observe')],
    where: `s.session_type = 'automated_work_session'
      AND s.project_id IN (SELECT id FROM project WHERE creator_id = $1)
      AND ($4::uuid[] IS NULL OR s.project_id = ANY($4::uuid[]))
      AND (s.requested_by_principal_id = $2 OR $3::boolean OR ($5::boolean AND EXISTS (
        SELECT 1 FROM session_observation_grant g
        WHERE g.principal_id = $2 AND g.creator_id = $1 AND g.work_session_id = s.id
          AND g.project_id = s.project_id AND g.repository_id = s.repository_id
          AND g.requester_id = s.requested_by_principal_id AND s.sponsor_id = g.creator_id
          AND g.revoked_at IS NULL AND g.expires_at > statement_timestamp()
      )))`
  };
}

/** Mounted behind the existing creator login and MFA, never machine authentication. */
export const observationGrantsRouter = express.Router();

function view(r: any) {
  return { id: r.id, principal_id: r.principal_id, work_session_id: r.work_session_id,
    project_id: r.project_id, repository_id: r.repository_id, requester_id: r.requester_id,
    created_at: new Date(r.created_at).toISOString(), expires_at: new Date(r.expires_at).toISOString(),
    revoked_at: r.revoked_at ? new Date(r.revoked_at).toISOString() : null };
}

observationGrantsRouter.get('/', async (_req, res) => {
  const pool = getDbPool(); if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const rows = await pool.query('SELECT * FROM session_observation_grant WHERE creator_id=$1 ORDER BY created_at DESC LIMIT 100', [creatorOf(res).id]);
    res.json({ grants: rows.rows.map(view) });
  } catch { res.status(500).json({ error: 'Unable to list observation grants.' }); }
});

observationGrantsRouter.post('/', async (req, res) => {
  const b = req.body;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some(k => !['principal_id','work_session_id','expires_at'].includes(k))
    || typeof b.principal_id !== 'string' || !UUID.test(b.principal_id) || typeof b.work_session_id !== 'string' || !UUID.test(b.work_session_id)
    || typeof b.expires_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(b.expires_at)
    || !Number.isFinite(Date.parse(b.expires_at)) || Date.parse(b.expires_at) <= Date.now()) {
    return res.status(400).json({ error: 'Send principal_id, work_session_id and a future UTC expires_at.' });
  }
  const pool = getDbPool(); if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  let c: pg.PoolClient | undefined;
  try {
    c = await pool.connect();
    await c.query('BEGIN');
    const owner = creatorOf(res).id;
    const sp = (await c.query('SELECT * FROM service_principal WHERE id=$1 AND creator_id=$2 FOR SHARE', [b.principal_id,owner])).rows[0];
    const s = (await c.query(`SELECT s.* FROM work_session s JOIN project p ON p.id=s.project_id
      WHERE s.id=$1 AND p.creator_id=$2 AND s.sponsor_id=$2 AND s.session_type='automated_work_session' FOR SHARE OF s`, [b.work_session_id,owner])).rows[0];
    if (!sp || !s) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'No such principal or work session.' }); }
    if (sp.status !== 'active' || (sp.expires_at && new Date(sp.expires_at).getTime() <= Date.now())
      || !['work-sessions:read','work-sessions:observe'].every(scope => sp.allowed_scopes.includes(scope))
      || (sp.allowed_project_ids && !sp.allowed_project_ids.includes(s.project_id))) {
      await c.query('ROLLBACK'); return res.status(422).json({ error: 'Observer must be active, hold read and observe scopes, and have access to this project.' });
    }
    const row = (await c.query(`INSERT INTO session_observation_grant
      (creator_id,principal_id,work_session_id,project_id,repository_id,requester_id,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [owner,sp.id,s.id,s.project_id,s.repository_id,s.requested_by_principal_id,b.expires_at])).rows[0];
    await insertEvent({ project_id:s.project_id, actor_type:'creator', actor_id:owner, action:'session_observation_grant.created', subject_type:'work_session', subject_id:s.id, payload:view(row) },c);
    await c.query('COMMIT'); res.status(201).json({ grant:view(row) });
  } catch (err: any) {
    await c?.query('ROLLBACK').catch(() => undefined);
    res.status(err.code === '23514' ? 422 : 500).json({ error:'Unable to create observation grant.' });
  } finally { c?.release(); }
});

observationGrantsRouter.post('/:id/revoke', async (req,res) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error:'No such grant.' });
  const pool=getDbPool(); if (!pool) return res.status(503).json({error:'Database not connected.'});
  let c: pg.PoolClient | undefined;
  try {
    c=await pool.connect();
    await c.query('BEGIN'); const owner=creatorOf(res).id;
    let row=(await c.query('SELECT * FROM session_observation_grant WHERE id=$1 AND creator_id=$2 FOR UPDATE',[req.params.id,owner])).rows[0];
    if (!row) { await c.query('ROLLBACK'); return res.status(404).json({error:'No such grant.'}); }
    if (!row.revoked_at) {
      row=(await c.query('UPDATE session_observation_grant SET revoked_at=statement_timestamp() WHERE id=$1 RETURNING *',[row.id])).rows[0];
      await insertEvent({project_id:row.project_id,actor_type:'creator',actor_id:owner,action:'session_observation_grant.revoked',subject_type:'work_session',subject_id:row.work_session_id,payload:view(row)},c);
    }
    await c.query('COMMIT'); res.json({grant:view(row)});
  } catch { await c?.query('ROLLBACK').catch(() => undefined); res.status(500).json({error:'Unable to revoke observation grant.'}); }
  finally { c?.release(); }
});
