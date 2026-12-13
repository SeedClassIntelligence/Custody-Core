import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type pg from 'pg';
import { getDbPool } from './db';
import { withActing } from './actingMember';

/**
 * One organization, several people (docs/WORKSPACE.md).
 *
 * The workspace is the owner's creator record: everything already belongs to it. A signed-in person is one of
 *   owner   the person whose record it is (the first person to sign in on a private instance)
 *   admin   invited; everything the owner can do, except changing the owner, and (unless owner) other admins
 *   viewer  invited; can look at everything, change nothing, download no full-source backups
 *   guest   signed in but not part of the workspace (for example an outside developer opening an invitation link): only their own developer pages
 * A member acts AS the workspace (`creator.id` is the workspace's), so every existing query that is scoped to the owner keeps working unchanged;
 * who really acted is added to what is recorded (server/actingMember.ts).
 *
 * TENANT_MODE=single makes the instance private: the first person to sign in becomes the owner, and after that nobody new gets a workspace.
 * Without it (the original behavior) everyone who signs in gets their own, separate workspace.
 */

export type Role = 'owner' | 'admin' | 'viewer' | 'guest';
export type TenantMode = 'single' | 'open';

export const tenantMode = (): TenantMode => (process.env.TENANT_MODE === 'single' ? 'single' : 'open');
export const MAX_MEMBERS = 100;

export interface Actor {
  /** The workspace's id (the owner's creator id). Empty for a guest. */
  tenantId: string;
  role: Role;
  memberId?: string;
  displayName: string;
}

interface Who {
  userId: string;
  email: string;
  displayName: string;
}
type Q = Pick<pg.Pool, 'query'>;
type Queryable = Pick<pg.Pool, 'query' | 'connect'>;

export class WorkspaceError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

// The owner's record never changes identity, so it is remembered (as before). Members are looked up every time: removal and role changes take effect at once.
const ownerByUser = new Map<string, { id: string; email: string; displayName: string }>();
export const forgetOwners = () => ownerByUser.clear();

async function joinAccountEvent(c: Q, tenantId: string, action: string, payload: Record<string, unknown>) {
  const owner = (await c.query('SELECT identity_id FROM creator WHERE id = $1', [tenantId])).rows[0];
  if (owner) await c.query('SELECT append_account_event($1, $2, $3, $4, $5::jsonb)', [owner.identity_id, 'system', 'workspace', action, JSON.stringify(payload)]);
}

/** Who this login is, and what the workspace lets them do. Creates the owner on first sign-in where the mode allows it. */
export async function resolveActor(db: Queryable, who: Who, mode: TenantMode = tenantMode()): Promise<Actor> {
  const known = ownerByUser.get(who.userId);
  if (known && known.email === who.email) return { tenantId: known.id, role: 'owner', displayName: known.displayName };

  const member = (await db.query(`SELECT id, tenant_id, role, display_name FROM workspace_member WHERE identity_id = $1 AND status = 'active'`, [who.userId])).rows[0];
  if (member) return { tenantId: member.tenant_id, role: member.role, memberId: member.id, displayName: member.display_name || who.displayName };

  const owner = (await db.query('SELECT id, display_name, email FROM creator WHERE identity_id = $1', [who.userId])).rows[0];
  if (owner) {
    if (owner.email !== who.email) await db.query('UPDATE creator SET email = $2, updated_at = now() WHERE id = $1', [owner.id, who.email]);
    ownerByUser.set(who.userId, { id: owner.id, email: who.email, displayName: owner.display_name });
    return { tenantId: owner.id, role: 'owner', displayName: owner.display_name };
  }

  // Someone who was removed stays out, in either mode.
  if ((await db.query(`SELECT 1 FROM workspace_member WHERE status = 'removed' AND (identity_id = $1 OR email = lower($2))`, [who.userId, who.email])).rowCount) {
    return { tenantId: '', role: 'guest', displayName: who.displayName };
  }

  // An invitation for this (confirmed) email address: this login joins.
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const joined = (
      await c.query(
        `UPDATE workspace_member SET identity_id = $1, status = 'active', joined_at = now(), updated_at = now(), display_name = COALESCE(display_name, $3)
          WHERE email = lower($2) AND status = 'invited' AND identity_id IS NULL RETURNING id, tenant_id, role, display_name`,
        [who.userId, who.email, who.displayName]
      )
    ).rows[0];
    if (joined) {
      await joinAccountEvent(c, joined.tenant_id, 'workspace.member_joined', { member_id: joined.id, email: who.email.toLowerCase(), role: joined.role });
      await c.query('COMMIT');
      return { tenantId: joined.tenant_id, role: joined.role, memberId: joined.id, displayName: joined.display_name || who.displayName };
    }

    if (mode === 'single') {
      // The first person to sign in on a private instance owns it. One at a time, so two first logins cannot both become owners.
      await c.query('SELECT pg_advisory_xact_lock(7236001)');
      if ((await c.query('SELECT 1 FROM creator LIMIT 1')).rowCount) {
        await c.query('COMMIT');
        return { tenantId: '', role: 'guest', displayName: who.displayName };
      }
    }
    const created = (
      await c.query(
        `INSERT INTO creator (identity_id, display_name, email) VALUES ($1, $2, $3)
         ON CONFLICT (identity_id) DO UPDATE SET email = EXCLUDED.email, updated_at = now() RETURNING id`,
        [who.userId, who.displayName, who.email]
      )
    ).rows[0];
    await c.query('COMMIT');
    ownerByUser.set(who.userId, { id: created.id, email: who.email, displayName: who.displayName });
    return { tenantId: created.id, role: 'owner', displayName: who.displayName };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** Sets who the request is, the way the real login step does. */
export function applyActor(res: Response, who: Who, actor: Actor) {
  res.locals.creator = { id: actor.tenantId, userId: who.userId, email: who.email, role: actor.role, memberId: actor.memberId, displayName: actor.displayName };
}

const GUEST_PATHS = /^\/(developer|account\/events|team\/me)(\/|$)/;
const DEVELOPER_PATH = /^\/developer(\/|$)/;

/** After the login step: guests reach only their own developer pages; viewers may look but not change or download source. */
export function workspaceGate(req: Request, res: Response, next: NextFunction) {
  const role = (res.locals.creator?.role ?? 'owner') as Role;
  if (role === 'guest') {
    if (GUEST_PATHS.test(req.path)) return next();
    return res.status(403).json({ error: 'This workspace is private. Ask an admin to invite you, then sign in again with the invited email address.', code: 'not_invited', required: 'invitation' });
  }
  if (role === 'viewer' && !DEVELOPER_PATH.test(req.path)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(403).json({ error: 'Your role can look but not change things. Ask an admin.', code: 'viewer_read_only' });
    if (/\/snapshots\/[^/]+\/bundle$/.test(req.path)) return res.status(403).json({ error: 'Your role cannot download full-source backups. Ask an admin.', code: 'viewer_no_downloads' });
  }
  next();
}

// --- the team ---------------------------------------------------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const memberView = (r: any) => ({
  id: r.id as string,
  email: r.email as string,
  display_name: (r.display_name as string | null) ?? null,
  role: r.role as 'owner' | 'admin' | 'viewer',
  status: r.status as 'owner' | 'invited' | 'active',
  joined_at: r.joined_at ? new Date(r.joined_at).toISOString() : null
});

export async function listTeam(db: Queryable, tenantId: string) {
  const owner = (await db.query('SELECT id, display_name, email, created_at FROM creator WHERE id = $1', [tenantId])).rows[0];
  const rows = (await db.query(`SELECT * FROM workspace_member WHERE tenant_id = $1 AND status <> 'removed' ORDER BY created_at`, [tenantId])).rows;
  return [memberView({ id: owner.id, email: owner.email, display_name: owner.display_name, role: 'owner', status: 'owner', joined_at: owner.created_at }), ...rows.map(memberView)];
}

function requireAdmin(actor: { role: Role }) {
  if (actor.role !== 'owner' && actor.role !== 'admin') throw new WorkspaceError(403, 'Only an owner or admin can manage the team.', 'forbidden');
}

async function teamEvent(db: Q, tenantId: string, action: string, payload: Record<string, unknown>) {
  const owner = (await db.query('SELECT identity_id FROM creator WHERE id = $1', [tenantId])).rows[0];
  await db.query('SELECT append_account_event($1, $2, $3, $4, $5::jsonb)', [owner.identity_id, 'creator', tenantId, action, JSON.stringify(withActing(payload))]);
}

export async function inviteMember(db: Queryable, actor: { tenantId: string; role: Role }, body: unknown) {
  requireAdmin(actor);
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => !['email', 'role'].includes(k))) throw new WorkspaceError(400, 'Send { "email", "role" }.', 'invalid');
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  if (!EMAIL.test(email) || email.length > 320) throw new WorkspaceError(400, 'That is not an email address.', 'invalid');
  if (b.role !== 'admin' && b.role !== 'viewer') throw new WorkspaceError(400, 'role must be "admin" or "viewer".', 'invalid');
  if (b.role === 'admin' && actor.role !== 'owner') throw new WorkspaceError(403, 'Only the owner can invite an admin.', 'forbidden');
  if ((await db.query('SELECT 1 FROM creator WHERE lower(email) = $1', [email])).rowCount) throw new WorkspaceError(409, 'That person already owns a workspace here.', 'conflict');
  if (((await db.query(`SELECT count(*)::int AS n FROM workspace_member WHERE tenant_id = $1 AND status <> 'removed'`, [actor.tenantId])).rows[0].n as number) >= MAX_MEMBERS) {
    throw new WorkspaceError(429, `The team already has ${MAX_MEMBERS} people.`, 'too_many');
  }
  const existing = (await db.query('SELECT * FROM workspace_member WHERE email = $1', [email])).rows[0];
  let row;
  if (!existing) {
    row = (await db.query(`INSERT INTO workspace_member (tenant_id, email, role, status, invited_by) VALUES ($1, $2, $3, 'invited', $4) RETURNING *`, [actor.tenantId, email, b.role, `${actor.role}:${actor.tenantId}`])).rows[0];
  } else if (existing.tenant_id !== actor.tenantId) {
    throw new WorkspaceError(409, 'That person is already part of another workspace.', 'conflict');
  } else if (existing.status === 'removed') {
    // Invited again after being removed: back in, with the role chosen now.
    row = (
      await db.query(
        `UPDATE workspace_member SET status = $2, role = $3, removed_at = NULL, updated_at = now(), invited_by = $4 WHERE id = $1 RETURNING *`,
        [existing.id, existing.identity_id ? 'active' : 'invited', b.role, `${actor.role}:${actor.tenantId}`]
      )
    ).rows[0];
  } else {
    throw new WorkspaceError(409, existing.status === 'invited' ? 'That person has already been invited.' : 'That person is already on the team.', 'conflict');
  }
  await teamEvent(db, actor.tenantId, 'workspace.member_invited', { member_id: row.id, email, role: row.role });
  return memberView(row);
}

async function targetOf(db: Queryable, actor: { tenantId: string; role: Role }, id: string) {
  requireAdmin(actor);
  if (!UUID.test(id)) throw new WorkspaceError(404, 'No such person.', 'not_found');
  const row = (await db.query(`SELECT * FROM workspace_member WHERE id = $1 AND tenant_id = $2 AND status <> 'removed'`, [id.toLowerCase(), actor.tenantId])).rows[0];
  if (!row) throw new WorkspaceError(404, 'No such person.', 'not_found');
  return row;
}

export async function changeRole(db: Queryable, actor: { tenantId: string; role: Role }, id: string, role: unknown) {
  const t = await targetOf(db, actor, id);
  if (role !== 'admin' && role !== 'viewer') throw new WorkspaceError(400, 'role must be "admin" or "viewer".', 'invalid');
  if ((t.role === 'admin' || role === 'admin') && actor.role !== 'owner') throw new WorkspaceError(403, 'Only the owner can make or change an admin.', 'forbidden');
  if (t.role === role) return memberView(t);
  const row = (await db.query('UPDATE workspace_member SET role = $2, updated_at = now() WHERE id = $1 RETURNING *', [t.id, role])).rows[0];
  await teamEvent(db, actor.tenantId, 'workspace.member_role_changed', { member_id: t.id, email: t.email, from: t.role, to: role });
  return memberView(row);
}

export async function removeMember(db: Queryable, actor: { tenantId: string; role: Role }, id: string) {
  const t = await targetOf(db, actor, id);
  if (t.role === 'admin' && actor.role !== 'owner') throw new WorkspaceError(403, 'Only the owner can remove an admin.', 'forbidden');
  const row = (await db.query(`UPDATE workspace_member SET status = 'removed', removed_at = now(), updated_at = now() WHERE id = $1 RETURNING *`, [t.id])).rows[0];
  await teamEvent(db, actor.tenantId, 'workspace.member_removed', { member_id: t.id, email: t.email, role: t.role, was: t.status });
  return memberView({ ...row, status: 'invited' });
}

// --- routes -----------------------------------------------------------------------------------------------------------------

function fail(res: Response, err: any, what: string) {
  if (err instanceof WorkspaceError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`[workspace] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}
const me = (res: Response) => res.locals.creator as { id: string; role: Role; email: string; displayName?: string; memberId?: string };

/** Behind the full login and the workspace gate. Mounted at /api/v1/team. */
export const teamRouter = express.Router();

teamRouter.get('/me', (_req, res) => {
  const c = me(res);
  res.json({ me: { role: c.role, email: c.email, display_name: c.displayName ?? null }, mode: tenantMode() });
});

teamRouter.get('/', async (_req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const c = me(res);
    res.json({ me: { role: c.role, email: c.email, display_name: c.displayName ?? null }, mode: tenantMode(), members: await listTeam(pool, c.id) });
  } catch (err) {
    fail(res, err, 'listing the team');
  }
});

teamRouter.post('/invitations', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const c = me(res);
    res.status(201).json({ member: await inviteMember(pool, { tenantId: c.id, role: c.role }, req.body) });
  } catch (err) {
    fail(res, err, 'inviting');
  }
});

teamRouter.post('/members/:id/role', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const c = me(res);
    res.json({ member: await changeRole(pool, { tenantId: c.id, role: c.role }, req.params.id, req.body?.role) });
  } catch (err) {
    fail(res, err, 'changing a role');
  }
});

teamRouter.post('/members/:id/remove', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const c = me(res);
    res.json({ member: await removeMember(pool, { tenantId: c.id, role: c.role }, req.params.id) });
  } catch (err) {
    fail(res, err, 'removing');
  }
});
