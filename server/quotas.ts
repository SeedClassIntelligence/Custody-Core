import express from 'express';
import type pg from 'pg';
import { getDbPool } from './db';
import { creatorOf } from './auth';

/**
 * Quotas (docs/QUOTAS.md): how much one workspace may hold. They exist so that opening sign-up to more people cannot let one account fill the database
 * or the gateway's disk. A refused request gets 429 with { code: "quota_exceeded", quota, limit } and a plain sentence.
 *
 * Counted per workspace owner (members act as the workspace, so everything counts against the owner). Every number has an environment variable;
 * one that is not a positive whole number stops the server from starting, like the rate limits. Deleting nothing is ever required: a quota only stops new things.
 */

export const QUOTAS = {
  projects: { env: 'QUOTA_PROJECTS', default: 50, noun: 'projects' },
  repositories: { env: 'QUOTA_REPOSITORIES', default: 300, noun: 'repositories' },
  doors: { env: 'QUOTA_DOORS', default: 200, noun: 'doors that are not yet closed' }
} as const;
export type QuotaKind = keyof typeof QUOTAS;

export class QuotaError extends Error {
  status = 429;
  code = 'quota_exceeded';
  constructor(
    message: string,
    public quota: QuotaKind,
    public limit: number
  ) {
    super(message);
  }
}

export function quotaConfigProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const q of Object.values(QUOTAS)) {
    const raw = env[q.env];
    if (raw === undefined || raw === '') continue;
    if (!/^[0-9]+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) out.push(`${q.env} must be a positive whole number (got "${raw.slice(0, 20)}")`);
  }
  return out;
}

export function quotaLimit(kind: QuotaKind, env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[QUOTAS[kind].env];
  return raw && /^[0-9]+$/.test(raw.trim()) && Number(raw) >= 1 ? Number(raw) : QUOTAS[kind].default;
}

const COUNT: Record<QuotaKind, string> = {
  projects: `SELECT count(*)::int AS n FROM project WHERE creator_id = $1`,
  repositories: `SELECT count(*)::int AS n FROM repository r JOIN project p ON p.id = r.project_id WHERE p.creator_id = $1`,
  doors: `SELECT count(*)::int AS n FROM door d JOIN project p ON p.id = d.project_id WHERE p.creator_id = $1 AND d.status NOT IN ('closed', 'failed')`
};

export async function usageOf(c: pg.Pool | pg.PoolClient, creatorId: string) {
  const out = {} as Record<QuotaKind, { used: number; limit: number }>;
  for (const kind of Object.keys(QUOTAS) as QuotaKind[]) out[kind] = { used: (await c.query(COUNT[kind], [creatorId])).rows[0].n as number, limit: quotaLimit(kind) };
  return out;
}

/** Throws QuotaError if adding `adding` more of this kind would go over the limit. Pass the transaction's client to count inside it. */
export async function enforceQuota(c: pg.Pool | pg.PoolClient, creatorId: string, kind: QuotaKind, adding = 1): Promise<void> {
  const limit = quotaLimit(kind);
  const used = (await c.query(COUNT[kind], [creatorId])).rows[0].n as number;
  if (used + adding > limit) {
    throw new QuotaError(`This workspace has reached its limit of ${limit} ${QUOTAS[kind].noun}. Nothing was added. Ask the operator to raise it, or remove some you no longer use.`, kind, limit);
  }
}

export const usageRouter = express.Router();
usageRouter.get('/', async (_req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json({ usage: await usageOf(pool, creatorOf(res).id) });
  } catch (err: any) {
    console.error('[quotas] usage:', err?.message ?? err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  }
});

/** Express error-safe wrapper for routes that call enforceQuota. */
export function quotaResponse(res: express.Response, err: unknown): boolean {
  if (err instanceof QuotaError) {
    res.status(429).json({ error: err.message, code: err.code, quota: err.quota, limit: err.limit });
    return true;
  }
  return false;
}
