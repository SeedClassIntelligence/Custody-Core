# The reliability record of an agent

For each connected agent (the **Track record** button on its row in *Connect my agent*), the project's own records say, in plain numbers:

- **Sessions:** how many it has requested, and how each ended (active, completed, closed, rejected, expired).
- **Pushes:** how many the gateway accepted and how many it refused, and why (for example "path not allowed", "secret found").
- **Questions:** how many holds the agent raised itself, how many the server raised on its sessions, and how many are still open (`docs/HOLDS.md`).
- **Promotions of its work:** completed, waiting, rejected, failed.
- **Your independent check** (when your CI is connected; `docs/STRICT_PROTOCOL.md`): for each session that was asked for it, whether the check passed, failed, has no result yet, or there was nothing pushed to check, for the session's **latest** commit.

API: `GET /api/v1/agents/{id}/record` (the owner and members who can see that agent; another workspace's agent is "not found").

## What it deliberately is not

- **Not a score or a rating.** It never turns the numbers into a grade. A refused push may be an agent testing a boundary or a person's rule that was too tight; a failed check may be a hard task. The reading is yours.
- **Not "how often its claims were true".** An agent's own claims ("done", "tested") are not recorded anywhere, so they cannot be compared. The independent check is what says whether the work held up, and that is what is counted.
- **Not stored.** Everything is worked out from records that already exist (sessions, the tamper-evident event record, holds, evidence, promotions) each time you look, so it cannot drift from them or be edited separately.
- **Not a promise about the future.** It covers sessions run so far, all time. It does not say how an agent will behave next.

Tests: `tests/strict_protocol.test.ts` ("step 5": a fresh agent, four sessions that each end differently, and the exact numbers), `tests/agents_screens.test.tsx` ("Track record").
