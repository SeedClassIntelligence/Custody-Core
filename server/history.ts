import { CodeHome, homeError } from './codeHome';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type pg from 'pg';
import { getDbPool, insertEvent } from './db';
import { creatorOf } from './auth';
import { githubRef, providerFor, ProviderError, ProviderNotConfigured } from './repositoryProvider';
import { refreshRealMirror } from './gateway/realMirror';
import { gitEnv, git, withMirrorLock } from './gateway/mirror';

/**
 * Versions of a repository, for the people who own it (docs/OWNER_HISTORY.md).
 *
 * Reading: the default branch's history from the gateway's mirror, in plain words, newest first.
 * Restoring: a NEW commit on top of the default branch whose files are exactly those of an earlier version, pushed as an ordinary fast-forward.
 * Nothing is rewritten or deleted, so every version, including the mistaken one, stays in the history and the restore itself can be undone the same way.
 * Only the repository's owner can do it, and the page must have seen the branch as it is now (`expected_head`).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX40 = /^[0-9a-f]{40}$/;
const PAGE_MAX = 100;
const FILES_MAX = 200;
export const RESTORED_FROM_TRAILER = 'Custody-Restored-From';

export class HistoryError extends Error {
  constructor(
    public status: number,
    message: string,
    public code: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

interface Target {
  id: string;
  full_name: string;
  provider: 'github';
  installation_id: number | null;
}

async function ownRepository(pool: pg.Pool, creatorId: string, projectId: string, repositoryId: string): Promise<Target> {
  if (!UUID.test(projectId) || !UUID.test(repositoryId)) throw new HistoryError(404, 'No such repository.', 'not_found');
  const row = (
    await pool.query(
      `SELECT r.id, r.full_name, r.provider, gi.installation_id
         FROM repository r JOIN project p ON p.id = r.project_id LEFT JOIN github_installation gi ON gi.creator_id = p.creator_id
        WHERE r.id = $1 AND r.project_id = $2 AND p.creator_id = $3`,
      [repositoryId, projectId, creatorId]
    )
  ).rows[0];
  if (!row) throw new HistoryError(404, 'No such repository.', 'not_found');
  return row;
}

/** Brings the gateway's copy up to date with the host and says where the default branch is. */
async function currentMirror(t: Target) {
  if (t.installation_id === null) throw new HistoryError(409, "This project's GitHub connection is missing. Connect GitHub first.", 'not_connected');
  let remote;
  try {
    remote = await providerFor(t.provider).remote(githubRef({ id: t.id, full_name: t.full_name, installation_id: t.installation_id }));
  } catch (err) {
    if (err instanceof ProviderNotConfigured) throw new HistoryError(503, err.publicMessage, 'provider_unavailable');
    if (err instanceof ProviderError) throw new HistoryError(502, 'The repository host refused access.', 'provider_unavailable');
    throw err;
  }
  try {
    return { remote, mirror: await refreshRealMirror(t.id, remote.url, remote.authHeader) };
  } catch (err: any) {
    throw new HistoryError(502, String(err?.message ?? 'The repository could not be read.').slice(0, 200), 'provider_unavailable');
  }
}

const gitIn = (dir: string, args: string[], env?: Record<string, string>) => git(['--git-dir', dir, ...args], { env: gitEnv(env) });

export interface Version {
  commit: string;
  short: string;
  summary: string;
  author: string;
  at: string;
  is_current: boolean;
  /** Set when this version is itself a restore: the version whose files it brought back. */
  restored_from: string | null;
  /** Set when an automated work session made it. */
  session_id: string | null;
}

export async function listVersions(pool: pg.Pool, creatorId: string, projectId: string, repositoryId: string, opts: { limit: number; skip: number }) {
  const t = await ownRepository(pool, creatorId, projectId, repositoryId);
  const { mirror } = await currentMirror(t);
  const SEP = '\x1f';
  const REC = '\x1e';
  const log = await gitIn(mirror.dir, [
    'log', '--first-parent', `--max-count=${opts.limit + 1}`, `--skip=${opts.skip}`,
    `--format=%H${SEP}%an${SEP}%aI${SEP}%s${SEP}%(trailers:key=${RESTORED_FROM_TRAILER},valueonly,separator=%x2C)${REC}`,
    mirror.defaultRef, '--'
  ]);
  if (log.code !== 0) throw new HistoryError(502, 'The history could not be read.', 'provider_unavailable');
  const rows = log.stdout.split(REC).map((r) => r.replace(/^\n/, '')).filter(Boolean).map((r) => r.split(SEP));
  const page = rows.slice(0, opts.limit);
  const made = new Map<string, string>(
    (await pool.query(`SELECT real_sha, work_session_id FROM session_commit WHERE real_sha = ANY($1::text[])`, [page.map((r) => r[0])])).rows.map((r) => [r.real_sha, r.work_session_id])
  );
  const versions: Version[] = page.map(([commit, author, at, summary, restored]) => ({
    commit, short: commit.slice(0, 7), summary, author, at,
    is_current: commit === mirror.defaultTip,
    restored_from: HEX40.test((restored ?? '').trim()) ? restored.trim() : null,
    session_id: made.get(commit) ?? null
  }));
  const inFlight = (
    await pool.query(
      `SELECT (SELECT count(*)::int FROM work_session WHERE repository_id = $1 AND status IN ('requested','approved','provisioning','active','awaiting_evidence')) AS sessions,
              (SELECT count(*)::int FROM door d JOIN door_repository dr ON dr.door_id = d.id WHERE dr.repository_id = $1 AND d.status IN ('awaiting_signature','open')) AS doors`,
      [t.id]
    )
  ).rows[0];
  return {
    repository: { id: t.id, full_name: t.full_name },
    branch: mirror.defaultRef.replace(/^refs\/heads\//, ''),
    head: mirror.defaultTip,
    versions,
    has_more: rows.length > opts.limit,
    in_flight: { sessions: inFlight.sessions, doors: inFlight.doors }
  };
}

export async function versionDetail(pool: pg.Pool, creatorId: string, projectId: string, repositoryId: string, commit: string) {
  if (!HEX40.test(commit)) throw new HistoryError(400, 'commit must be a full 40-character commit id.', 'invalid');
  const t = await ownRepository(pool, creatorId, projectId, repositoryId);
  const { mirror } = await currentMirror(t);
  await mustBeOnBranch(mirror.dir, commit, mirror.defaultTip);
  const diff = await gitIn(mirror.dir, ['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', '--root', commit]);
  if (diff.code !== 0) throw new HistoryError(502, 'The version could not be read.', 'provider_unavailable');
  const words: Record<string, string> = { A: 'added', M: 'changed', D: 'removed', R: 'renamed', C: 'copied', T: 'changed' };
  const all = diff.stdout.split('\n').filter(Boolean).map((l) => {
    const [s, ...paths] = l.split('\t');
    return { change: words[s[0]] ?? 'changed', path: paths[paths.length - 1], ...(paths.length > 1 ? { from: paths[0] } : {}) };
  });
  const msg = await gitIn(mirror.dir, ['log', '-1', '--format=%B', commit]);
  return { commit, message: msg.stdout.trim(), files: all.slice(0, FILES_MAX), total_files: all.length };
}

async function mustBeOnBranch(dir: string, commit: string, head: string) {
  if ((await gitIn(dir, ['cat-file', '-e', `${commit}^{commit}`])).code !== 0 || (await gitIn(dir, ['merge-base', '--is-ancestor', commit, head])).code !== 0) {
    throw new HistoryError(422, 'That is not a version of this project\'s main line.', 'not_a_version');
  }
}

// Build the new tree in an isolated index. Reject file/directory collisions and
// any implicit edits, including removals of neighboring files.
async function oneFileTree(dir:string, source:string, head:string, name:string) {
  const entry=await gitIn(dir,['--literal-pathspecs','ls-tree','-z',source,'--',name]);
  const match=/^(100644|100755) blob ([0-9a-f]{40})\t([^\0]+)\0$/.exec(entry.stdout);
  if(entry.code || !match || match[3]!==name) throw new HistoryError(422,'Choose a regular file that exists in the selected version.','not_a_file');
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'custody-index-'));
  try {
    const env={GIT_INDEX_FILE:path.join(tmp,'index')};
    const run=async(args:string[])=>{
      const result=await gitIn(dir,args,env);
      if(result.code) throw new HistoryError(409,'This file could not be restored by itself. Check for a conflicting folder.','file_conflict');
      return result.stdout;
    };
    await run(['read-tree',head]);
    await run(['update-index','--add','--cacheinfo',match[1],match[2],name]);
    const tree=(await run(['write-tree'])).trim();
    const changes=await run(['diff-tree','--no-commit-id','--name-only','--no-renames','-r','-z',head,tree]);
    if(changes && changes!==name+'\0') throw new HistoryError(409,'Other files would also change. Restore cancelled.','file_conflict');
    return tree;
  } finally { await fs.rm(tmp,{recursive:true,force:true}); }
}

export async function restoreVersion(pool: pg.Pool, creatorId: string, projectId: string, repositoryId: string, body: unknown) {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).some((k) => !['commit', 'expected_head', 'path'].includes(k)) || typeof b.commit !== 'string' || !HEX40.test(b.commit) || typeof b.expected_head !== 'string' || !HEX40.test(b.expected_head)) {
    throw new HistoryError(400, 'Send { "commit": <the version to bring back>, "expected_head": <the current version you were shown> }, both full 40-character ids.', 'invalid');
  }
  const file=b.path;
  if(file!==undefined && (typeof file!=='string' || !file.trim() || file.length>4096 || /[\\\x00-\x1f\x7f]/.test(file) ||
    file.split('/').some(part=>!part || part==='.' || part==='..' || part.toLowerCase()==='.git'))) {
    throw new HistoryError(400,'Choose one file using its path inside the project.','invalid_path');
  }
  const { commit, expected_head } = b as { commit: string; expected_head: string };
  const t = await ownRepository(pool, creatorId, projectId, repositoryId);
  const displayName = ((await pool.query('SELECT display_name FROM creator WHERE id = $1', [creatorId])).rows[0]?.display_name as string | null) ?? '';
  const { remote, mirror } = await currentMirror(t);
  const dir = mirror.dir;
  const branchRef = mirror.defaultRef;
  const head = mirror.defaultTip;
  if (head !== expected_head) throw new HistoryError(409, 'The project has changed since you opened this page. Reload to see the latest versions, then choose again.', 'head_moved', { head });

  const result = await withMirrorLock(dir, async () => {
    await mustBeOnBranch(dir, commit, head);
    const [oldTree, headTree] = await Promise.all([gitIn(dir, ['rev-parse', `${commit}^{tree}`]), gitIn(dir, ['rev-parse', `${head}^{tree}`])]);
    if (oldTree.code !== 0 || headTree.code !== 0) throw new HistoryError(502, 'The version could not be read.', 'provider_unavailable');
    const tree=typeof file==='string' ? await oneFileTree(dir,commit,head,file) : oldTree.stdout.trim();
    if (tree === headTree.stdout.trim()) throw new HistoryError(409, 'The project already has exactly these files, so there is nothing to restore.', 'already_this_version');
    const summary = (await gitIn(dir, ['log', '-1', '--format=%s', commit])).stdout.trim().slice(0, 200);
    const who = displayName.replace(/[\r\n<>]/g, ' ').trim().slice(0, 100) || 'The owner';
    const message = file ? `Restore file from ${commit.slice(0,7)}\n\n${file}\n\nCustody-File-Restored-From: ${commit}\n` :
      `Restore version ${commit.slice(0, 7)}\n\nBrought back the files exactly as they were in "${summary}" (${commit}). Requested by ${who} through Custody Core. Nothing was deleted: the versions in between are still in the history.\n\n${RESTORED_FROM_TRAILER}: ${commit}\n`;
    const ident = { GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: 'noreply@custody-core.invalid', GIT_COMMITTER_NAME: 'Custody Core', GIT_COMMITTER_EMAIL: 'noreply@custody-core.invalid' };
    const made = await gitIn(dir, ['commit-tree', tree, '-p', head, '-m', message], ident);
    if (made.code !== 0 || !HEX40.test(made.stdout.trim())) throw new HistoryError(500, 'The restore commit could not be made.', 'internal');
    const created = made.stdout.trim();
    try {
      const home = await CodeHome.open(pool,creatorId,projectId,repositoryId);
      const review = await home.stage({dir,...remote,branch:branchRef.slice(11),base:head,head:created,restore:commit,restorePath:typeof file==='string'?file:undefined});
      if (review) return { review, created, summary };
    } catch(err) {
      const problem=homeError(err);
      throw new HistoryError(problem.status,problem.message,problem.code);
    }
    // An ordinary fast-forward; the lease makes it fail, not overwrite, if anyone moved the branch since we looked.
    const push = await git(
      ['--git-dir', dir, '-c', `http.extraHeader=${remote.authHeader}`, '-c', 'credential.helper=', 'push', '--porcelain', '--atomic', '--no-verify', `--force-with-lease=${branchRef}:${head}`, remote.url, `${created}:${branchRef}`],
      { env: gitEnv() }
    );
    if (push.code !== 0) {
      throw new HistoryError(409, `The repository host did not accept the restore: ${push.stderr.split('\n').filter((l) => l.trim() && !/authorization/i.test(l)).slice(-2).join(' ').slice(0, 200)}`, 'push_refused');
    }
    return { created, summary };
  });

  if (result.review) return { review:result.review, previous_head:head, head, restored:null };
  await insertEvent({
    project_id: projectId,
    actor_type: 'creator',
    actor_id: creatorId,
    action: 'repository.restored',
    subject_type: 'repository',
    subject_id: repositoryId,
    payload: { repository: t.full_name, branch: branchRef.replace(/^refs\/heads\//, ''), restored_commit: commit, path:file, previous_head: head, new_head: result.created }
  });
  return { restored: { commit, path:file, summary: result.summary }, previous_head: head, head: result.created };
}

// --- routes ---------------------------------------------------------------------------------------------------------------

function fail(res: express.Response, err: any, what: string) {
  if (err instanceof HistoryError) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
  console.error(`[history] ${what}:`, err?.message ?? err);
  return res.status(500).json({ error: 'Something went wrong on the server.' });
}
const int = (v: unknown, def: number, max: number) => {
  const n = v === undefined ? def : Number(v);
  return Number.isInteger(n) && n >= 0 ? Math.min(n, max) : def;
};

/** The owner, behind the full login. Mounted at /api/v1/projects/:id/repositories. */
export const historyRouter = express.Router({ mergeParams: true });

historyRouter.get('/:rid/history', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    const limit = Math.max(1, int(req.query.limit, 30, PAGE_MAX));
    res.json(await listVersions(pool, creatorOf(res).id, String((req.params as any).id), req.params.rid, { limit, skip: int(req.query.skip, 0, 100000) }));
  } catch (err) {
    fail(res, err, 'listing versions');
  }
});

historyRouter.get('/:rid/history/:commit', async (req, res) => {
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json(await versionDetail(pool, creatorOf(res).id, String((req.params as any).id), req.params.rid, req.params.commit.toLowerCase()));
  } catch (err) {
    fail(res, err, 'reading a version');
  }
});

historyRouter.post('/:rid/restore', async (req, res) => {
  if (creatorOf(res).role !== 'owner') return res.status(403).json({error:'Only the owner can restore a version.'});
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database not connected.' });
  try {
    res.json(await restoreVersion(pool, creatorOf(res).id, String((req.params as any).id), req.params.rid, req.body));
  } catch (err) {
    fail(res, err, 'restoring a version');
  }
});
