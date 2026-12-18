import crypto from 'node:crypto';
import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import { PrincipalError, addPrincipalKey, registerPrincipal, setPrincipalStatus } from './servicePrincipals';
import type { EvidenceRequirementInput } from './evidence';

/**
 * Strict protocol, step 2 (docs/STRICT_PROTOCOL.md): the gate is run in the owner's own CI, which reports SIGNED evidence.
 *
 * The owner registers one CI principal for the project (the key is made in the browser, only the public half is sent). It can do one thing:
 * submit evidence, for this project. While the strict protocol is on, every new automated session of the project is asked for "forge.gate"
 * evidence from that principal, for the exact commit, no older than a day, and the evidence machinery that already exists keeps promotion blocked until
 * it is there. A session cannot ask for something else instead: a request that names "forge.gate" itself is refused.
 *
 * What "done" means here is fixed in this step: the repository's own Forge gate passes, run from the base branch's copy of the rules.
 * (Letting the owner approve a specification of their own is a later step.)
 */

export const GATE_EVIDENCE_TYPE = 'forge.gate';
/** The specification every gate evidence carries and every requirement pins. A constant, so the workflow file and the server cannot drift apart. */
export const GATE_SPEC_HASH = crypto.createHash('sha256').update('custody-core.forge-gate.v1', 'utf8').digest('hex');
export const GATE_MAX_AGE_SECONDS = 24 * 3600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class GateError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string
  ) {
    super(message);
  }
}

/** The requirement a new session of this project gets automatically: null unless the strict protocol is on and a CI principal is registered. */
export async function gateRequirement(c: pg.Pool | pg.PoolClient, projectId: string): Promise<EvidenceRequirementInput | null> {
  const row = (await c.query('SELECT strict_protocol, gate_principal_id FROM project WHERE id = $1', [projectId])).rows[0];
  if (!row || row.strict_protocol !== true || !row.gate_principal_id) return null;
  return {
    evidence_type: GATE_EVIDENCE_TYPE,
    issuer_principal_id: row.gate_principal_id,
    is_required: true,
    tied_to_commit: true,
    specification_hash: GATE_SPEC_HASH,
    max_age_seconds: GATE_MAX_AGE_SECONDS
  };
}

/** The workflow file the owner adds to their own repository. Custody Core's GitHub App is never given permission to write workflows. */
export function gateWorkflow(): string {
  return `name: custody-gate
# Runs the Forge gate on the work an automated Custody Core session pushes, and reports the result to Custody Core, signed.
# One thing to set up: a repository secret named CUSTODY_CI_KEY holding the key file Custody Core gave you.
# Also make this workflow's file and .forge/ protected: Custody Core refuses sessions and outside developers that touch .github/workflows/**.
on:
  push:
    branches: ['session/**']
permissions:
  contents: read
jobs:
  gate:
    runs-on: ubuntu-latest
    outputs:
      result: \${{ steps.run.outputs.result }}
      report_sha256: \${{ steps.run.outputs.report_sha256 }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - name: Run the base branch's gate on this commit (holds no keys)
        id: run
        run: |
          set +e
          git worktree add ../base "origin/\${{ github.event.repository.default_branch }}"
          if [ ! -f ../base/.forge/forge.py ]; then
            echo "Forge is not on the default branch, so there is nothing to run." > gate.log
            result=inconclusive
          else
            python3 ../base/.forge/forge.py gate -p . --baseline ../base > gate.log 2>&1
            code=$?
            if [ "$code" = 0 ]; then result=pass; elif [ "$code" = 2 ]; then result=fail; else result=inconclusive; fi
          fi
          cat gate.log
          echo "result=$result" >> "$GITHUB_OUTPUT"
          echo "report_sha256=$(sha256sum gate.log | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
  report:
    needs: gate
    runs-on: ubuntu-latest
    steps:
      - name: Sign the result and send it to Custody Core (holds the key, runs no project code)
        env:
          CUSTODY_CI_KEY: \${{ secrets.CUSTODY_CI_KEY }}
          RESULT: \${{ needs.gate.outputs.result }}
          REPORT_SHA256: \${{ needs.gate.outputs.report_sha256 }}
          COMMIT: \${{ github.sha }}
          REF: \${{ github.ref_name }}
          RUN_URL: \${{ github.server_url }}/\${{ github.repository }}/actions/runs/\${{ github.run_id }}
        run: |
          node - <<'JS'
          const crypto = require('crypto');
          const key = JSON.parse(process.env.CUSTODY_CI_KEY);
          const m = /^session\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\/work$/.exec(process.env.REF);
          if (!m) { console.log('Not a Custody Core session branch; nothing to report.'); process.exit(0); }
          const canon = (v) => (v === null || typeof v !== 'object') ? JSON.stringify(v) : Array.isArray(v) ? '[' + v.map(canon).join(',') + ']'
            : '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
          const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
          const priv = crypto.createPrivateKey({ key: key.private_key_jwk, format: 'jwk' });
          const sign = (s) => crypto.sign('sha256', Buffer.from(s, 'utf8'), { key: priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
          const payload = { report_sha256: process.env.REPORT_SHA256, run_url: process.env.RUN_URL, runner: 'github-actions' };
          const issued = new Date().toISOString().replace(/\\.\\d{3}Z$/, 'Z');
          const stmt = { work_session_id: m[1], evidence_type: 'forge.gate', subject_commit: process.env.COMMIT, status: process.env.RESULT,
            specification_hash: '${GATE_SPEC_HASH}', evidence_hash: sha(canon({ commit: process.env.COMMIT, report_sha256: process.env.REPORT_SHA256, result: process.env.RESULT })),
            payload_sha256: sha(canon(payload)), issued_at: issued };
          const body = { evidence_type: stmt.evidence_type, subject_commit: stmt.subject_commit, status: stmt.status, specification_hash: stmt.specification_hash,
            evidence_hash: stmt.evidence_hash, issued_at: issued, payload, signature: { key_id: key.key_id, algorithm: 'ES256', value: sign(canon({ format: 'custody-core.evidence.v1', ...stmt })) } };
          const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
          (async () => {
            for (let attempt = 1; attempt <= 8; attempt++) {
              const now = Math.floor(Date.now() / 1000);
              const head = b64u({ alg: 'ES256', typ: 'JWT', kid: key.key_id });
              const claims = b64u({ iss: key.principal_id, sub: key.principal_id, aud: 'custody-core', iat: now, exp: now + 120, jti: crypto.randomUUID() });
              const res = await fetch(key.custody_core_url + '/api/v2/work-sessions/' + m[1] + '/evidence', {
                method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + head + '.' + claims + '.' + sign(head + '.' + claims) }, body: JSON.stringify(body) });
              const text = await res.text();
              console.log('Custody Core answered ' + res.status + ': ' + text.slice(0, 300));
              if (res.ok) return;
              // The pushed commit may not be recorded yet (it is recorded as the push completes): wait and try again.
              if (![404, 422, 429, 502, 503].includes(res.status) || attempt === 8) process.exit(1);
              await new Promise((r) => setTimeout(r, 1000 * Number(process.env.RETRY_WAIT_SECONDS || 15)));
            }
          })();
          JS
`;
}

// --- reading and changing ------------------------------------------------------------------------------------------------

async function projectRow(pool: pg.Pool, creatorId: string, projectId: string) {
  if (!UUID.test(projectId)) throw new GateError(404, 'No such project.', 'not_found');
  const row = (await pool.query('SELECT id, name, strict_protocol, gate_principal_id FROM project WHERE id = $1 AND creator_id = $2', [projectId.toLowerCase(), creatorId])).rows[0];
  if (!row) throw new GateError(404, 'No such project.', 'not_found');
  return row;
}

export async function readGate(pool: pg.Pool, creatorId: string, projectId: string) {
  const p = await projectRow(pool, creatorId, projectId);
  let ci: { principal_id: string; status: string; key_fingerprint: string | null } | null = null;
  if (p.gate_principal_id) {
    const r = (
      await pool.query(
        `SELECT sp.id, sp.status, (SELECT k.fingerprint FROM service_principal_key k WHERE k.principal_id = sp.id AND k.revoked_at IS NULL ORDER BY k.created_at DESC LIMIT 1) AS fingerprint
           FROM service_principal sp WHERE sp.id = $1`,
        [p.gate_principal_id]
      )
    ).rows[0];
    if (r) ci = { principal_id: r.id, status: r.status, key_fingerprint: r.fingerprint ?? null };
  }
  const connected = !!ci && ci.status === 'active';
  return {
    connected,
    ci,
    // "Provable": the protocol is on AND a CI can vouch. Without the second part the protocol still fences paths, but nothing independent checks the work.
    provable: p.strict_protocol === true && connected,
    evidence_type: GATE_EVIDENCE_TYPE,
    max_age_seconds: GATE_MAX_AGE_SECONDS,
    workflow: gateWorkflow()
  };
}

export async function connectGate(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string, body: unknown) {
  if (actor.role !== 'owner' && actor.role !== 'admin') throw new GateError(403, 'Only the owner or an admin of the workspace can set up the gate.', 'forbidden');
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => k !== 'public_key')) throw new GateError(400, 'Send { "public_key": <JWK> }.', 'invalid');
  const p = await projectRow(pool, actor.creatorId, projectId);
  const by = `creator:${actor.creatorId}`;
  let principal;
  try {
    principal = await registerPrincipal(
      pool,
      actor.creatorId,
      { name: `Gate CI for ${String(p.name).slice(0, 60)} (${crypto.randomBytes(3).toString('hex')})`, platform_type: 'ci', environment: 'production', allowed_scopes: ['evidence:submit'], allowed_project_ids: [p.id] },
      by
    );
  } catch (err) {
    if (err instanceof PrincipalError) throw new GateError(err.code === 'conflict' ? 409 : 400, err.message, err.code);
    throw err;
  }
  let key;
  try {
    key = await addPrincipalKey(pool, principal.id, b.public_key, by);
  } catch (err) {
    await setPrincipalStatus(pool, principal.id, 'revoked', by).catch(() => undefined);
    if (err instanceof PrincipalError) throw new GateError(err.code === 'conflict' ? 409 : 400, err.message, err.code);
    throw err;
  }
  const previous = p.gate_principal_id as string | null;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE project SET gate_principal_id = $2 WHERE id = $1', [p.id, principal.id]);
    await insertEvent(
      { project_id: p.id, actor_type: 'creator', actor_id: actor.creatorId, action: 'project.gate_connected', subject_type: 'project', subject_id: p.id, payload: { principal_id: principal.id, key_fingerprint: key.fingerprint, replaced_principal_id: previous } },
      c
    );
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    await setPrincipalStatus(pool, principal.id, 'revoked', by).catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  // A replaced CI principal stops working at once (its key is the old one).
  if (previous) await setPrincipalStatus(pool, previous, 'revoked', by).catch(() => undefined);
  return { principal_id: principal.id, key_id: key.key_id, algorithm: key.algorithm, key_fingerprint: key.fingerprint };
}

export async function disconnectGate(pool: pg.Pool, actor: { creatorId: string; role?: string }, projectId: string) {
  if (actor.role !== 'owner' && actor.role !== 'admin') throw new GateError(403, 'Only the owner or an admin of the workspace can change the gate.', 'forbidden');
  const p = await projectRow(pool, actor.creatorId, projectId);
  if (p.gate_principal_id) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE project SET gate_principal_id = NULL WHERE id = $1', [p.id]);
      await insertEvent(
        { project_id: p.id, actor_type: 'creator', actor_id: actor.creatorId, action: 'project.gate_disconnected', subject_type: 'project', subject_id: p.id, payload: { principal_id: p.gate_principal_id } },
        c
      );
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
    await setPrincipalStatus(pool, p.gate_principal_id, 'revoked', `creator:${actor.creatorId}`).catch(() => undefined);
  }
  return readGate(pool, actor.creatorId, projectId);
}

function fail(res: express.Response, err: any, what: string) {
  if (err instanceof GateError) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`[gate] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}

/** The owner, behind the full login. Mounted at /api/v1/projects/:id/gate. */
export const gateRouter = express.Router({ mergeParams: true });
const pid = (req: express.Request) => String((req.params as any).id);
const actorOf = (res: express.Response) => {
  const c = creatorOf(res);
  return { creatorId: c.id, role: c.role };
};

gateRouter.get('/', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json(await readGate(pool, creatorOf(res).id, pid(req)));
  } catch (err) {
    fail(res, err, 'reading');
  }
});
gateRouter.post('/', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.status(201).json(await connectGate(pool, actorOf(res), pid(req), req.body));
  } catch (err) {
    fail(res, err, 'connecting');
  }
});
gateRouter.post('/disconnect', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json(await disconnectGate(pool, actorOf(res), pid(req)));
  } catch (err) {
    fail(res, err, 'disconnecting');
  }
});
