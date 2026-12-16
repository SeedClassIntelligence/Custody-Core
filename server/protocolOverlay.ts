import { PROTOCOL_PATHS } from './protocolPaths';

/**
 * The protocol overlay (docs/OVERLAY.md; design: docs/design/FORGE_STRICT_PROTOCOL.md, section 6).
 *
 * In a project with the strict protocol on, the working copy an automated session is given carries a fixed set of generated files: the rules in plain words
 * (CLAUDE.md and AGENTS.md) and, for Claude Code, hooks (.claude/settings.json and .forge/protocol.mjs) that read those rules at the start and refuse an edit to a
 * protocol file before it is even attempted. They are added to the session's VIEW only. They are never part of the real repository: they sit on protocol paths, which
 * a session may not change, so a push that touched them is refused, and the real files (if the project has any) are never shown to the session.
 *
 * Deterministic: the content depends only on PROTOCOL_VERSION and PROTOCOL_PATHS, never on the session, the project or the time, so building a view again gives the
 * same commit. Honest about what it is: guidance and visibility. Only Claude Code runs hooks, and an agent can ignore any of it. The enforcement is on the server.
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

## Do not say it is done until it has been checked
Your own statement that the work is done or tested is a claim, not evidence. The project's own CI runs the checks and reports a signed result for the exact commit you pushed; the owner promotes only when that result is a pass. Do not tell the owner that something passes, is tested, or is secure unless you ran it and saw it. If you could not run it, say so plainly.

## Be plain about what you did not do
List anything you skipped, could not verify, or are unsure of. Do not describe unfinished work as finished.
`;

const SETTINGS = {
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', command: 'node .forge/protocol.mjs start' }] }],
    PreToolUse: [{ matcher: 'Write|Edit|MultiEdit|NotebookEdit', hooks: [{ type: 'command', command: 'node .forge/protocol.mjs guard' }] }]
  }
};

/** The hook program. Plain Node with no dependencies. `start` prints the rules; `guard` reads the tool call from stdin and exits 2 (refuse) for a protocol path. */
const HOOK = `// Custody Core strict protocol, version ${PROTOCOL_VERSION}. Generated; do not edit (the server refuses a push that changes it).
// Guidance only: it runs when an agent that supports hooks (Claude Code) starts and before it edits a file. The server enforces the same rules whatever this does.
import fs from 'node:fs';
import path from 'node:path';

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

const mode = process.argv[2];
if (mode === 'start') {
  let rules = '';
  try {
    rules = fs.readFileSync(path.join(process.cwd(), 'CLAUDE.md'), 'utf8');
  } catch {
    rules = '';
  }
  process.stdout.write('Custody Core strict protocol is on for this project.\\n' + rules + '\\n');
  process.exit(0);
}
if (mode === 'guard') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('end', () => {
    let file = '';
    try {
      const j = JSON.parse(input);
      file = String(j?.tool_input?.file_path ?? j?.tool_input?.notebook_path ?? '');
    } catch {
      process.exit(0); // not something we understand: the server still decides
    }
    if (!file) process.exit(0);
    const rel = path.relative(process.cwd(), path.resolve(process.cwd(), file)).split(path.sep).join('/');
    if (!rel.startsWith('..') && matches(rel)) {
      process.stderr.write('Custody Core strict protocol: ' + rel + ' is a protocol file. You may not change it, and the server would refuse the push. If you need it changed, raise a hold and ask the owner.\\n');
      process.exit(2);
    }
    process.exit(0);
  });
} else {
  process.exit(0);
}
`;

/** The overlay, in a fixed order. */
export function overlayFiles(): OverlayFile[] {
  return [
    { path: '.claude/settings.json', content: JSON.stringify(SETTINGS, null, 2) + '\n', mode: '100644' },
    { path: '.forge/protocol.mjs', content: HOOK, mode: '100644' },
    { path: 'AGENTS.md', content: RULES, mode: '100644' },
    { path: 'CLAUDE.md', content: RULES, mode: '100644' }
  ];
}
