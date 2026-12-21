import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openOwner} from './isolated.mjs';

const data = {project:'custody-core',number:'861403734799',state:'ACTIVE'};
const message = key => ({key,action:'read',request:randomUUID()});
test('a copied handle, new requests and control actions cannot restore a killed grant',async t=>{
  let calls = 0;
  const owner = await openOwner('vm',async()=>{calls++; return {...data, extra:'private marker'};});
  t.after(owner.close);
  const original = message(owner.key);
  const queued = message(owner.key);
  assert.equal((await owner.receive('other',original)).result,'refused');
  for (const edit of [{action:'issue'},{action:'kill'},{action:'inspect'},{device:'B'},
    {project:'other'},{operation:'write'},{key:randomUUID()},{request:['bad']}])
    assert.equal((await owner.receive('vm',{...original,...edit})).result,'refused');
  assert.equal(calls,0);
  assert.deepEqual(await owner.receive('vm',original),{...data,result:'allowed'});
  assert.equal((await owner.receive('vm',original)).result,'replay');
  await owner.kill();
  for (const input of [original, queued, message(owner.key)])
    assert.equal((await owner.receive('vm',input)).result,'blocked');
  assert.equal(calls,1);
  const report = await owner.finish();
  assert.equal(calls,2);
  assert.equal(report.audit.filter(e=>e.result==='blocked').length,3);
  assert.doesNotMatch(JSON.stringify(report),/private marker|pilot-/);
  assert.ok(!JSON.stringify(report.inputs).includes(data.number));
  await assert.rejects(owner.receive('vm',message(owner.key)),/unavailable/);
});
test('kill freezes dispatch and suppresses the result of a read already in flight',async t=>{
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const owner = await openOwner('vm',()=>{entered.resolve(); return release.promise;});
  t.after(owner.close);
  const flight = owner.receive('vm',message(owner.key));
  await entered.promise;
  const killed = owner.kill();
  const retry = owner.receive('vm',message(owner.key));
  release.resolve(data);
  await killed;
  assert.deepEqual(await flight,{result:'blocked'});
  assert.deepEqual(await retry,{result:'blocked'});
});
test('failure destroys both grants and never falls back to direct access',async t=>{
  const owner = await openOwner('vm',async()=>{throw Error('offline');});
  t.after(owner.close);
  await assert.rejects(owner.receive('vm',message(owner.key)),/offline/);
  await assert.rejects(owner.receive('vm',message(owner.key)),/unavailable/);
});
