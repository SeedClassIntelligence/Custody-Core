import { codeHomeRouter } from './server/codeHomeRoutes';
import { observationGrantsRouter, observationSourceRouter } from './server/sessionObservation';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
dotenv.config();

import {
  getDbPool,
  appDatabaseConfigProblem,
  runMigrations,
  getProjectEvents,
  verifyServerProjectEvents,
  insertEvent
} from './server/db';
import { authenticate, creatorOf } from './server/auth';
import { streamProjectUpdates } from './server/projectUpdates';
import { auditDenials } from './server/denials';
import { mfaRouter } from './server/mfa';
import { gatewayRouter } from './server/gateway/router';
import { sessionGatewayRouter } from './server/gateway/sessionRouter';
import { sessionProvisioningRouter } from './server/sessionProvisioning';
import { evidenceCreatorRouter, evidenceV2Router } from './server/evidence';
import { attributionCreatorRouter, attributionV2Router } from './server/attribution';
import { attestationCreatorRouter, attestationV2Router, authoritiesRouter, submissionGrantsRouter } from './server/attestation';
import { promotionCreatorRouter, promotionDecisionRouter, promotionV2Router } from './server/promotion';
import { webhookEndpointsRouter } from './server/webhooks';
import { openApiDocument } from './server/openapi';
import { vaultEncrypting } from './server/vault';
import { findScanner } from './server/gateway/scanner';
import { githubApiRouter, githubCallbackRouter } from './server/githubRoutes';
import { githubConfig } from './server/github';
import { projectExtrasRouter } from './server/doors';
import { historyRouter } from './server/history';
import { agentsRouter } from './server/agents';
import { isolatedRouter, isolatedConnector } from './server/isolated';
import { teamRouter, workspaceGate } from './server/workspace';
import { listProjects } from './server/projectList';
import { strictProtocolRouter } from './server/strictProtocol';
import { gateRouter } from './server/gateEvidence';
import { cloudflareRouter, siteRouter } from './server/sites';
import { frontDoor } from './server/frontDoor';
import { holdsCreatorRouter, holdsV2Router } from './server/holds';
import { enforceQuota, quotaConfigProblems, quotaResponse, usageRouter } from './server/quotas';
import { apiPerPerson, apiSignInFailures, gitPerAddress, gitPushesPerAddress, gitSignInFailures, heavyPerPerson, ipFlood, machineSignInFailures, mfaPerAddress, rateConfigProblems, trustProxyHops } from './server/rateLimit';
import { runAsMember } from './server/actingMember';
import { developerRouter } from './server/developerRoutes';
import { schedulerStatus, startScheduler } from './server/scheduler';
import { snapshotsRouter } from './server/snapshotRoutes';
import { v2Router } from './server/servicePrincipalAuth';
import { workSessionsCreatorRouter, workSessionsV2Router } from './server/workSessions';
import { verifyAccountChain } from './shared/crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProduction = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3000;

function serverError(res: express.Response, err: any, what: string) {
  // Internal details (database messages, stack traces) stay in the server log, not in the response.
  console.error(`[server] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}

export const app = express();
// Behind a proxy (Render) the visitor's address is the forwarded one; elsewhere a client must not be able to choose its own with a header.
app.set('trust proxy', trustProxyHops());
// A flood guard in front of everything, then the gateway's own limits (docs/RATE_LIMITS.md).
app.use(['/api', '/git'], auditDenials);
app.use(ipFlood);
app.use('/git', gitPerAddress, gitPushesPerAddress, gitSignInFailures);
// The git gateway streams git's own request bodies, so it comes before any body parsing.
// Automated sessions have their own address (/git/sessions/<id>/...) and their own credential; it is matched first.
app.use('/git/sessions', sessionGatewayRouter);
app.use('/git', gatewayRouter);
// Where GitHub sends the browser back after the App is installed.
app.use('/github', githubCallbackRouter);
app.use(express.json());
app.post('/api/isolated-connector', machineSignInFailures, isolatedConnector);

// --- API Routes (/api/v1/*) ---
const apiRouter = express.Router();

// Health and connection status
  apiRouter.get('/health', async (_req, res) => {
    const hasDb = getDbPool() !== null;
    let dbStatus = 'not_connected';

    if (hasDb) {
      try {
        const pool = getDbPool();
        const client = await pool!.connect();
        await client.query('SELECT 1');
        client.release();
        dbStatus = 'connected';
      } catch (err: any) {
        // The reason stays in the server log: this endpoint is open to anyone.
        dbStatus = 'error';
        console.error('[health] database check failed:', err?.message ?? err);
      }
    }

    res.json({
      status: 'ok',
      service: 'Custody Core Server',
      milestone: 'Milestone 3: git gateway',
      database: {
        status: dbStatus,
        configured: hasDb
      },
      gateway: {
        github_app_configured: githubConfig() !== null,
        secret_scanner: findScanner() ? 'installed' : 'missing'
      },
      vault: { encrypting: vaultEncrypting() },
      scheduler: (({ started_at, last_tick_at, last_error }) => ({ started_at, last_tick_at, ok: started_at ? !last_error : null }))(schedulerStatus()),
      time: new Date().toISOString()
    });
  });

  // The authenticator-code step: needs a real Supabase session, not the code step itself.
  apiRouter.use('/mfa', mfaPerAddress, mfaRouter);

  // Everything below requires a full login: session, confirmed email and the code step passed on this server.
  // Only /health above is open.
  apiRouter.use(apiSignInFailures);
  apiRouter.use(authenticate);
  // Who in the workspace this is: people who are not part of it reach only their own developer pages, viewers can only look,
  // and what a member does is recorded under their own name (docs/WORKSPACE.md).
  apiRouter.use(runAsMember);
  apiRouter.use(workspaceGate);
  apiRouter.use(apiPerPerson, heavyPerPerson);
  apiRouter.use('/team', teamRouter);

  // The signed-in person's own account record (for example lockouts), with a verification of its chain.
  apiRouter.get('/account/events', async (_req, res) => {
    const db = getDbPool();
    if (!db) return res.status(503).json({ error: 'Database not connected.' });
    try {
      const rows = (await db.query('SELECT * FROM account_event WHERE account_id = $1 ORDER BY seq', [creatorOf(res).userId])).rows;
      const events = rows.map((r) => ({ ...r, seq: Number(r.seq) }));
      const check = await verifyAccountChain(events.map((e) => ({ ...e, timestamp: e.hashed_timestamp })));
      res.json({ events, valid: check.isValid, broken_at_seq: check.brokenAtSeq ?? null, count: events.length });
    } catch (err: any) {
      serverError(res, err, 'reading account events');
    }
  });

  apiRouter.use('/github', githubApiRouter);
  apiRouter.use('/projects/:id', projectExtrasRouter);
  apiRouter.use('/developer', developerRouter);
  apiRouter.use('/projects/:id/snapshots', snapshotsRouter);
  apiRouter.use('/projects/:id/repositories', historyRouter, codeHomeRouter);
  apiRouter.use('/agents', agentsRouter);
  apiRouter.use('/projects/:id/isolated', isolatedRouter);
  apiRouter.use('/projects/:id/strict-protocol', strictProtocolRouter);
  apiRouter.use('/projects/:id/gate', gateRouter);
  apiRouter.use('/usage', usageRouter);
  apiRouter.use('/projects/:id', holdsCreatorRouter);
  apiRouter.use('/cloudflare', cloudflareRouter);
  apiRouter.use('/projects/:id/site', siteRouter);
  apiRouter.use('/projects/:id/work-sessions', workSessionsCreatorRouter);
  apiRouter.use('/projects/:id/work-sessions', evidenceCreatorRouter);
  apiRouter.use('/projects/:id/work-sessions', attributionCreatorRouter);
  apiRouter.use('/projects/:id/work-sessions', attestationCreatorRouter);
  apiRouter.use('/attestation-authorities', authoritiesRouter);
  apiRouter.use('/attestation-submission-grants', submissionGrantsRouter);
  apiRouter.use('/session-observation-grants', observationGrantsRouter);
  apiRouter.use('/projects/:id/work-sessions', promotionCreatorRouter);
  apiRouter.use('/projects/:id/promotions', promotionDecisionRouter);
  apiRouter.use('/webhook-endpoints', webhookEndpointsRouter);

  apiRouter.get('/me', (_req, res) => {
    const creator = creatorOf(res);
    res.json({ creator: { id: creator.id, email: creator.email } });
  });

  apiRouter.get('/projects', async (req, res) => {
    const db = getDbPool();
    if (!db) {
      return res.json({
        projects: [],
        connected: false,
        message: 'Database not connected. Configure DATABASE_URL in environment secrets.'
      });
    }

    try {
      const projects = await listProjects(db, creatorOf(res).id, (res.locals.accessibleProjects as string[] | null | undefined) ?? null);

      res.json({
        projects,
        connected: true
      });
    } catch (err: any) {
      serverError(res, err, 'listing projects');
    }
  });

  apiRouter.post('/projects', async (req, res) => {
    const db = getDbPool();
    if (!db) {
      return res.status(503).json({
        error: 'Database not connected. Cannot persist projects without DATABASE_URL.'
      });
    }

    // Whatever the client sends as creator_id is ignored: the owner is the logged-in creator.
    const { name, purpose, repositories, split_core } = req.body ?? {};
    const creatorId = creatorOf(res).id;
    if (!name || !purpose) {
      return res.status(400).json({ error: 'Project name and purpose are required.' });
    }
    if (typeof name !== 'string' || typeof purpose !== 'string' || name.length > 200 || purpose.length > 5000) {
      return res.status(400).json({ error: 'Project name (up to 200 characters) and purpose (up to 5000) must be text.' });
    }
    if (
      repositories !== undefined &&
      (!Array.isArray(repositories) ||
        repositories.length > 20 ||
        repositories.some((r: any) => !r || typeof r.full_name !== 'string' || !r.full_name.trim() || r.full_name.length > 200))
    ) {
      return res.status(400).json({ error: 'repositories must be a list of up to 20 items, each with a full_name.' });
    }

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await enforceQuota(client, creatorId, 'projects');
      if (Array.isArray(repositories) && repositories.length) await enforceQuota(client, creatorId, 'repositories', repositories.length);

      // Insert Project
      const projRes = await client.query(
        `INSERT INTO project (creator_id, name, purpose, status)
         VALUES ($1, $2, $3, 'active')
         RETURNING *`,
        [creatorId, name, purpose]
      );
      const project = projRes.rows[0];

      // Insert Repositories
      const createdRepos = [];
      if (Array.isArray(repositories)) {
        for (const repo of repositories) {
          const repoRes = await client.query(
            // locked_at stays empty: nothing is locked until the GitHub integration reads the lock back.
            `INSERT INTO repository (project_id, full_name, default_branch, is_core)
             VALUES ($1, $2, $3, $4)
             RETURNING *`,
            [project.id, repo.full_name, repo.default_branch || 'main', repo.is_core || false]
          );
          createdRepos.push(repoRes.rows[0]);
        }
      }

      // Record the first event in the same transaction, so a project never exists without its claim event.
      const event = await insertEvent({
        project_id: project.id,
        actor_type: 'creator',
        actor_id: creatorId,
        action: 'project.claimed',
        subject_type: 'project',
        subject_id: project.id,
        payload: {
          name: project.name,
          purpose: project.purpose,
          split_core: !!split_core,
          repositories: createdRepos.map(r => r.full_name)
        }
      }, client);

      await client.query('COMMIT');

      res.status(201).json({
        project: {
          ...project,
          repositories: createdRepos
        },
        event
      });
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (quotaResponse(res, err)) return;
      serverError(res, err, 'recording a project');
    } finally {
      client.release();
    }
  });

  // A project id that is not a UUID cannot name a project, so say "not found" instead of letting the
  // database reject it with a 500.
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  apiRouter.param('id', (req, res, next, id) => {
    if (!UUID.test(id)) {
      return res.status(404).json({ error: 'Project not found.' });
    }
    next();
  });

  // A project that does not exist and a project that belongs to someone else get the same answer,
  // so the response cannot be used to find out whether a project exists.
  async function ownsProject(projectId: string, creatorId: string): Promise<boolean> {
    const db = getDbPool();
    if (!db) return false;
    const r = await db.query('SELECT 1 FROM project WHERE id = $1 AND creator_id = $2', [projectId, creatorId]);
    return r.rowCount === 1;
  }

  apiRouter.get('/projects/:id/events', async (req, res) => {
    const db = getDbPool();
    if (!db) {
      return res.status(503).json({
        events: [],
        connected: false,
        error: 'Database not connected. Configure DATABASE_URL in environment secrets.'
      });
    }

    try {
      if (!(await ownsProject(req.params.id, creatorOf(res).id))) {
        return res.status(404).json({ error: 'Project not found.' });
      }
      const events = await getProjectEvents(req.params.id);
      res.json({
        project_id: req.params.id,
        events,
        count: events.length,
        connected: true
      });
    } catch (err: any) {
      serverError(res, err, 'reading events');
    }
  });

  apiRouter.get('/projects/:id/events/stream', async (req, res) => {
    const db = getDbPool();
    if (!db) return res.status(503).json({ error: 'Database not connected.' });
    try {
      if (!(await ownsProject(req.params.id, creatorOf(res).id))) {
        return res.status(404).json({ error: 'Project not found.' });
      }
      if (!res.destroyed) streamProjectUpdates(db, req.params.id, res);
    } catch (err) {
      serverError(res, err, 'watching project events');
    }
  });

  apiRouter.get('/projects/:id/events/verify', async (req, res) => {
    const db = getDbPool();
    if (!db) {
      return res.status(503).json({
        valid: false,
        broken_at_seq: null,
        count: 0,
        error: 'Database not connected. Configure DATABASE_URL in environment secrets.'
      });
    }

    try {
      if (!(await ownsProject(req.params.id, creatorOf(res).id))) {
        return res.status(404).json({ error: 'Project not found.' });
      }
      const result = await verifyServerProjectEvents(req.params.id);
      res.json({
        valid: result.isValid,
        broken_at_seq: result.brokenAtSeq ?? null,
        count: result.totalEvents
      });
    } catch (err: any) {
      serverError(res, err, 'verifying events');
    }
  });

app.use('/api/v1', apiRouter);
// Machine callers (service principals) log in with a signed client assertion, not a person's login.
v2Router.use('/work-sessions', workSessionsV2Router);
v2Router.use('/work-sessions', sessionProvisioningRouter);
v2Router.use('/work-sessions', observationSourceRouter);
v2Router.use('/work-sessions', evidenceV2Router);
v2Router.use('/work-sessions', holdsV2Router);
v2Router.use('/work-sessions', attributionV2Router);
v2Router.use('/work-sessions', attestationV2Router);
v2Router.use('/work-sessions', promotionV2Router);
// The description of this API needs no credentials (it contains no secrets): it is how an integrator learns how to sign in.
app.get('/api/v2/openapi.json', (_req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json(openApiDocument);
});
app.use('/api/v2', machineSignInFailures, v2Router);

// Bad requests get a short JSON answer; nothing internal (stack traces, database messages) is sent back.
app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request body is not valid JSON.' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'The request body is too large.' });
  return serverError(res, err, 'unhandled error');
});

export async function startServer() {
  // A database is configured but the app has no password for its own account: refuse to start, rather than
  // quietly run as "not connected".
  const configProblem = appDatabaseConfigProblem();
  if (configProblem) throw new Error(configProblem);
  // A limit that cannot be read is a limit that is not there: refuse to start, instead of quietly running without it.
  const rateProblems = rateConfigProblems();
  if (rateProblems.length) throw new Error(`Rate limit settings are not valid: ${rateProblems.join('; ')}.`);
  const quotaProblems = quotaConfigProblems();
  if (quotaProblems.length) throw new Error(`Quota settings are not valid: ${quotaProblems.join('; ')}.`);

  // Try auto-running migrations if DATABASE_URL is provided
  const db = getDbPool();
  if (db) {
    try {
      const migrationRes = await runMigrations();
      console.log('[DB]', migrationRes.message);
      // Doors that passed their end date while the server was down are closed now, before anything else is served.
      if (migrationRes.success) await startScheduler().firstRun;
    } catch (err: any) {
      console.warn('[DB Migration Warning]', err.message);
    }
  } else {
    console.log('[DB] No valid DATABASE_URL provided. Operating in honest "Not connected yet" state.');
  }

  // The public front door (landing page, robots.txt, sitemap.xml, llms.txt) is served at the main address; the signed-in app lives under /app/.
  app.use(frontDoor());
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use('/app', express.static(path.resolve(__dirname, 'dist')));
    app.get('/app/*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
    // Anything else that reached here is not a page.
    app.use((req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
      res.status(404).type('text/html').send('<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Not found</title><p>That page does not exist. <a href="/">Go to the home page</a>.</p>');
    });
  }

  // Development serves the whole source tree through Vite, so it listens on this machine only.
  // A production deployment listens on every interface (set HOST to change either).
  const HOST = process.env.HOST || (isProduction ? '0.0.0.0' : '127.0.0.1');
  return app.listen(PORT, HOST, () => {
    console.log(`Custody Core server running on http://${HOST}:${PORT}`);
  });
}

// Auto-start server when not running in test mode
if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  startServer().catch(err => {
    console.error('Fatal server startup failure:', err);
    process.exit(1);
  });
}
