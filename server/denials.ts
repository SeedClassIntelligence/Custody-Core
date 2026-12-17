import type { Request, RequestHandler, Response } from 'express';
import { getDbPool, insertEvent } from './db';
import type { AuthenticatedPrincipal } from './servicePrincipalAuth';
import { recordAccountEvent } from './servicePrincipals';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const reasons: Record<number, string> = {
  400: 'invalid_request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not_found',
  405: 'method_not_allowed', 409: 'conflict', 422: 'requirements_not_met', 429: 'rate_limited'
};

// Only server-defined operation names and codes go into the record. Never store a URL,
// authorization header, raw request, exception, assertion or free-form error message.
function details(req: Request, res: Response) {
  const path = req.originalUrl.split('?')[0].toLowerCase();
  const parts = path.split('/');
  const action = parts[1] === 'git' ? res.locals.gitOperation ?? 'git' :
    parts[2] === 'v2' && parts[3] === 'work-sessions' ? 'work-sessions' :
    parts[3] === 'projects' ? 'projects' : 'account';
  const route = req.route?.path;
  const operation = typeof route === 'string' ? action + route : action;
  const status = res.statusCode;
  return {
    method: req.method, operation, status,
    reason: res.locals.deniedScope ? 'missing_scope' : res.locals.denialCode ?? reasons[status] ?? 'denied',
    ...(res.locals.deniedScope ? { required_scope: res.locals.deniedScope } : {})
  };
}

async function persist(req: Request, res: Response, payload: ReturnType<typeof details>) {
  const db = getDbPool();
  if (!db) throw Error('No audit database');
  const git = res.locals.gitActor;
  if (git) {
    await insertEvent({
      project_id: git.projectId, actor_type: 'gateway', actor_id: git.actor,
      action: 'git.access_denied', subject_type: git.type, subject_id: git.id, payload
    });
    return;
  }
  const principal: AuthenticatedPrincipal | undefined = res.locals.principal;
  const creator = res.locals.creator;
  const owner = principal?.creatorId ?? creator?.id;
  const actor = principal ? 'principal:' + principal.id : 'creator:' + owner;
  if (!owner) {
    // An unverified request must never be able to write to somebody's project.
    console.warn('[access-denied]', JSON.stringify({ ...payload, at: new Date().toISOString() }));
    return;
  }
  const parts = req.originalUrl.split('?')[0].toLowerCase().split('/');
  const project = parts[3] === 'projects' ? parts[4] :
    parts[3] === 'work-sessions' && !parts[4] ? req.body?.project_id ?? req.query.project_id : undefined;
  const sid = parts[3] === 'work-sessions' ? parts[4] : parts[5] === 'work-sessions' ? parts[6] : undefined;
  const projectId = typeof project === 'string' && uuid.test(project) ? project : null;
  const sessionId = sid && uuid.test(sid) ? sid : null;
  // Resolve a session and its project against the authenticated tenant, including
  // for early scope refusals. A guessed id in another tenant never receives an event.
  const target = (projectId || sessionId) && (await db.query(
    `SELECT p.id, s.id AS session_id FROM project p
       LEFT JOIN work_session s ON s.project_id = p.id AND s.id = $3
       WHERE p.creator_id = $1 AND (p.id = $2 OR ($2 IS NULL AND s.id IS NOT NULL))`,
    [owner, projectId, sessionId]
  )).rows[0];
  if (target) {
    await insertEvent({
      project_id: target.id, actor_type: principal ? 'system' : 'creator',
      actor_id: principal ? actor : owner, action: 'api.denied',
      subject_type: target.session_id ? 'work_session' : 'project',
      subject_id: target.session_id ?? target.id, payload
    });
    return;
  }
  const client = await db.connect();
  try {
    await recordAccountEvent(client, owner, actor, 'api.denied', payload);
  } finally {
    client.release();
  }
}

// Await the append before ending the response. The denied operation may have rolled
// back its transaction, so this write uses a separate transaction. Do not change the
// public error or reveal whether a resource exists if audit persistence fails.
export const auditDenials: RequestHandler = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (typeof body?.code === 'string' && /^[a-z][a-z_0-9]{0,63}$/.test(body.code)) res.locals.denialCode = body.code;
    return json(body);
  };
  const end = res.end.bind(res);
  let recorded = false;
  res.end = function (...args: any[]) {
    if (res.statusCode < 400 || res.statusCode >= 500 || recorded) return end(...args);
    recorded = true;
    const payload = details(req, res);
    void persist(req, res, payload).catch(() => {
      console.error('[denial-audit-failed]', JSON.stringify({ ...payload, at: new Date().toISOString(),
        actor: res.locals.principal?.id ?? res.locals.creator?.id ?? res.locals.gitActor?.actor }));
    }).finally(() => end(...args));
    return res;
  } as Response['end'];
  next();
};
