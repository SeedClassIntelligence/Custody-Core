# Phantom Keys

For the owner dashboard, see [Isolated assistants in Agents](ISOLATED_ASSISTANTS.md). The exercises below are standalone development checks.

## Local simulation

With the repository dependencies installed and Node 22.18 or newer, run `npm run demo:phantom` and open [the local demo](http://127.0.0.1:3096/phantom). No account or provider key is needed. Stop the server with Ctrl+C.

1. The Studio laptop and Business desktop each complete a request. The laptop starts a renewal and waits for your decision for up to five minutes.
2. Choose **Kill laptop access**. After the policy process confirms revocation, the simulated provider issues a new credential. The waiting request and a fresh retry should both be blocked. Only the desktop should complete another call.
3. Choose **Run again** and **Keep access**. Both laptop calls should now reach the provider. This comparison shows what changed when you revoked the grant.

**Inspect messages** shows the JSON exchanged with the separate test policy process. **Download evidence** includes the decisions, simulated provider arrivals, agent receipts and exact-value scan results. The simulator keeps the generated provider credentials and checks the transcript for them and a private prompt marker. A known match tests the detector. A failed check withholds the report.

This local demonstration simulates device identities, owner decisions, a connector and a provider. It does not test production enforcement, real credentials, compromised devices, other encodings or cancellation of requests already sent. It makes no changes to the hosted app.

Run just these tests with `npx vitest run --config vite.config.ts tests/phantom.test.ts`.

## Optional read-only Google Cloud pilot

Use a trusted computer with Node 22.18 or newer and an existing Google Cloud CLI sign-in that can read project metadata. On Windows the launcher expects the default per-user SDK location. Set the process environment variable `PHANTOM_GOOGLE_ACCOUNT` to the signed-in email, then run `npm run phantom:google`. Never supply a provider key or token. The pilot uses the fixed project `custody-core`. No server is started and no command accepts user-provided provider arguments.

The owner-side adapter invokes the installed Google CLI for a [project description](https://docs.cloud.google.com/sdk/gcloud/reference/projects/describe) only. The two grants represent local clients using the same Google identity. A queued read and a retry are checked again after revocation. The control grant reads the same project, then is revoked too. The policy process exits on completion. On failure, no grants survive the process. Keep the local HTML and JSON reports in the ignored `.tools/phantom-google` folder private because they include project metadata.

The child policy process is the Custody boundary tested here. The owner-side script and Google CLI run under the local OS user. A direct CLI call outside the adapter can still use that account. This does not revoke Google IAM permissions, force OAuth renewal, test a paid AI call or protect a compromised operating system. The [Node permission model](https://nodejs.org/api/permissions.html) helps catch unintended access but does not isolate malicious code. Use an independently administered connector and authenticated device identities before offering production access.

Run the offline tests with `node --test scripts/phantom/google/session.test.mjs`. The tests do not call Google.

## Testing a worker outside the owner process

The owner keeps the Google sign-in, the policy process and both internal grants. The worker has a public, per-run reference bound to one mailbox. Copying that reference to another mailbox gives no access. Even a fully controlled mailbox can only submit a fixed project read. The owner chooses the Google account, project, device, operation and control grant. Management requests are refused. Owner decisions and worker observations have different sources in the report.

The owner harness kills the worker grant after delivery of one permitted response. It checks a replay, a queued read and a fresh request, refuses self-issuance and a change of identity, then checks the owner can still read. The untrusted worker also attempts a normal unsigned Google project read. Never treat a guest assertion by itself as evidence of isolation. Any read already delivered remains visible. An operation already sent to Google may finish. The connector discards its result if revocation starts before it returns.

- Offline policy tests use `node --test scripts/phantom/google/isolated.test.mjs`.
- The local protocol check uses Python 3 and `node scripts/phantom/google/pipe.mjs` with the same owner account setting. It calls Google. A process on the same computer can still use that computer's existing credentials outside the pipe.
- To render the local record offline use `node scripts/phantom/google/worker-report.mjs .tools/phantom-google/pipe.json`.

### Separate-machine pilot

Use a trusted owner workstation. Never run the owner program from an assistant-controlled checkout, shared disk, shell or account. The owner machine remains a privileged system. Review [project metadata](https://docs.cloud.google.com/compute/docs/metadata/overview) for guest-visible content before creating a VM. Do not use a project with sensitive guest-readable metadata or inherited startup commands.

The owner-side `vm.mjs` adapter expects a fresh disposable Debian VM in `custody-core`, zone `us-central1-a`, named `cc-phantom-` followed by 12 random lowercase hex characters. Use a dedicated same-name private VPC, Private Google Access, no ingress rules, no peers, no public IP, no attached service account or scopes, no login or shared directories. Set a 15-minute maximum runtime with automatic deletion and an auto-deleting boot disk. Set block-project-ssh-keys and enable-guest-attributes to true. The only worker payload is `scripts/phantom/google/worker.py` as startup-script. Do not send the repository or any credentials. Cloud resources require owner approval and can incur charges.

Run `node scripts/phantom/google/vm.mjs VM_NAME` from the trusted side after verifying the VM configuration. The CLI reads this VM's [guest attributes](https://docs.cloud.google.com/compute/docs/metadata/manage-guest-attributes) and writes owner replies as instance metadata. These channels are readable by other principals with sufficient Google permissions. Use only non-secret project status, public handles and test messages. The owner checks the VM resource ID and service account configuration. Any program on the guest can send messages, including the root test client. The worker has no access to the owner's policy control pipe. There is no public listener.

Review the owner record in `.tools/phantom-google/VM_NAME/report.json` and render it with `worker-report.mjs`. On success or failure delete the test VM, disk, subnet and VPC and verify removal. Do not change existing production resources. Treat missing evidence, a changed VM identity or any unexpected result as a failed test.

This checks project read access through one pilot connector. It does not move a desktop assistant into the VM, invalidate previously exposed credentials, remove browser sessions, constrain unrelated identities, or establish production security. A compromised worker can keep previously released data and misreport its own observations. Revoke any pre-existing independent provider access from a trusted device before relying on a kill switch.
