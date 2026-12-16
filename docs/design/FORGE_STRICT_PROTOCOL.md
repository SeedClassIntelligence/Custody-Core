# Design note: "Strict protocol" (Forge) as a Custody Core feature

**Status: the three decisions in section 8 were made by the owner (2026-12-14). All five build steps are built (section 10).** The rest of the note is still a proposal for the owner to accept, change or reject; where a point is not decided it says so (section 9).

## 1. The point

Instructions to an agent are not enforcement: an agent can skip a rule file, and nothing layered on top of a model changes what the model is. Forge's answer is to move the decisions out of the agent. This note applies the same rule to agents (and contract developers) who work on someone's code through Custody Core:

> **What an agent says is a request. Every decision that matters is made by something the agent cannot change: a server rule, another principal's signature, or the owner.**

Custody Core already works this way for access (the agent sees a view the server built, its pushes are replayed under path rules, evidence is signed by a different principal, only the owner promotes). "Strict protocol" adds Forge's *conduct* discipline on top, and makes it switchable per project.

What it can and cannot promise, stated once and plainly: it cannot make an agent comply. It makes non-compliance **visible**, and **blocks promotion** when the independent checks do not agree with what the agent claimed. Guarantees come from what the agent *cannot* do, not from what it *will* do.

## 2. Four layers (and which are hard)

| Layer | What | Hard or soft |
| --- | --- | --- |
| **Inject** | The session's working copy contains the protocol: Forge's files, Claude Code hooks, the rules in `CLAUDE.md` / `AGENTS.md`. Added to the *view*, never committed to the customer's repo. | Soft. Built agent-neutral: rules under several tools' file names, one program any tool or a git hook can call, and a Claude Code adapter as one adapter among possible others. An agent can ignore all of it. |
| **Refuse** | The gateway rejects any push that touches the protocol paths (they are added to the session's prohibited paths automatically). | **Hard.** The agent cannot change this. |
| **Prove** | A `forge.gate` evidence is required before promotion, signed by a CI principal the agent does not control, tied to the exact commit. | **Hard**, to the extent the CI is not the agent's. |
| **Decide** | Open holds block promotion; only the owner or a project admin clears one; only the owner promotes. | **Hard.** |

## 3. What "on" does (one switch per project)

Turning **Strict protocol** on for a project bundles three effects. They are shown to the owner in plain words, and can be seen on every session of that project.

1. **Protocol paths are off limits to sessions and doors.** `.forge/**`, `forge.json`, `.claude/**`, `.github/workflows/**`, `CLAUDE.md`, `AGENTS.md` are added to every session's prohibited paths. A request that tries to allow them is refused.
2. **A `forge.gate` evidence requirement is added to every automated session**, issued by the project's designated CI principal (section 5), tied to the pushed commit, with a maximum age. Promotion stays blocked until it is met.
3. **The session view carries the protocol overlay** (section 6) so agents that honor it are guided from the first message.

Off: none of this applies and sessions behave exactly as today. The switch is for the project, not the workspace (section 8, decision 3).

## 4. Holds (decision 2)

A **hold** is a question the agent may not answer for itself: "this is outside what I was asked", "two reasonable implementations differ in a way that matters", "this touches authentication/production data".

- **Raised by:** the agent (a new machine call, `POST /api/v2/work-sessions/{id}/holds`, own scope `holds:raise`, a reason of up to 2,000 characters, plain text). The server also raises one itself in two cases: a push was refused for touching a protocol path, and a gate evidence arrived failing.
- **Effect:** while any hold on the session is open, promotion is refused (it is an evidence-style condition, evaluated with the rest).
- **Cleared by:** the owner or an admin of that project, in the Approvals screen, with a note. **Never by the agent, and never by the principal that raised it.**
- **Recorded:** `hold.raised`, `hold.cleared` in the project's tamper-evident record, with who.

## 5. Gate evidence (decision 1)

**Decided for v1: the gate runs in the customer's CI and reports signed evidence.** Custody Core does not run builds (it has no sandboxed runner), and building one is a much larger project.

- The owner registers a **CI principal** (like "Connect my agent": key made in the browser, public half registered, scope `evidence:submit` only, limited to the project). The wizard gives them a ready workflow file to add to their repo themselves: our GitHub App has no permission to write workflows, and should not get it.
- The workflow runs the **base branch's** Forge gate (so a branch cannot change its own rules) on the session's pushed commit, then submits evidence of type `forge.gate`:
  `{ subject_commit, status: pass|fail|inconclusive, specification_hash: <hash of the approved spec ref>, evidence_hash, payload: { forge_version, capabilities: {pass, fail, open}, report_sha256 } }`, signed by the CI principal. This is the existing evidence contract; nothing new is needed on the server for this layer.
- The owner approves *what "done" means* once (Forge's `ack spec`), which sets the specification hash the evidence must carry.

**Alternative for later:** Custody Core runs the gate itself in a sandbox. Stronger (the customer needs no CI) and much larger; not proposed now.

**If the customer has no CI:** layers Refuse and Decide still work; Prove cannot, and the project is shown as "protocol on, not provable".

## 6. The overlay

The session view is already a separate one-commit repository built by the server. The overlay is a fixed set of generated files added to that commit:
`.forge/` (vendored, version pinned by Custody Core), `.claude/settings.json` (the three hooks), a rules block in `CLAUDE.md` and `AGENTS.md`.

- **Deterministic:** the overlay content depends only on the protocol version, so the view is still rebuilt to the identical commit.
- **Never reaches the real repository:** the overlay files do not exist there; a push touching them is refused (section 3.1).
- **Honest limit:** an agent can bypass the hooks and the rules text (which tools honor which file is theirs to decide). Their value is guidance and visibility, not enforcement; the enforcement is layers Refuse, Prove and Decide.

## 7. What changes in the product

- **Server:** a `strict_protocol` flag on the project; session request adds the prohibited paths and the required evidence automatically; `holds` table and the two routes; promotion evaluation includes open holds. Overlay added in `viewBuilder`.
- **Screens:** a switch on the project page with the three effects listed; Approvals shows open holds (clear with a note) and the gate evidence per session; the Team tab is unchanged.
- **Record:** `project.strict_protocol_changed` (who, on/off), `hold.raised`, `hold.cleared`.
- **Follow-on (not part of v1):** a per-agent *reliability record* built from the record: how often an agent's claims matched the independent evidence, how often its pushes were refused, how often it raised holds.

## 8. The three decisions

**Made by the owner on 2026-12-14**, each as the option this note recommended. The alternative is kept so the reason can be revisited.

| # | Question | Decision | Alternative that was not chosen |
| --- | --- | --- | --- |
| 1 | Where is the gate run? | **The customer's CI**, reporting signed evidence (section 5). | Custody Core runs it in a sandbox (later, large). |
| 2 | Who raises holds? | **The agent and the server.** The agent may raise one; the server raises one on a refused protocol push and on a failing gate; only the owner or a project admin clears (section 4). | Server only, so an agent cannot raise one. |
| 3 | The toggle | **One switch per project**, bundling the three effects, **off by default** (section 3). | One switch for the whole workspace, or each effect separately (risk: half-protected projects). |

What these commit the build to:

- **Decision 1:** no build runner. The owner registers a CI principal (a wizard like "Connect my agent") and adds a workflow file to their own repo. Custody Core's GitHub App does not get permission to write workflows. A project without CI is shown as "protocol on, not provable".
- **Decision 2:** a new machine scope (`holds:raise`) and route (`POST /api/v2/work-sessions/{id}/holds`), automatic holds from the server, and an open-hold condition in the promotion check. Clearing is owner or project admin only, never the principal that raised it.
- **Decision 3:** a `strict_protocol` flag on the project and one place that shows its three effects. Changing it is recorded (`project.strict_protocol_changed`).

## 9. Risks and open points

- **Two records.** Forge keeps its own ledger and Custody Core keeps the event record. Proposal: Custody Core's record is the authority; Forge's results enter it as evidence. They can still disagree and the product must say which one counts.
- **Prompt injection through the customer's code.** Text in a file can try to talk the agent out of the rules. The hard layers do not depend on the agent, which is the point; the overlay's rules text is trusted only as guidance.
- **Customers without CI**, or CI that the agent's own pushes can influence (a workflow file edited on the branch). Mitigated by protocol paths and by running the base branch's workflow; it still depends on the customer's repository settings (required checks, CODEOWNERS), which only they can set.
- **Information leaving the door.** Nothing here stops an agent from sending what it is allowed to read to its model provider. That gap is separate and is not closed by Forge.
- **Still open (needs the owner):** how SRT-1 wires Custody Core and Forge together today and whether this should follow it; how Forge's strict-mode owner and auditor keys should map to Custody Core principals. (Forge's ownership is settled: the owner has said it is theirs; it carries no license file, so shipping it inside Custody Core is the owner's call to make explicit.)

## 10. Build order (each step needs the owner's go-ahead)

**All five steps are built** (see `docs/STRICT_PROTOCOL.md`): the per-project switch and its screen, the protected paths for sessions and doors, and the required `forge.gate` evidence with the CI setup card; holds; the overlay (Custody Core's own rules text and hooks, not Forge's engine); the reliability record (counts from the project's own records, not a score).

1. Protocol paths and the project switch (server rule only, nothing visible to agents). Tests: a push touching a protocol path is refused; sessions of a project with the switch off are unchanged.
2. Required `forge.gate` evidence added automatically, plus the CI principal wizard and workflow file.
3. Holds (table, routes, Approvals screen, promotion check).
4. The overlay in the view.
5. The reliability record.

Each step is useful alone and can be stopped after.
