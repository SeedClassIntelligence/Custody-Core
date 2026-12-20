import { codeHomeRouter } from '../../server/codeHomeRoutes';
import { observationGrantsRouter } from '../../server/sessionObservation';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { getDbPool } from '../../server/db';
import { gatewayRouter } from '../../server/gateway/router';
import { sessionGatewayRouter } from '../../server/gateway/sessionRouter';
import { githubApiRouter, githubCallbackRouter } from '../../server/githubRoutes';
import { projectExtrasRouter } from '../../server/doors';
import { developerRouter } from '../../server/developerRoutes';
import { snapshotsRouter } from '../../server/snapshotRoutes';
import { historyRouter } from '../../server/history';
import { agentsRouter } from '../../server/agents';
import { isolatedRouter, isolatedConnector } from '../../server/isolated';
import { strictProtocolRouter } from '../../server/strictProtocol';
import { gateRouter } from '../../server/gateEvidence';
import { usageRouter } from '../../server/quotas';
import { holdsCreatorRouter } from '../../server/holds';
import { cloudflareRouter, siteRouter } from '../../server/sites';
import { applyActor, resolveActor, teamRouter, workspaceGate } from '../../server/workspace';
import { runAsMember } from '../../server/actingMember';
import { listProjects } from '../../server/projectList';
import { workSessionsCreatorRouter } from '../../server/workSessions';
import { evidenceCreatorRouter } from '../../server/evidence';
import { attributionCreatorRouter } from '../../server/attribution';
import { attestationCreatorRouter, authoritiesRouter, submissionGrantsRouter } from '../../server/attestation';
import { promotionCreatorRouter, promotionDecisionRouter } from '../../server/promotion';
import { webhookEndpointsRouter } from '../../server/webhooks';

/**
 * The real API routers behind a test login step that sets the creator, as the real login does after its checks
 * (login itself is tested in auth_api.test.ts and second_factor.test.ts). Creators are real rows.
 */
export interface Harness {
  base: string;
  newCreator(label: string): Promise<{ id: string; userId: string; email: string }>;
  api(who: { id: string }, method: string, path: string, body?: unknown): Promise<{ status: number; body: any; headers: Headers }>;
  /** As a login that is not (yet) known: the identity is resolved the way a real sign-in is (owner, member, invited, or guest). */
  apiAs(who: { userId: string; email: string; displayName?: string }, method: string, path: string, body?: unknown): Promise<{ status: number; body: any; headers: Headers }>;
  stop(): Promise<void>;
}

export async function startHarness(): Promise<Harness> {
  const db = getDbPool()!;
  const app = express();
  app.use('/git/sessions', sessionGatewayRouter);
  app.use('/git', gatewayRouter);
  app.use('/github', githubCallbackRouter);
  app.use(express.json());
  app.post('/api/isolated-connector', isolatedConnector);
  const api = express.Router();
  // The real login resolution (server/workspace.ts), after a stand-in for the parts that need Supabase (the session and the authenticator code).
  api.use(async (req, res, next) => {
    let who: { userId: string; email: string; displayName: string } | null = null;
    const identity = req.header('x-test-identity');
    if (identity) {
      const [userId, email, displayName] = identity.split('|');
      who = { userId, email, displayName: displayName || 'Tester' };
    } else {
      const id = req.header('x-test-creator');
      const row = id ? (await db.query('SELECT id, identity_id, email, display_name FROM creator WHERE id = $1', [id])).rows[0] : null;
      if (row) who = { userId: row.identity_id, email: row.email, displayName: row.display_name };
    }
    if (!who) return res.status(401).json({ error: 'test login missing' });
    applyActor(res, who, await resolveActor(db, who));
    next();
  });
  api.use(workspaceGate);
  api.use(runAsMember);
  api.use('/team', teamRouter);
  // The project list, as server.ts serves it (filtered for a member who is limited to some projects).
  api.get('/projects', async (_req, res) => res.json({ projects: await listProjects(db, (res.locals.creator as any).id, (res.locals.accessibleProjects as string[] | null | undefined) ?? null), connected: true }));
  api.use('/github', githubApiRouter);
  api.use('/projects/:id', projectExtrasRouter);
  api.use('/developer', developerRouter);
  api.use('/projects/:id/snapshots', snapshotsRouter);
  api.use('/projects/:id/repositories', historyRouter, codeHomeRouter);
  api.use('/agents', agentsRouter);
  api.use('/projects/:id/isolated', isolatedRouter);
  api.use('/projects/:id/strict-protocol', strictProtocolRouter);
  api.use('/projects/:id/gate', gateRouter);
  api.use('/usage', usageRouter);
  api.use('/projects/:id', holdsCreatorRouter);
  api.use('/cloudflare', cloudflareRouter);
  api.use('/projects/:id/site', siteRouter);
  api.use('/projects/:id/work-sessions', workSessionsCreatorRouter);
  api.use('/projects/:id/work-sessions', evidenceCreatorRouter);
  api.use('/projects/:id/work-sessions', attributionCreatorRouter);
  api.use('/projects/:id/work-sessions', attestationCreatorRouter);
  api.use('/attestation-authorities', authoritiesRouter);
  api.use('/attestation-submission-grants', submissionGrantsRouter);
  api.use('/session-observation-grants', observationGrantsRouter);
  api.use('/projects/:id/work-sessions', promotionCreatorRouter);
  api.use('/projects/:id/promotions', promotionDecisionRouter);
  api.use('/webhook-endpoints', webhookEndpointsRouter);
  app.use('/api/v1', api);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;

  return {
    base,
    async newCreator(label) {
      const userId = `user-${crypto.randomUUID()}`;
      const email = `${label}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}@example.com`;
      const id = (await db.query('INSERT INTO creator (identity_id, display_name, email) VALUES ($1, $2, $3) RETURNING id', [userId, label, email])).rows[0].id;
      return { id, userId, email };
    },
    async api(who, method, path, body) {
      const res = await fetch(`${base}/api/v1${path}`, {
        method,
        redirect: 'manual',
        headers: { 'x-test-creator': who.id, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
    },
    async apiAs(who, method, path, body) {
      const res = await fetch(`${base}/api/v1${path}`, {
        method,
        redirect: 'manual',
        headers: { 'x-test-identity': `${who.userId}|${who.email}|${who.displayName ?? 'Tester'}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
    },
    stop: () => new Promise<void>((r) => server.close(() => r()))
  };
}
