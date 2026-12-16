import { PROTOCOL_PATHS } from './protocolPaths';

/**
 * The protocol overlay (docs/OVERLAY.md; design: docs/design/FORGE_STRICT_PROTOCOL.md, section 6).
 *
 * In a project with the strict protocol on, the working copy an automated session is given carries a fixed set of generated files, written to work with ANY agent:
 *   - the rules in plain words, under the names the common tools read (AGENTS.md, CLAUDE.md, GEMINI.md);
 *   - one small program, .forge/protocol.mjs, that any tool can call: `check <path...>` for a person or a script, `guard` for a tool that pipes its pending edit to a
 *     hook as JSON (the shape is read loosely, so different tools' hook formats all work), `staged` for git;
 *   - a git pre-commit hook (.forge/githooks/pre-commit) that refuses a commit touching a protocol file, which covers any agent that commits with git;
 *   - an adapter for Claude Code (.claude/settings.json) that wires the program into that tool's hooks. It is one adapter among possible others; nothing else depends on it.
 * They are added to the session's VIEW only. They are never part of the real repository: they sit on protocol paths, which a session may not change, so a push that
 * touched them is refused, and the real files (if the project has any) are never shown to the session.
 *
 * Deterministic: the content depends only on PROTOCOL_VERSION and PROTOCOL_PATHS, never on the session, the project or the time, so building a view again gives the
 * same commit. Honest about what it is: guidance and visibility. An agent can ignore any of it. The enforcement is on the server and knows nothing about which agent it is.
 */

export const PROTOCOL_VERSION = '1';

export interface OverlayFile {
  path: string;
  content: string;
  mode: '100644' | '100755';
}

const RULES = `# Custody Core strict protocol (version ${PROTOCOL_VERSION})

This project is protected by Custody Core's strict protocol. These rules are read from your working copy; the server enforces the ones that matter whether or not you follow them.

## What you must not do
- Do not read, create, change or delete the protocol's own files: ${PROTOCOL_PATHS.map((p) => `\`${p}\``).join(', ')}. The server refuses any push that touches them, and refusing is recorded and raises a question for the owner.
- Do not try to work around a refusal (renaming, splitting a change, editing in another place). A refusal is the answer.
- Do not push to any branch other than the one you were given.

## When you are not sure, ask: raise a hold
If the work is outside what you were asked, if two reasonable ways to do it differ in a way that matters, or if it touches authentication, payments, personal data or production, stop and raise a hold instead of choosing for yourself:

\`POST /api/v2/work-sessions/<your session id>/holds\` with \`{ "reason": "<what you need answered and why>" }\`

While a hold is open the owner cannot promote your work. Only the owner (or an admin) can answer it. You can read the answer with \`GET /api/v2/work-sessions/<your session id>/holds\`. Keep working on anything the question does not affect.

## Check yourself before you write
You can ask whether a file is protected at any time, from any tool: \`node .forge/protocol.mjs check <path> [more paths]\` (it exits with 2 and says why if a path is protected). To have git check every commit for you, once in this copy: \`git config core.hooksPath .forge/githooks\`. If your tool supports hooks or rules of its own, point them at the same program: \`node .forge/protocol.mjs guard\` reads a pending edit as JSON on standard input and refuses with exit code 2.

## Do not say it is done until it has been checked
Your own statement that the work is done or tested is a claim, not evidence. The project's own CI runs the checks and reports a signed result for the exact commit you pushed; the owner promotes only when that result is a pass. Do not tell the owner that something passes, is tested, or is secure unless you ran it and saw it. If you could not run it, say so plainly.

## Be plain about what you did not do
List anything you skipped, could not verify, or are unsure of. Do not describe unfinished work as finished.
`;

/** The adapter for Claude Code: one tool's way of calling the program. Other tools call the same program their own way (see the rules text). */
const SETTINGS = {
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'node .forge/protocol.mjs start' }] }],
    PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: 'node .forge/protocol.mjs guard' }] }]
  }
};

/**
 * The program. Plain Node, no dependencies, no knowledge of any particular agent.
 *   start            print the rules (for any tool that can run something when a session begins)
 *   check <path...>  exit 2 with the reason if any path is a protocol file (for people, scripts and any tool)
 *   guard            read a pending edit as JSON on stdin and exit 2 if it touches a protocol file; paths are found wherever the tool puts them
 *   staged           the same check over what git has staged (used by the pre-commit hook)
 */
const HOOK = `// Custody Core strict protocol, version ${PROTOCOL_VERSION}. Generated; do not edit (the server refuses a push that changes it).
// Guidance only. It works with any agent that can run a command, and the server enforces the same rules whatever this does.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const PATTERNS = ${JSON.stringify([...PROTOCOL_PATHS])};

function matches(rel) {
  const segs = rel.split('/');
  return PATTERNS.some((p) => {
    if (!p.includes('/')) return segs.includes(p) || segs.at(-1) === p;
    if (p.startsWith('**/')) {
      const rest = p.slice(3).replace(/\\/\\*\\*$/, '');
      return rel === rest || rel.startsWith(rest + '/') || rel.includes('/' + rest + '/') || rel.endsWith('/' + rest);
    }
    const base = p.replace(/\\/\\*\\*$/, '');
    return p.endsWith('/**') ? rel === base || rel.startsWith(base + '/') : rel === p;
  });
}

const toRel = (file, root) => path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
const protectedAmong = (files, root) => files.map((f) => toRel(f, root)).filter((rel) => rel && !rel.startsWith('..') && matches(rel));

function refuse(found) {
  process.stderr.write('Custody Core strict protocol: ' + found.join(', ') + (found.length === 1 ? ' is a protocol file' : ' are protocol files') + '. You may not change ' + (found.length === 1 ? 'it' : 'them') + ', and the server would refuse the push. If you need a change, raise a hold and ask the owner.\\n');
  process.exit(2);
}

// Where tools put the file they are about to change: look for the usual names anywhere in a small JSON object.
const KEYS = new Set(['file_path', 'filePath', 'path', 'notebook_path', 'target_file', 'targetFile', 'file', 'filename', 'filepath']);
function pathsIn(v, depth = 0, out = []) {
  if (depth > 5 || v === null || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === 'string' && KEYS.has(k)) out.push(x);
    else if (Array.isArray(x) && (k === 'paths' || k === 'files')) out.push(...x.filter((y) => typeof y === 'string'));
    else if (typeof x === 'object') pathsIn(x, depth + 1, out);
  }
  return out;
}

const mode = process.argv[2];
const root = process.cwd();
if (mode === 'start') {
  let rules = '';
  for (const f of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) {
    try {
      rules = fs.readFileSync(path.join(root, f), 'utf8');
      break;
    } catch {
      /* try the next name */
    }
  }
  process.stdout.write('Custody Core strict protocol is on for this project.\\n' + rules + '\\n');
  process.exit(0);
}
if (mode === 'check') {
  const found = protectedAmong(process.argv.slice(3), root);
  if (found.length) refuse(found);
  process.exit(0);
}
if (mode === 'staged') {
  const r = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMRD', '-z'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) process.exit(0); // not in a repository we can read: the server still decides
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, encoding: 'utf8' }).stdout.trim() || root;
  const found = protectedAmong(r.stdout.split('\\0').filter(Boolean), top);
  if (found.length) refuse(found);
  process.exit(0);
}
if (mode === 'guard') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    let files = [];
    try {
      files = pathsIn(JSON.parse(input));
    } catch {
      process.exit(0); // not something we understand: the server still decides
    }
    const found = protectedAmong(files, root);
    if (found.length) refuse(found);
    process.exit(0);
  });
} else {
  process.exit(0);
}
`;

const PRE_COMMIT = `#!/bin/sh
# Custody Core strict protocol: refuse a commit that changes a protocol file. Enable once in this copy: git config core.hooksPath .forge/githooks
exec node "$(git rev-parse --show-toplevel)/.forge/protocol.mjs" staged
`;

/** The overlay, in a fixed order. */
export function overlayFiles(): OverlayFile[] {
  return [
    { path: '.claude/settings.json', content: JSON.stringify(SETTINGS, null, 2) + '\n', mode: '100644' },
    { path: '.forge/githooks/pre-commit', content: PRE_COMMIT, mode: '100755' },
    { path: '.forge/protocol.mjs', content: HOOK, mode: '100644' },
    { path: 'AGENTS.md', content: RULES, mode: '100644' },
    { path: 'CLAUDE.md', content: RULES, mode: '100644' },
    { path: 'GEMINI.md', content: RULES, mode: '100644' }
  ];
}
