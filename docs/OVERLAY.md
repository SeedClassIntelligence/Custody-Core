# The protocol overlay: the rules inside the assistant's working copy

With the strict protocol on, the copy of the project an AI assistant is given contains extra files, written by Custody Core to work with **any** agent, not one product:

| File | What it is | Who uses it |
| --- | --- | --- |
| `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` | The rules in plain words: do not touch the protocol's files, do not work around a refusal, **raise a hold** when unsure (and exactly how), do not say it is done until the independent check has passed, say what you did not do or could not verify. The same text under the names the common tools read. | Any assistant that reads rule files. |
| `.forge/protocol.mjs` | One small program with no dependencies and no knowledge of any agent. `check <path...>`: says whether paths are protected (exit 2 if so). `guard`: reads a pending edit as JSON on standard input and refuses (exit 2) if it touches a protected file; it finds the path wherever a tool puts it (`file_path`, `filePath`, `path`, `target_file`, lists, nested objects), so different tools' hook formats all work. `staged`: the same check over what git has staged. `start`: prints the rules. | Any tool that can run a command, a script, or a person. |
| `.forge/githooks/pre-commit` | A git hook that refuses a commit touching a protected file. Enable once in the copy with `git config core.hooksPath .forge/githooks` (the rules tell the assistant to). | Any assistant that commits with git. |
| `.claude/settings.json` | An adapter for Claude Code: wires `protocol.mjs` into that tool's hooks (print the rules at the start; refuse an edit before it is made). One adapter among possible others; nothing else depends on it. Another tool needs only its own few lines pointing at `node .forge/protocol.mjs guard`. | Claude Code. |

## What it is, and what it is not

**Guidance and visibility, not enforcement.** An assistant can ignore the rule files or any hook. The enforcement is on the server and knows nothing about which assistant it is talking to: the protocol's files cannot be read or changed by a session (`docs/STRICT_PROTOCOL.md`), open holds block promotion (`docs/HOLDS.md`), and the owner's own CI must report a signed pass. The overlay makes the rules visible at the moment they matter, so an assistant that wants to behave has what it needs and one that does not leaves a record. Raising a hold is a plain HTTP call, available to any agent that connects (the connection itself is agent-neutral: a signed request).

## Where the files live, and where they do not

- They are added **only to the session's copy** (the one-commit view the server builds). They are **never in your real repository**: they are on protocol paths, which a session cannot change, so a push that edited or deleted them is refused and raises a hold. A test checks that the real branch has your own `CLAUDE.md` (if you have one) and none of the overlay.
- If your project has its own `CLAUDE.md`, `AGENTS.md` or `.claude/`, the session does not see yours (protocol paths are hidden); it sees the overlay's file at that name. Yours is untouched in GitHub.
- The files are the same for every session and every project: they depend only on the protocol version (`PROTOCOL_VERSION` in `server/protocolOverlay.ts`), so building a session's copy again gives the identical commit. A new version of the protocol applies to sessions prepared after it ships; a session already prepared keeps what it was given.
- Only sessions prepared **while the protocol is on** get the overlay. Turning it off does not remove it from a session already prepared, in line with how the stricter rule stays (`docs/STRICT_PROTOCOL.md`).

## Not included

This is Custody Core's own text and hook, not Forge's engine. Forge's files are not copied into your projects; whether to ship Forge itself inside Custody Core is a separate decision for you (it carries no license file).

Tests: `tests/strict_protocol.test.ts` ("step 4"): the fixed contents; the program run with real inputs (every spelling of a protocol path refused, other tools' JSON shapes, the command line, a real git repository with the pre-commit hook, nonsense never blocking); the same commit every time; never in the real repository; cannot be edited or deleted by the session.
