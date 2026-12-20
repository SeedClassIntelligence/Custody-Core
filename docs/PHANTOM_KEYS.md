# Phantom Key demonstration

With the repository dependencies installed and Node 22.18 or newer, run `npm run demo:phantom` and open [the local demo](http://127.0.0.1:3096/phantom). No account or provider key is needed. Stop the server with Ctrl+C.

1. The Studio laptop and Business desktop each complete a request. The laptop starts a renewal and waits for your decision for up to five minutes.
2. Choose **Kill laptop access**. After the policy process confirms revocation, the simulated provider issues a new credential. The waiting request and a fresh retry should both be blocked. Only the desktop should complete another call.
3. Choose **Run again** and **Keep access**. Both laptop calls should now reach the provider. This comparison shows what changed when you revoked the grant.

**Inspect messages** shows the JSON exchanged with the separate test policy process. **Download evidence** includes the decisions, simulated provider arrivals, agent receipts and exact-value scan results. The simulator keeps the generated provider credentials and checks the transcript for them and a private prompt marker. A known match tests the detector. A failed check withholds the report.

This local demonstration simulates device identities, owner decisions, a connector and a provider. It does not test production enforcement, real credentials, compromised devices, other encodings or cancellation of requests already sent. It makes no changes to the hosted app.

Run just these tests with `npx vitest run --config vite.config.ts tests/phantom.test.ts`.
