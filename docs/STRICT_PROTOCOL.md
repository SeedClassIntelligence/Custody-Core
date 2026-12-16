# Strict protocol: what is built (step 1)

Design: `docs/design/FORGE_STRICT_PROTOCOL.md` (the owner's decisions are recorded there). This document is only about what exists now. **Step 1 is the per-project switch and the protected paths for automated sessions.** Nothing else in the design is built yet.

## The switch

One switch per project, **off by default**. Read it and change it as the signed-in owner:

- `GET  /api/v1/projects/{id}/strict-protocol` → `{ enabled, protocol_paths, effects }`
- `POST /api/v1/projects/{id}/strict-protocol` `{ "enabled": true | false }` → the same.

Only the **owner or an admin of the workspace** can change it (an admin of just this project cannot: it is the policy that protects the project, and so is not theirs to lift; a viewer cannot change anything). Anyone who can see the project can read it. Switching it records `project.strict_protocol_changed` (who, on or off, the paths) in the project's tamper-evident record, under the real person's name when a member did it; switching it to the value it already has records nothing. There is no screen for it yet.

## What "on" does today

While it is on, these paths are **off limits to automated work sessions**: they cannot be read or written, whatever the session was allowed:

`**/.forge/**` · `forge.json` · `**/.claude/**` · `.github/workflows/**` · `CLAUDE.md` · `AGENTS.md`

(A pattern with no "/" matches that name at any depth, so a nested `CLAUDE.md` is covered too; the others are anchored at the repository root, and `**/` stands for any number of folders.)

They are added to the session's **prohibited paths**, which always win over the allowed lists, so a request that allows everything (`**`) still cannot reach them. It is done in three places, so it holds however a session came to be:

1. **When the session is requested**, the paths are stored in its prohibited list. The requester sees them in `access.prohibited_paths` of the session and they appear in the `work_session.requested` record (`strict_protocol: true`).
2. **When its working copy is built**, the paths are left out of the copy (the agent never sees those files), including for a session that was requested before the switch was turned on.
3. **On every push**, the gateway refuses any commit that touches them, naming the path, and nothing reaches the repository. This is read at each push, so switching the protocol on also reaches a session that is already running.

Turning the switch **off** does not loosen a session that was requested while it was on: its stored list keeps the paths (the stricter rule stays). Close such a session and request a new one if that is what you want.

## The switch on the project page

The project's home page has a **Strict protocol** card: whether it is on, what it does and which files it covers. Turning it on asks first; turning it off is one click, with a note that sessions already requested keep the stricter rule. Only the owner or an admin of the workspace sees the buttons; project-only admins and viewers see the state and who can change it. The same switch is available on the API (`GET`/`POST /api/v1/projects/:id/strict-protocol`). Tests: `tests/strict_protocol_screen.test.tsx`; the card is also part of `npm run layout:check`.

## Doors (outside developers)

With the switch on, a push through a door is also refused if any commit it adds touches one of these paths (every new commit is checked, not only the tip, so a file added and removed again still counts; merges are compared with all their parents). The developer's git shows the paths, nothing reaches GitHub, and the project record gets a `git.push_rejected` event with reason `protocol_path` and the paths. It is read at every push, so switching on reaches a door that is already open. If the check cannot run, the push is refused (it fails closed). With the switch off, doors behave as before. Unlike sessions, a door's developer can still *read* these files in their clone; only changing them is refused.

Test: `tests/git_gateway.test.ts` (off accepts; on refuses with the path, nothing on GitHub, clean push still works). Removing either the router's switch or the hook's refusal fails it.

## The independent check (step 2)

The agent's word that the work is fine is not evidence. With the protocol on, your own CI runs the Forge gate and reports a **signed** result, and promotion stays blocked until it does.

- **Setup** (the card on the project page, "Independent check"): your browser makes a key and sends only the public half; Custody Core registers it as a *CI principal* that can do exactly one thing, submit evidence for this project. You get a key file (add it to your repository as the secret `CUSTODY_CI_KEY`) and a workflow file (add it yourself at `.github/workflows/custody-gate.yml`; Custody Core's GitHub App is never given permission to write workflows).
- **What the workflow does:** on every push to a `session/**` branch it runs the **default branch's** copy of Forge's gate on the pushed commit (so the branch cannot change the rules it is judged by) in a job that holds no key, then a second job, that runs no project code, signs the result for that exact commit and sends it as `forge.gate` evidence (pass, fail or inconclusive).
- **What the server does:** every new automated session of the project is asked for `forge.gate` evidence from that CI principal automatically (required, tied to the commit, at most a day old). It uses the existing evidence checks (signature, commit produced by this session, never replaced), so a pass for another commit, from another principal, or from the agent itself does not count. A request that names `forge.gate` itself is refused. If the CI principal is revoked or suspended, new sessions are refused rather than silently losing the requirement.
- **Promotion:** the existing evidence-gated promotion keeps it blocked (`evidence_not_ready`) until a passing result for that commit is on record.
- **No CI connected:** nothing is required and the card says plainly that the protocol is on but not provable.
- **Recorded:** `project.gate_connected` (with the replaced principal, if any) and `project.gate_disconnected`; replacing or disconnecting revokes the old CI principal at once.

Limits, stated plainly: this does not make the gate itself trustworthy. If your repository lets anyone merge changes to the workflow or `.forge/`, the check proves little (the card asks you to require review for those, which only GitHub can enforce). "Done" means "the repository's own Forge gate passes"; letting you approve a specification of your own is a later step. Sessions requested before a CI was connected keep the requirements they were created with.

Tests: `tests/strict_protocol.test.ts` ("step 2"), which runs the workflow's own signing step, taken out of the generated file, against the real server, and `tests/strict_protocol_screen.test.tsx` for the setup steps.

## Holds (step 3)

With the protocol on, the server raises a hold when a push tries to change the protocol's own files, and when your independent check reports a failure; an assistant can raise its own at any time. Open holds block promotion until you (or an admin) answer them. Details: `docs/HOLDS.md`.

## The overlay (step 4)

The assistant's copy carries the rules in plain words (under the names the common tools read), one small program any tool or git hook can call to refuse an edit to a protocol file before it is made, and an adapter for Claude Code; nothing depends on any one agent. Guidance, not enforcement; never in your real repository. Details: `docs/OVERLAY.md`.

## The reliability record (step 5)

Each connected agent has a plain record of its sessions: pushes accepted and refused, questions raised, promotions, and what your independent check found. Counts, not a score. Details: `docs/RELIABILITY.md`.

## What this does not protect

- It does not stop an agent from reading or sending anything it *is* allowed to read.
- Because the protocol paths are *prohibited*, not merely read-only, a project's own `CLAUDE.md`, `AGENTS.md` and `.github/workflows` are also hidden from the agent's copy (the files at the first two names are the overlay's). That follows the design note as written; making them read-only for the agent instead is a small change if you prefer it.

Tests: `tests/strict_protocol.test.ts` (the switch and who may change it; the stored rules; real git through the session gateway: files hidden, a push refused, ordinary work unaffected, a running session reached, a session requested before the switch reached, the stricter rule kept when it is turned off). Each of the three places above is covered by a test that fails if it is removed.
