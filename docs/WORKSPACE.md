# One organization, several people (and their agents)

A Custody Core instance can be **private to one organization**: a few people share the projects, and each action is recorded under the person who did it. Agents belong to the organization too.

## Turning it on

Set `TENANT_MODE=single` (the Render blueprint does). Then:

- **The first person to sign in becomes the owner.** The check is made under a database lock, so two first sign-ins cannot both win.
- **Nobody else gets a workspace.** A person who signs in without an invitation is shown "This workspace is private" and can reach nothing (see Outside developers, below).
- Without it (the original behavior, still the default so existing deployments do not change) every person who signs in gets their own separate workspace.

Keep **sign-ups on** in Supabase: people you invite still have to create a login. The private part is enforced here, not there.

## People and roles

| Role | Can |
| --- | --- |
| **Owner** | Everything. The person whose workspace it is. Cannot be changed or removed. |
| **Admin** | Everything the owner can do (share, approve work, promote, restore, connect agents, integrations), plus invite and remove viewers. Only the owner can invite, change or remove another admin. |
| **Viewer** ("Can view") | Look at everything. Change nothing, approve nothing, and download no full-source backups. |

Manage them in the **Team** tab: invite by email, change a role, remove. An invitation is for an email address: the person signs up (or signs in) at the instance with that exact, confirmed address and joins automatically. Custody Core does not send emails yet, so tell them.

Removing someone takes effect on their very next request, and a removed person cannot make a workspace of their own, even in the original mode. Inviting them again brings them back with the role chosen then. Nobody is ever deleted from the record.

## What it looks like underneath

- A member **acts as the workspace**: every existing query that belongs to the owner works unchanged for them.
- What they do is recorded under the owner's record **with who really did it**: `acting_member` (their member id and email) is added inside the hashed payload of the project event or account event, so it cannot be changed later. The owner's own records read exactly as before.
- Team changes are recorded on the owner's account record: `workspace.member_invited`, `member_joined`, `member_role_changed`, `member_removed`.
- Agents (Connect my agent) belong to the workspace, not to whoever clicked, and their registration is recorded with the person who did it.

## Outside developers

A person invited to a door (an outside developer) is not part of the workspace. On a private instance they are a *guest*: they reach their own developer pages (`/api/v1/developer/*`) and their own account record, and nothing else. They do not get a workspace and cannot see the team or any project.

## Limits

- Roles are workspace-wide. There are no per-project roles yet.
- The record of **which person approved** an agent's session or a promotion is the `acting_member` on that event; the session's "sponsor" is the workspace owner.
- Rate limiting and per-person quotas are not built yet.
- Changing the owner (handing an instance to someone else) is not built.

Tests: `tests/workspace.test.ts` (joining, the private instance, roles, who is recorded, removal) and `tests/team_screens.test.tsx`.
