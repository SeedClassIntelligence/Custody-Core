# The protocol overlay: the rules inside the assistant's working copy

With the strict protocol on, the copy of the project an AI assistant is given contains four extra files, written by Custody Core:

| File | What it is | Who reads it |
| --- | --- | --- |
| `CLAUDE.md` and `AGENTS.md` | The rules in plain words: do not touch the protocol's files, do not work around a refusal, **raise a hold** when unsure (and exactly how), do not say it is done until the independent check has passed, say what you did not do or could not verify. | Any assistant that reads rule files (Claude Code reads `CLAUDE.md`; many others read `AGENTS.md`). |
| `.claude/settings.json` and `.forge/protocol.mjs` | Two hooks for Claude Code: at the start of a session it prints the rules; before it edits a file it refuses an edit to a protocol file, with the reason and the instruction to raise a hold instead. | Claude Code only. |

## What it is, and what it is not

**Guidance and visibility, not enforcement.** Only Claude Code runs hooks, and an assistant can ignore the rule files or the hooks. The enforcement is on the server and does not depend on any of this: the protocol's files cannot be read or changed by a session (`docs/STRICT_PROTOCOL.md`), open holds block promotion (`docs/HOLDS.md`), and the owner's own CI must report a signed pass (step 2). The overlay makes the rules visible at the moment they matter, so an assistant that wants to behave has what it needs and one that does not leaves a record.

## Where the files live, and where they do not

- They are added **only to the session's copy** (the one-commit view the server builds). They are **never in your real repository**: they are on protocol paths, which a session cannot change, so a push that edited or deleted them is refused and raises a hold. A test checks that the real branch has your own `CLAUDE.md` (if you have one) and none of the overlay.
- If your project has its own `CLAUDE.md`, `AGENTS.md` or `.claude/`, the session does not see yours (protocol paths are hidden); it sees the overlay's file at that name. Yours is untouched in GitHub.
- The files are the same for every session and every project: they depend only on the protocol version (`PROTOCOL_VERSION` in `server/protocolOverlay.ts`), so building a session's copy again gives the identical commit. A new version of the protocol applies to sessions prepared after it ships; a session already prepared keeps what it was given.
- Only sessions prepared **while the protocol is on** get the overlay. Turning it off does not remove it from a session already prepared, in line with how the stricter rule stays (`docs/STRICT_PROTOCOL.md`).

## Not included

This is Custody Core's own text and hook, not Forge's engine. Forge's files are not copied into your projects; whether to ship Forge itself inside Custody Core is a separate decision for you (it carries no license file).

Tests: `tests/strict_protocol.test.ts` ("step 4"): the fixed contents; the hook program run with real inputs (every spelling of a protocol path refused, everything else let through, nonsense never blocking); the same commit every time; never in the real repository; cannot be edited or deleted by the session.
