/**
 * Door pushes, strict protocol: which of the pushed commits touch the protocol's own files.
 *
 * Run by pre-receive.mjs (as its own process, through tsx) only when the project has the strict protocol on, so the door hook stays
 * plain JavaScript and the path matching stays the one in server/pathRules.ts. Every commit the push adds is checked, not just the
 * tips: a file added in one commit and removed in the next still shows up. Merge commits are compared with all their parents.
 *
 * Input (environment): CUSTODY_PROTOCOL_PATHS (JSON array of patterns), CUSTODY_PROTOCOL_TIPS (JSON array of new tip ids).
 * Output: exit 0 with nothing; exit 43 with a JSON list of {commit, path} on stdout; anything else means the check could not run
 * (the hook then refuses the push: it fails closed).
 */
import { spawnSync } from 'node:child_process';
import { PathRules } from '../pathRules';

const patterns: unknown = JSON.parse(process.env.CUSTODY_PROTOCOL_PATHS ?? 'null');
const tips: unknown = JSON.parse(process.env.CUSTODY_PROTOCOL_TIPS ?? 'null');
if (!Array.isArray(patterns) || !Array.isArray(tips) || tips.some((t) => !/^[0-9a-f]{40}$/.test(String(t)))) throw new Error('bad input');

function git(args: string[]): string {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').slice(-500)}`);
  return r.stdout;
}

const rules = new PathRules({ allowedRead: [], allowedWrite: [], prohibited: patterns.map(String) });
const commits = git(['rev-list', ...tips.map(String), '--not', '--all']).split('\n').filter(Boolean);
const hits: { commit: string; path: string }[] = [];
for (const commit of commits) {
  const out = git(['diff-tree', '-r', '-z', '--root', '--no-renames', '--name-only', '--no-commit-id', '-c', commit]);
  for (const p of out.split('\0').filter(Boolean)) {
    const d = rules.explainRead(p);
    if (!d.allowed && d.reason === 'prohibited') hits.push({ commit, path: p });
  }
}
if (hits.length > 0) {
  process.stdout.write(JSON.stringify(hits));
  process.exit(43);
}
