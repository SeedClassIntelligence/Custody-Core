/**
 * The files that carry the protocol itself (docs/design/FORGE_STRICT_PROTOCOL.md, section 3). In a project with the strict protocol on, no automated
 * session may read or write them: they are added to the session's prohibited paths, which always win over anything the session was allowed.
 *
 * Patterns follow server/pathRules.ts: one with no "/" matches that name at any depth (so a nested CLAUDE.md is covered too); the others are
 * anchored at the repository root, with "**" as a whole segment standing for any number of folders.
 */
export const PROTOCOL_PATHS: readonly string[] = ['**/.forge/**', 'forge.json', '**/.claude/**', '.github/workflows/**', 'CLAUDE.md', 'AGENTS.md', 'GEMINI.md'];

/** A session's prohibited paths, with the protocol's own added when the project has the strict protocol on. Nothing is removed or reordered. */
export function withProtocolPaths(prohibited: readonly string[], strict: boolean | null | undefined): string[] {
  if (!strict) return [...prohibited];
  const have = new Set(prohibited);
  return [...prohibited, ...PROTOCOL_PATHS.filter((p) => !have.has(p))];
}
