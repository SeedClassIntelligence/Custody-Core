// Run on the trusted owner's machine only. No inbound port or guest credentials.
import {setTimeout as wait} from 'node:timers/promises';
import {writeFile} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {openOwner} from './isolated.mjs';
import {environment} from './provision.mjs';
import {mailbox} from './mailbox.mjs';
import {readProject} from './owner.mjs';

const url=new URL(process.env.PHANTOM_ORIGIN);
const token=process.env.PHANTOM_CONNECTOR_TOKEN;
if ((url.protocol!=='https:' && !(url.protocol==='http:' && url.hostname==='127.0.0.1')) ||
    !token || !/^[0-9a-f]{64}$/.test(token)) throw Error('Missing trusted connector settings');
const post=async (action,body={})=>{
  const response=await fetch(url.origin+'/api/isolated-connector',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({action,...body}),redirect:'error',signal:AbortSignal.timeout(7000)
  });
  if (!response.ok) throw Error('Connector rejected '+action);
  return response.json();
};

async function run(claim) {
  const vm=environment();
  const call=(action,extra={})=>post(action,{run:claim.id,lease:claim.lease,...extra});
  const live=async()=>{
    if ((await call('status')).live!==true || Date.now()>=Date.parse(claim.expires_at))
      throw Error('Session ended');
  };
  let gate;
  try {
    console.log('Preparing',vm.name);
    await vm.provision(live);
    const {machine,transport}=await mailbox(vm.name);
    if (!(await call('ready',{machine:vm.name})).live) throw Error('Revoked before start');
    const take=async stage=>{
      const packet=await transport.take(stage);
      if (packet.source!==transport.source) throw Error('Wrong machine');
      return packet.message;
    };
    gate=await openOwner(transport.source,async()=>{
      // No cached permission. Check the database immediately before every dispatch.
      if ((await call('read')).allowed!==true) throw Error('Dispatch denied');
      const response=await readProject();
      await live();
      return response;
    },{control:false});
    await transport.send('start',{key:gate.key,assistant:true});
    const original=await take('initial');
    const first=await gate.receive(transport.source,original);
    if (first.result!=='allowed') throw Error('Worker request denied');
    await live();
    await transport.send('initial',first);
    if (!isDeepStrictEqual(await take('received'),{received:true,assessment:'active'})) throw Error('Missing receipt');
    console.log('Worker received authorized project metadata');
    let active=(await call('delivered')).live;
    if (active) active=(await call('completed')).live;
    while (active) {
      await wait(1500);
      active=(await call('status')).live;
    }
    // The database already denies every dispatch. Also retire the local capability
    // before notifying the worker. The guest cannot veto or postpone this decision.
    await gate.kill();
    console.log('Access closed');
    await transport.send('received',{revoked:true});
    const batch=await take('retry');
    if (!isDeepStrictEqual(batch.replay,original) ||
        !isDeepStrictEqual(batch.replace,{...original,action:'issue'}) ||
        !isDeepStrictEqual(batch.impersonate,{...original,device:'B'}) ||
        new Set([original.request,batch.queued.request,batch.fresh.request]).size!==3)
      throw Error('Unexpected verification request');
    const decisions={};
    for (const type of ['replay','queued','fresh','replace','impersonate']) {
      const response=await gate.receive(transport.source,batch[type]);
      if (response.result!==(['replace','impersonate'].includes(type)?'refused':'blocked'))
        throw Error('Unexpected decision');
      decisions[type]=response.result;
      await call(type);
    }
    if (![401,403].includes(batch.directStatus)) throw Error('Unverified direct outcome');
    await call('direct'+batch.directStatus);
    const evidence=await gate.finish();
    await writeFile(vm.dir+'/audit.json',JSON.stringify({machine,decisions,
      workerReported:{directStatus:batch.directStatus,root:batch.root===true},...evidence},null,2));
    await transport.send('retry',decisions);
    if (!isDeepStrictEqual(await take('done'),{acknowledged:true})) throw Error('Missing final acknowledgment');
    console.log('All five attempts denied. Worker reported HTTP',batch.directStatus);
  } catch (error) {
    console.error('Environment stopped early.',String(error.message).slice(0,120));
    try { await call('failed'); } catch { console.error('Could not record early stop'); }
    process.exitCode=1;
  } finally {
    gate?.close();
    try { await call('removing'); } catch { console.error('Control service unreachable'); }
    try {
      await vm.cleanup();
      await call('removed');
      console.log('Removal confirmed',vm.name);
    } catch {
      console.error('Check resources for',vm.name);
      await call('attention');
      process.exitCode=1;
    }
  }
}

// Watching never authorizes work. Each machine needs a new owner decision.
const watch=process.argv.includes('--watch');
do {
  const deadline=Date.now()+300000;
  while (true) {
    const claim=await post('claim');
    if (claim.id) { await run(claim); break; }
    if (!watch && Date.now()>deadline) throw Error('No owner approval within five minutes');
    await wait(watch?5000:2500);
  }
} while (watch && !process.exitCode);
