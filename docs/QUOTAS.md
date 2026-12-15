# Quotas

How much one workspace may hold. They exist so that opening sign-up to more people cannot let one account fill the database or the gateway's disk. A quota only stops *new* things; nothing is ever deleted or changed because of one.

| Quota | Counts | Default | Environment variable |
| --- | --- | --- | --- |
| Projects | projects in the workspace | 50 | `QUOTA_PROJECTS` |
| Repositories | repositories across all its projects | 300 | `QUOTA_REPOSITORIES` |
| Doors | doors that are not closed or failed (draft, awaiting signature, open, ...) | 200 | `QUOTA_DOORS` |

Already limited elsewhere (unchanged): people in a workspace (100), connected agents (50), and pending session requests per agent.

A refused request gets **429** with `{ "error": "<plain sentence>", "code": "quota_exceeded", "quota": "projects" | "repositories" | "doors", "limit": N }`, and nothing is added (the check runs inside the same transaction as the change).

- **Counted per workspace owner.** Members and their agents act as the workspace, so everything counts against the owner. Another workspace is never affected.
- **Settings:** a value must be a positive whole number; the server refuses to start with one that is not, rather than quietly running without the limit.
- **See it:** the Team tab shows "In use: x of y projects, ..."; the same numbers are at `GET /api/v1/usage`.

Limits of this: the check is made just before the change, so a burst of simultaneous requests can overshoot a limit by a few (it is a guard against runaway growth, not an exact meter). Storage size and per-person limits are not quotas yet.

Tests: `tests/quotas.test.ts` (settings, counting, refusing, a door refused at the limit with nothing half-made, a closed door freeing its place) and `tests/team_screens.test.tsx` (the usage line). The project-claim and add-repositories routes call the same check; they are covered through the same function, not by their own route tests (those routes need the real sign-in, which only CI can run).
