import { randomUUID } from 'node:crypto';
import { Gate } from '../run.mjs';

const scope = Object.freeze({operation:'resourcemanager.projects.get', project:'custody-core'});
const idPattern = /^pilot-[a-f0-9-]{36}$/;

// Two independent grants, one Google project and one read-only operation. The owner
// runs this locally. No web endpoint can ask the owner machine to run gcloud.
export async function exercise(readProject) {
  const gate = new Gate('google-project-read');
  const events = [], grants = new Map();
  const timer = setTimeout(() => gate.close(), 150_000);
  const runId = randomUUID();
  const started = new Date().toISOString();
  let calls = 0;
  const log = (device, action, result, googleCall = null) =>
    events.push({ device, action, result, googleCall, at:new Date().toISOString() });
  const send = (action, details={}) => gate.send({ ...scope, action, ...details });
  const binding = device => ({device, account:'google-project', grant:grants.get(device)});
  async function kill(device) {
    if ((await send('kill', binding(device))).result !== 'revoked') throw Error('Revocation failed');
    log(device,'Revoke Phantom Key','revoked');
  }
  async function dispatch(device, label) {
    const { result } = await send('check', {...binding(device),request:randomUUID()});
    if (result !== 'allowed') {
      log(device,label,result);
      return null;
    }
    // This is the sole provider call site. No provider data goes back to the gate.
    const call = ++calls;
    const status = await readProject();
    log(device,label,'allowed',call);
    return status;
  }
  try {
    const boundary = await send('boundary');
    for (const key of ['googleConfigReadable','canLaunchProcesses','unrestrictedRead','canWriteFiles'])
      if (boundary[key] !== false) throw Error('Policy process isolation check failed');
    for (const device of ['A','B']) {
      const reply = await send('issue', {device,account:'google-project'});
      if (reply.result !== 'issued' || !idPattern.test(reply.grant)) throw Error('Grant setup failed');
      grants.set(device, reply.grant);
    }
    const first = await dispatch('A','Read Google project');
    if (!first) throw Error('Initial read denied');
    // Queue the operation, not an old allow decision. Each dispatch must recheck.
    const queued = () => dispatch('A','Release waiting request');
    await kill('A');
    const resumed = await queued();
    const retry = await dispatch('A','Retry with revoked key');
    const control = await dispatch('B','Read with independent key');
    await kill('B');
    const final = await send('inspect');
    if (resumed || retry || calls !== 2 || !control || control.number !== first.number ||
        final.audit.filter(e => e.device==='A' && e.result==='blocked').length !== 2 ||
        final.grants.length !== 2 || !final.grants.every(g=>g.revoked))
      throw Error('Unexpected access decision');
    // Retain all messages, replacing only the now-revoked grant IDs with aliases.
    const transcript = gate.wire.map(entry => {
      const dir = Object.keys(entry)[0];
      let line = entry[dir];
      for (const [device,grant] of grants) line = line.replaceAll(grant,'grant-'+device);
      return { [dir]: JSON.parse(line) };
    });
    const received = transcript.filter(e=>e.toCustody).map(e=>e.toCustody);
    const fields = [...new Set(received.flatMap(e=>Object.keys(e)))].sort();
    if (fields.join(',') !== 'account,action,device,grant,operation,project,request' ||
        received.some(e => e.project!==scope.project || e.operation!==scope.operation ||
          (e.account && e.account!=='google-project') || (e.device && !['A','B'].includes(e.device)) ||
          (e.grant && e.grant!=='grant-'+e.device) || (e.request && !/^[a-f0-9-]{36}$/.test(e.request)) ||
          !['issue','check','kill','inspect','boundary'].includes(e.action)))
      throw Error('Unexpected policy input');
    return {runId,started,finished:new Date().toISOString(),scope,events,
      providerReads:[first,control],boundary,fields,transcript};
  } finally {
    clearTimeout(timer);
    // All grants are process-local. Abort and timeout also destroy both.
    gate.close();
  }
}
