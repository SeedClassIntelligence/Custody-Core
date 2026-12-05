# Session evidence observation — version 1

An independent verifier can read evidence without becoming the requester or receiving approval powers. Discover support in `GET /api/v2/openapi.json`, `info.x-custody-contracts.session-evidence-observation`. An absent contract means unavailable, not permission to trust caller-supplied evidence.

Register a separate principal with `work-sessions:read` and `work-sessions:observe`. Existing principals cannot gain scopes. The creator uses the existing authenticated owner/MFA API to create a grant:

`POST /api/v1/session-observation-grants`

```json
{
  "principal_id": "<observer UUID>",
  "work_session_id": "<exact session UUID>",
  "expires_at": "2027-01-01T00:00:00Z"
}
```

Returns 201 `{ "grant": { "id", "principal_id", "work_session_id", "project_id", "repository_id", "requester_id", "created_at", "expires_at", "revoked_at": null } }` (field-name shorthand). Session, repository and requester bindings are derived by the server; callers cannot supply or change them. A database trigger enforces matching ownership and immutable bindings. Dates must be future UTC timestamps. Grants cannot be extended; a new owner decision creates a new grant.

The same owner may list the latest 100 grants with `GET /api/v1/session-observation-grants` and irreversibly revoke one with `POST /api/v1/session-observation-grants/{id}/revoke`. Repeated revocation is idempotent. Each creation and first revocation appends a project event in the same transaction. Machine authentication cannot create or revoke grants.

Use a fresh registered-key service assertion on each read:

- `GET /api/v2/work-sessions/{id}` returns the existing `{ "work_session": ... }` metadata envelope, including lifecycle, requester, sponsor and external context.
- `GET /api/v2/work-sessions/{id}/commits` returns `{ "session_id": "...", "commits": [{ "view_sha", "real_sha", "parent_view_sha", "declared_author", "created_at" }] }` (field-name shorthand).

Both reads require the normal read scope. Access to another requester's session additionally requires observe and an unexpired, unrevoked exact-session grant. Current principal/key status and project restrictions are checked on each request. A missing or mismatched grant returns 404 `{ "error": "No such work session." }`; missing read scope is 403; invalid/revoked credentials are 401. Completed/closed session evidence remains readable under an active grant, but observation never restores execution access. Verifiers must apply their own authorized lifecycle policy before issuing an attestation.

No other route gains access: session listing, source files, credentials, approvals, requests, pushes, promotions, submission and closing remain governed by their existing permissions. Multiple grants are independent; revoke each live grant to withdraw all observation for a principal/session pair.

Deploy migration 021 before serving this contract, then apply the regenerated role/lockdown deployment script. No existing principal scopes or grants change. Roll back application code if needed; retain the migration and audit records. This capability is platform-neutral and contains no SRT-1 or Seed Signature credentials.

Validation is in `tests/session_observation.test.ts`; deployment is not implied by local tests.
