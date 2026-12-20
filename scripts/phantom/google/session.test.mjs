import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exercise } from './session.mjs';
import { parseGoogleResult } from './owner.mjs';
import { Gate } from '../run.mjs';

test('two independent grants and two actual dispatches, even with queued and retried requests', async () => {
  let calls = 0;
  const marker = randomUUID();
  const report = await exercise(async () => {
    calls++;
    return parseGoogleResult(JSON.stringify({projectId:'custody-core',projectNumber:'123456789',
      lifecycleState:'ACTIVE',labels:{private:marker}}));
  });
  assert.equal(calls,2);
  assert.deepEqual(report.events.map(e=>e.result),['allowed','revoked','blocked','blocked','allowed','revoked']);
  assert.deepEqual(report.events.map(e=>e.googleCall),[1,null,null,null,2,null]);
  assert.ok(!JSON.stringify(report).includes(marker));
  assert.ok(!JSON.stringify(report.transcript).includes('123456789'));
  assert.ok(!JSON.stringify(report).includes('pilot-'));
  assert.equal(report.boundary.googleConfigReadable,false);
  assert.equal(report.boundary.canLaunchProcesses,false);
});

test('unexpected or invalid project response fails closed without reflecting the body',()=>{
  for(const input of ['private-marker','{"projectId":"elsewhere","projectNumber":"123456789","lifecycleState":"ACTIVE"}',
    '{"projectId":"custody-core","projectNumber":"private-marker","lifecycleState":"ACTIVE"}'])
    assert.throws(()=>parseGoogleResult(input), /Unexpected Google/);
});

test('the policy process refuses other operations, projects, and reissuing a killed grant', async()=>{
  const g=new Gate('google-project-read');
  try {
    const req={action:'issue',device:'A',account:'google-project',project:'custody-core',operation:'resourcemanager.projects.get'};
    assert.equal((await g.send({...req,project:'other'})).result,'outside scope');
    assert.equal((await g.send({...req,operation:'write'})).result,'outside scope');
    const {grant}=await g.send(req);
    assert.equal((await g.send({...req,action:'check',device:'B',grant,request:randomUUID()})).result,'wrong device');
    assert.equal((await g.send({...req,action:'kill',grant})).result,'revoked');
    assert.equal((await g.send(req)).result,'already issued');
  } finally {g.close();}
});

test('a failed provider read cannot generate a success receipt',async()=>{
  await assert.rejects(exercise(async()=>{throw Error('test unavailable')}),/test unavailable/);
});
