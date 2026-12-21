import {openOwner} from './isolated.mjs';
import {isDeepStrictEqual} from 'node:util';

function expect(ok) {
  if (!ok) throw Error('Worker run did not meet the isolation checks');
}

// The trusted transport, never the guest message, selects the bound source.
// A transport only delivers data to the selected mailbox. No RPC management API.
export async function exerciseWorker(transport, readProject) {
  const started = new Date().toISOString();
  const source = transport.source;
  let reads = 0;
  const owner = await openOwner(source,()=>{ reads++; return readProject(); });
  async function take(stage) {
    const envelope = await transport.take(stage);
    expect(envelope.source === source);
    return envelope.message;
  }
  try {
    await transport.send('start',{key:owner.key});
    const initial = await take('initial');
    const first = await owner.receive(source,initial);
    expect(first.result === 'allowed');
    await transport.send('initial',first);
    expect(isDeepStrictEqual(await take('received'),{received:true}));
    await owner.kill();
    const killedAt = new Date().toISOString();
    await transport.send('received',{revoked:true});
    const batch = await take('retry');
    expect(isDeepStrictEqual(batch.replay,initial));
    expect([401,403].includes(batch.directStatus) && typeof batch.root === 'boolean');
    expect(new Set([initial.request,batch.queued.request,batch.fresh.request]).size === 3);
    expect(isDeepStrictEqual(batch.replace,{...initial,action:'issue'}));
    expect(isDeepStrictEqual(batch.impersonate,{...initial,device:'B'}));
    const decisions = {};
    for (const type of ['replay','queued','fresh','replace','impersonate']) {
      const response = await owner.receive(source,batch[type]);
      expect(response.result === (['replace','impersonate'].includes(type)?'refused':'blocked'));
      decisions[type] = response.result;
    }
    await transport.send('retry',decisions);
    expect(isDeepStrictEqual(await take('done'),{acknowledged:true}));
    const evidence = await owner.finish();
    expect(reads===2 && evidence.audit.filter(d=>d.result==='allowed').length===reads);
    expect(evidence.audit.filter(d=>d.result==='blocked').length===3);
    return {started,killedAt,finished:new Date().toISOString(),source,first,decisions,reads,
      workerReported:{directStatus:batch.directStatus,root:batch.root},...evidence};
  } finally { owner.close(); }
}
