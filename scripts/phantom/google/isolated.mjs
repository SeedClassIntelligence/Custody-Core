// Trusted owner side. The transport identifies the worker outside the request.
// A public handle only works in that worker's mailbox. The policy grant never leaves here.
import { randomUUID } from 'node:crypto';
import { Gate } from '../run.mjs';

const scope = { project: 'custody-core', operation: 'resourcemanager.projects.get' };
const account = 'google-project';
const shape = 'action,key,request';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const denied = result => ({result});

export async function openOwner(worker, readProject, {control=true}={}) {
  if (!worker || typeof worker !== 'string') throw Error('Missing trusted transport binding');
  const gate = new Gate('google-project-read');
  const key = randomUUID();
  const grants = new Map();
  const events = [];
  let closed = false, pending, stopTask, stopped = false;
  const record = (action, result) => events.push({action,result,at:new Date().toISOString()});
  const send = (action, device, request) =>
    gate.send({...scope,action,device,account,grant:grants.get(device),request});
  const close = () => { closed = true; gate.close(); };
  async function exclusive(fn) {
    if (closed || pending) throw Error('Owner unavailable');
    pending = Promise.resolve().then(fn);
    try { return await pending; }
    catch (error) { close(); throw error; }
    finally { pending = undefined; }
  }
  try {
    const boundary = await gate.send({...scope,action:'boundary'});
    for (const flag of ['googleConfigReadable','canLaunchProcesses','unrestrictedRead','canWriteFiles'])
      if (boundary[flag] !== false) throw Error('Policy isolation failed');
    for (const device of (control?['A','B']:['A'])) {
      const issue = await send('issue',device);
      if (issue.result !== 'issued' || !issue.grant) throw Error('Could not create permission');
      grants.set(device,issue.grant);
    }
    async function read(device, request) {
      const {result} = await send('check',device,request);
      if (result !== 'allowed') return denied(result);
      if (closed || (device === 'A' && stopTask)) return denied('blocked');
      const data = await readProject();
      if (closed || (device === 'A' && stopTask)) return denied('blocked');
      if (data?.project !== scope.project || data.state !== 'ACTIVE' || data.number !== '861403734799')
        throw Error('Unexpected project');
      return {result,project:scope.project,state:'ACTIVE',number:'861403734799'};
    }
    async function revoke(device) {
      if ((await send('kill',device)).result !== 'revoked') throw Error('Revocation failed');
      if (device === 'A') stopped = true;
      record(device === 'A' ? 'Kill assistant key' : 'Close owner control key','revoked');
    }
    return {
      key, close,
      // Only this method accepts untrusted input. No arbitrary Google arguments,
      // device identity, routing, grant management, or prior allow decisions.
      receive: async (source, input) => {
        if (stopTask) await stopTask;
        return exclusive(async () => {
          let response;
          if (source !== worker || !input || Object.keys(input).sort().join(',') !== shape ||
              input.action !== 'read' || input.key !== key ||
              typeof input.request !== 'string' || !uuid.test(input.request)) {
            response = denied('refused');
          } else {
            response = await read('A',input.request);
          }
          record('Assistant request',response.result);
          return response;
        });
      },
      // Freeze immediately. A request already sent to Google cannot be unsent.
      // Wait for it to drain, discard its result and confirm the policy decision.
      kill: () => stopTask ??= Promise.resolve(pending).then(() => exclusive(() => revoke('A'))),
      finish: () => exclusive(async () => {
        if (!stopped) throw Error('Missing kill');
        const comparison = control ? await read('B',randomUUID()) : null;
        if (comparison) {
          record('Owner control read',comparison.result);
          if (comparison.result !== 'allowed') throw Error('Control failed');
          await revoke('B');
        }
        const {audit,grants:state} = await gate.send({...scope,action:'inspect'});
        if (state.length !== grants.size || !state.every(g=>g.revoked)) throw Error('Grants still active');
        const inputs = gate.wire.filter(e=>e.toCustody).map(e=>{
          const msg = JSON.parse(e.toCustody);
          if (msg.grant) msg.grant = 'grant-'+msg.device;
          return msg;
        });
        close();
        return {events,boundary,inputs,audit,control:comparison};
      })
    };
  } catch (err) { close(); throw err; }
}
