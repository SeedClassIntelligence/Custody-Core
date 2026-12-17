# Session evidence observation v1

A workspace owner may let a dedicated verifier inspect one automated work session. The verifier has no authority to request or change work, obtain Git credentials, submit evidence, issue attestations, promote a commit or decide a review. It cannot enumerate other sessions. Use a separate identity for the test runner that signs evidence.

## Owner workflow

1. In **Agents**, connect the verifier with **Observe a session**. Keep its private key with the verifier. Alternatively use the principal CLI with just `work-sessions:read` and `work-sessions:observe` and a registered public key. Existing identities cannot gain scopes. Connecting alone grants no session access.
2. In **Work sessions**, open the session, select **Grant access**, choose the observer and expiry, then choose any optional data. Grant only what the verifier needs. Send the session ID to the verifier.
3. Review recorded reads and denied actions in the same panel. **Revoke access** ends the grant permanently. Revoke an expired grant before issuing its replacement. The new grant has a distinct ID. Revocation cannot take back data already read.

The grant API requires the workspace owner's full login including the authenticator step. Admins, viewers, project members and machine assertions cannot manage grants. Project history remains visible to authorized project readers under existing rules.

- `GET /api/v1/session-observation-grants?work_session_id=<uuid>` lists the owner's grants for that session, including revoked and expired grants, plus eligible observers. Omit the filter for all grants.
- `POST /api/v1/session-observation-grants` accepts the following fields. Both optional permissions default off. The server derives ownership, project, repository and requester. A second unrevoked grant for the same observer and session returns 409.
- `POST /api/v1/session-observation-grants/{id}/revoke` needs no body. Repeating it is safe.

```json
{
  "principal_id": "<observer UUID>",
  "work_session_id": "<session UUID>",
  "expires_at": "<future UTC timestamp ending in Z>",
  "include_evidence": true,
  "source_path": "src/summary.mjs"
}
```

## Verifier workflow

Check `info.x-custody-contracts.session-evidence-observation` in `GET /api/v2/openapi.json`. Use a fresh signed assertion for each GET below. Start with the exact session ID supplied by the owner. Compare the real SHA in the commit list with the report and file before drawing conclusions.

| Read under `/api/v2/work-sessions/{id}` | What it discloses |
| --- | --- |
| Session itself | Requester, sponsor, executor, objective, paths, lifecycle, evidence requirements and requester-supplied external context. Treat external context as untrusted. |
| `/commits` | Accepted view and real commit IDs, parent view ID, declared author and timestamp. |
| `/evidence?commit=<real SHA>` | Only with `include_evidence`. Includes the evaluation and all session submission records with raw payloads, which may be sensitive. The commit selects the evaluation. It does not filter the submission history. |
| `/observed-source?commit=<real SHA>` | Only with `source_path`. Returns the exact file, UTF-8 text, SHA-256 and real commit ID. The owner-selected path applies to any accepted commit in the session, including future ones. |

Source access requires an active unexpired session and an available filtered Git view. Only a literal readable path is allowed. Strict protocol exclusions and prohibited paths win. Symlinks, directories, arbitrary objects, binary data, files larger than 256 KiB and caller-selected paths are refused. Metadata, commit records and opted-in evidence can remain available after closure until expiry or revocation. One file and a signed report do not prove the correctness of the entire repository.

Invalid credentials return 401, missing scope 403, missing or withdrawn access 404. Do not substitute requester claims for unavailable records. Each authorized response requires a committed `session_observation.read` project event linked to principal, session, grant and resource. The log records the authorized release, not proof that the client received the bytes. It contains no file body, assertion or report payload. Audit failure withholds the response. Grant changes and their project events commit together. Refusals use the standard project, account or server denial log.

## Deployment

Apply migration `028_session_observation.sql` and current roles before serving the new routes. It follows migration 027, preserves `holds:raise` and leaves existing principal permissions unchanged. Use the generated deployment and verification scripts for dashboard SQL installations. This assumes the current main schema. If the experimental 021 observation migration was applied separately, reconcile that schema and its grants before upgrading. To roll back, withdraw application routes and keep the database records and audit chain intact.

Run the session observation, scope, deployment SQL, OpenAPI and owner screen tests before release.
