# Connecting an agent, for the owner

The **Agents** tab lists the assistants connected to a project and has one button, **Connect my agent**.

## The three steps

1. **Choose.** Which assistant (Claude Code, Cursor, Codex, or another), what it may do, and a name.
   - *Work on my code*: it can ask to work on the project and make changes on its own separate branch. Every piece of work waits for your approval first, and nothing reaches the main version without it.
   - *Look only*: it can ask to read the project but cannot make changes.
2. **Hand over.** Download the file (it holds the agent's private key) and give the assistant the pasted instructions (nothing secret in them).
3. **Wait.** The screen shows when the agent first signs in, so you know it works.

Afterwards each agent can be **paused** (and resumed) or **disconnected** (for good; connect a new one if you want it back). Pausing or disconnecting closes the agent's open sessions and revokes their Git credentials. Resuming requires a fresh request and approval. Existing local clones stay on the assistant's machine. This control cannot stop a process running outside Custody Core.

Older Look only connections need to be connected again to receive read access. The upgrade never expands existing permissions.

## What happens underneath

- The key pair is made **in your browser** (ES256). Only the public half is sent to Custody Core; the private half goes only into the downloaded file. Custody Core never has it and cannot show it again. A lost file means: disconnect, connect again.
- The agent is a service principal for **this one project** with ordinary scopes: *Work on my code* is `work-sessions:request`, `work-sessions:read`, `work-sessions:close-own`, `repositories:push-session`; *Look only* uses `repositories:read-session` in place of `repositories:push-session`. Both presets also include `holds:raise`. Neither can approve a session, promote to the default branch, or manage anything, and those scopes can never be combined with these (the database refuses it).
- Everything it does goes through the work-session flow: you approve each session, it sees only the files the session allows, its pushes are checked and attributed by the gateway, and the default branch moves only when you approve a promotion.
- Registering, pausing, resuming and disconnecting are recorded on your account record as your own actions.
- "Last seen" is set when the agent signs in (at most once a minute) and changes nothing about what it may do.

## Routes (owner login; not part of the integration API description)

- `GET /api/v1/agents?project_id=` · `GET /api/v1/agents/:id`
- `POST /api/v1/agents` `{ name, kind, project_id, access: "propose" | "look_only", public_key }` → `{ agent, key_id, algorithm }`. Errors: 400 (also for a private key or a malformed key), 404, 409 (name taken), 429 (50 agents).
- `POST /api/v1/agents/:id/pause | resume | disconnect`

## Limits

- One key per agent from the screen; to rotate, disconnect and connect again. (The operator script, `npm run principal`, can add further keys and fine-tune scopes.)
- Agents that need other rights (delivering attributions, evidence for gating) are still set up with `npm run principal`.
- The instructions are generic: they say how to sign in and how the flow works, not how any one tool loads credentials. The TypeScript client in `sdk/typescript/custody-core.ts` accepts the file's key as it is.

Tests: `tests/agents.test.ts` (real routes; a key made by the wizard's own code really signs in; pause and disconnect really stop it) and `tests/agents_screens.test.tsx` (the screen, driven like a person).
