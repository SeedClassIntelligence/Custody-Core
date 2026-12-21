// Local policy process. The simulation and the Google pilot have separate bindings.
// This process knows no provider, has no provider client and receives no credential store.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const google = process.argv[2] === '--google-project-read';
const environment = Object.keys(process.env).sort();
if (google) {
  const system = new Set(process.platform === 'win32' ? [
    'HOMEDRIVE','HOMEPATH','LOGONSERVER','PATH','SYSTEMDRIVE','SYSTEMROOT',
    'TEMP','USERDOMAIN','USERNAME','USERPROFILE','WINDIR'
  ] : []);
  if (environment.some(k => !system.has(k.toUpperCase()))) process.exit(2);
}
const bindings = google
  ? new Map([['A', 'google-project'], ['B', 'google-project']])
  : new Map([['Laptop', 'Studio'], ['Desktop', 'Business']]);
const grants = new Map();
const seen = new Set();
const audit = [];
function decide({ action, device, account, grant, request, operation, project }) {
  if (google && (operation !== 'resourcemanager.projects.get' || project !== 'custody-core'))
    return { result: 'outside scope' };
  if (google && action === 'boundary') return {
    systemVariableNames: environment,
    googleConfigReadable: process.permission.has('fs.read', process.platform === 'win32'
      ? join(process.env.USERPROFILE, 'AppData', 'Roaming', 'gcloud', 'credentials.db')
      : '/.config/gcloud/credentials.db'),
    canLaunchProcesses: process.permission.has('child'),
    unrestrictedRead: process.permission.has('fs.read'),
    canWriteFiles: process.permission.has('fs.write')
  };
  if (action === 'inspect') return { audit, grants: [...grants.values()] };
  if (!bindings.has(device) || bindings.get(device) !== account) return { result: 'wrong account' };
  if (action === 'issue') {
    if (google && [...grants.values()].some(g => g.device === device)) return { result: 'already issued' };
    const id = (google ? 'pilot-' : 'demo-') + randomUUID();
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
