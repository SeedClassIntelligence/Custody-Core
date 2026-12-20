// Local demonstration only. All communication with the owner simulator is JSON lines.
// This process knows no provider, has no provider client and receives no credential store.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const bindings = new Map([['Laptop', 'Studio'], ['Desktop', 'Business']]);
const grants = new Map();
const seen = new Set();
const audit = [];
function decide({ action, device, account, grant, request }) {
  if (action === 'inspect') return { audit, grants: [...grants.values()] };
  if (!bindings.has(device) || bindings.get(device) !== account) return { result: 'wrong account' };
  if (action === 'issue') {
    const id = 'demo-' + randomUUID();
    grants.set(id, { id, device, account, revoked: false, expires: Date.now() + 600_000 });
    return { result: 'issued', grant: id };
  }
  const record = grants.get(grant);
  if (!record || device !== record.device || account !== record.account) return { result: 'wrong device' };
  if (action === 'kill') {
    record.revoked = true;
    return { result: 'revoked' };
  }
  if (action !== 'check' || !request) return { result: 'invalid request' };
  if (record.revoked) return { result: 'blocked' };
  if (Date.now() >= record.expires) return { result: 'expired' };
  if (seen.has(request)) return { result: 'replay' };
  seen.add(request);
  return { result: 'allowed' };
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  const reply = decide(message);
  if (message.action !== 'inspect') {
    audit.push({ action: message.action, device: message.device, result: reply.result, at: Date.now() });
  }
  process.stdout.write(JSON.stringify(reply) + '\n');
}
