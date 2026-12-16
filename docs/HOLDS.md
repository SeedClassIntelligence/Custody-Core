# Holds: questions an AI assistant may not answer for itself

A **hold** is a question that belongs to the owner. While any hold on a work session is open, that session **cannot be promoted** to your default branch: a promotion request is refused (422 `open_holds`, with the holds), an approval already requested is refused too, and one approved earlier fails if a hold is raised before it runs.

## Who raises one

- **The assistant**, for a session it requested: `POST /api/v2/work-sessions/{id}/holds` with `{ "reason": "..." }` (1 to 2000 characters of plain text; scope `holds:raise`). For example: "this touches the login code, which I was not asked to change", or "two reasonable ways to do this differ in what they cost the user". It can read its own holds at `GET /api/v2/work-sessions/{id}/holds`. Up to 20 open at once per session. The reason goes into the project's permanent record, so it is checked for secrets first.
- **The server**, by itself, in two cases (only when the project's strict protocol is on): a push was refused because it tried to change the protocol's own files, and the independent check reported a **failure**. At most one open hold of each kind per session (and per commit, for a failing check), so a repeated attempt does not pile them up.

New agents connected from the app get the `holds:raise` scope. Agents connected before this existed do not have it; they keep working, and cannot raise holds. A principal that can approve, promote or manage cannot also raise holds (the same separation of duties as for the other work scopes).

## Who clears one

**Only the project's owner or an admin** (a workspace admin, or an admin of that project), in the app, on the work sessions screen: each open question has an answer box, and the answer is required (1 to 1000 characters). There is **no machine route that clears a hold**, so the assistant that raised it (or any other) cannot lift it. A viewer can see holds, not clear them. A hold is cleared once; a cleared hold cannot be reopened or edited (the database refuses, not just the app).

A later passing check does **not** clear a failing-check hold: the evidence becomes satisfied, but the question is still yours to answer.

The assistant sees the answer (`clear_note`) but never who gave it.

## The record

`hold.raised` (who: the assistant's principal, or the server; the reason; the source and commit) and `hold.cleared` (who: you, or the member who acted for you; your answer) in the project's tamper-evident record.

## Where you see them

On the **Work sessions** screen: a session with open questions shows "N open questions" on its row, and the session's page shows each question, who raised it, and the answer box. There is no separate inbox yet.

## Limits

- A hold is a gate, not a conversation: the assistant is not told your answer except by reading `GET .../holds` (it sees `clear_note`).
- The server only raises holds for the two cases above. An assistant that never raises one is not blocked by this; the other protections (path rules, signed independent check, your approval) are unchanged.
- Holds apply to promotion. They do not stop an assistant from pushing to its own branch.

Tests: `tests/strict_protocol.test.ts` ("step 3: holds", and the failing-check hold in "step 2"), `tests/holds_screen.test.tsx`.
