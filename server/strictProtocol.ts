import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import { PROTOCOL_PATHS } from './protocolPaths';

/**
 * The per-project switch for the strict protocol (docs/STRICT_PROTOCOL.md). Step 1 of docs/design/FORGE_STRICT_PROTOCOL.md: while it is on,
 * the protocol's own files are off limits to automated sessions (server/protocolPaths.ts). Off by default.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What switching it on does today, in plain words, for the screens and the API. */
export const EFFECTS = [
  'Automated sessions cannot read or write the protocol\'s own files (the paths listed here): they are added to every session\'s prohibited paths.',
  'Outside developers\' pushes through a door are refused if they change those files.',
  'If your CI is connected (see the check below), AI work cannot be promoted until your CI reports that the checks passed for that exact change.'
] as const;

export class StrictProtocolError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

const view = (enabled: boolean) => ({ enabled, protocol_paths: [...PROTOCOL_PATHS], effects: [...EFFECTS] });

export async function readStrictProtocol(pool: pg.Pool, creatorId: string, projectId: string) {
  if (!UUID.test(projectId)) throw new StrictProtocolError(404, 'No such project.', 'not_found');
  const row = (await pool.query('SELECT strict_protocol FROM project WHERE id = $1 AND creator_id = $2', [projectId, creatorId])).rows[0];
  if (!row) throw new StrictProtocolError(404, 'No such project.', 'not_found');
  return view(row.strict_protocol === true);
}

export async function setStrictProtocol(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string, body: unknown) {
  if (actor.role !== 'owner' && actor.role !== 'admin') throw new StrictProtocolError(403, 'Only the owner or an admin of the workspace can change the strict protocol.', 'forbidden');
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'enabled') || typeof b.enabled !== 'boolean') {
    throw new StrictProtocolError(400, 'Send { "enabled": true } or { "enabled": false }.', 'invalid');
  }
  const enabled = b.enabled;
  if (!UUID.test(projectId)) throw new StrictProtocolError(404, 'No such project.', 'not_found');
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const row = (await c.query('SELECT strict_protocol FROM project WHERE id = $1 AND creator_id = $2 FOR UPDATE', [projectId, actor.creatorId])).rows[0];
    if (!row) {
      await c.query('ROLLBACK');
      throw new StrictProtocolError(404, 'No such project.', 'not_found');
    }
    if ((row.strict_protocol === true) !== enabled) {
      await c.query('UPDATE project SET strict_protocol = $2 WHERE id = $1', [projectId, enabled]);
      await insertEvent(
        {
          project_id: projectId,
          actor_type: 'creator',
          actor_id: actor.creatorId,
          action: 'project.strict_protocol_changed',
          subject_type: 'project',
          subject_id: projectId,
          payload: { enabled, previous: row.strict_protocol === true, protocol_paths: [...PROTOCOL_PATHS] }
        },
        c
      );
    }
    await c.query('COMMIT');
    return view(enabled);
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

function fail(res: express.Response, err: any, what: string) {
  if (err instanceof StrictProtocolError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`[strict-protocol] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}

/** The owner, behind the full login. Mounted at /api/v1/projects/:id/strict-protocol. */
export const strictProtocolRouter = express.Router({ mergeParams: true });

strictProtocolRouter.get('/', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json(await readStrictProtocol(pool, creatorOf(res).id, String((req.params as any).id)));
  } catch (err) {
    fail(res, err, 'reading');
  }
});

strictProtocolRouter.post('/', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const c = creatorOf(res);
    res.json(await setStrictProtocol(pool, { creatorId: c.id, role: c.role }, String((req.params as any).id), req.body));
  } catch (err) {
    fail(res, err, 'changing');
  }
});
