import type pg from 'pg';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { gitEnv } from './gateway/mirror';
import { sessionViewPath } from './gateway/realMirror';
import { PathRules, isRegularFileMode, repoPathProblem } from './pathRules';
import { withProtocolPaths } from './protocolPaths';

const run = promisify(execFile);
const MAX_BYTES = 256 * 1024;

export function canShareFile(s: any, name: string) {
  if (repoPathProblem(name) || /[*?\[\]:]/.test(name)) return false;
  return new PathRules({
    allowedRead: s.allowed_read_paths, allowedWrite: s.allowed_write_paths,
    prohibited: withProtocolPaths(s.prohibited_paths, s.strict_protocol)
  }).canRead(name);
}

// Never read the real mirror, a caller-selected path, a working tree, or an arbitrary Git object.
export async function readSessionFile(c: pg.PoolClient, grant: any, commit: string) {
  const name = grant.source_path;
  if (grant.session_status !== 'active' || new Date(grant.session_expires).getTime() <= Date.now()
    || !canShareFile(grant, name)) return null;
  const hit = (await c.query('SELECT view_sha FROM session_commit WHERE work_session_id=$1 AND real_sha=$2',
    [grant.work_session_id, commit])).rows[0];
  if (!hit) return null;
  const cwd = sessionViewPath(grant.work_session_id);
  const read = async (args: string[]) => (await run('git', ['--no-replace-objects', '--literal-pathspecs', ...args],
    { cwd, env: gitEnv({ GIT_DIR: cwd }), encoding: 'buffer', maxBuffer: MAX_BYTES, timeout: 5000, windowsHide: true })).stdout;
  const entry = (await read(['ls-tree', '-zl', hit.view_sha, '--', name])).toString('utf8');
  const m = /^(\d+) blob ([a-f0-9]{40})\s+(\d+)\t([^\0]+)\0$/.exec(entry);
  if (!m || !isRegularFileMode(m[1]) || m[4] !== name || Number(m[3]) > MAX_BYTES) return null;
  const bytes = await read(['cat-file', 'blob', m[2]]);
  if (bytes.includes(0) || bytes.length !== Number(m[3])) return null;
  const text = bytes.toString('utf8');
  if (!Buffer.from(text).equals(bytes)) return null;
  return { commit, path: name, sha256: createHash('sha256').update(bytes).digest('hex'), text };
}
