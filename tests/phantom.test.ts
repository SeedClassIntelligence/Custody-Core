import {describe, expect, it} from 'vitest';
import {Gate, startRun, checkBoundary} from '../scripts/phantom/run.mjs';

describe('Phantom Key demonstration', () => {
  it('kills while renewal waits, rejects both attempts and leaves the other computer working',async()=>{
    const run=await startRun();
    try {
      expect(run.initial.events.map(e=>e.outcome)).toEqual(['allowed','allowed','pending']);
      const r=await run.finish(true);
      expect(r.events.map(e=>e.outcome)).toEqual(['allowed','allowed','pending','revoked','renewed','blocked','blocked','allowed']);
      expect(r.arrivals.map(a=>a.account)).toEqual(['Studio','Business','Business']);
      expect(r.proof).toEqual({keys:3,gateHits:0,promptHits:0,reportHits:0,detectorOK:true});
      expect(JSON.stringify(r)).not.toMatch(/fake-provider-|private-demo-/);
      const commands=r.wire.filter(w=>w.toCustody).map(w=>JSON.parse(w.toCustody));
      expect(commands.map(c=>c.action)).toEqual(['issue','issue','check','check','check','kill','check','check','check','inspect']);
      for(const c of commands) expect(Object.keys(c).filter(k=>!['action','account','device','request','grant'].includes(k))).toEqual([]);
      const state=JSON.parse(r.wire.at(-1)!.fromCustody);
      expect(state.audit.filter((e:{result:string})=>e.result==='blocked')).toHaveLength(2);
      expect(state.grants.map((g:{revoked:boolean})=>g.revoked)).toEqual([true,false]);
      await expect(run.finish(false)).rejects.toThrow('already ended');
    } finally { run.close(); }
  });
  it('control run uses the new key when the owner leaves access on',async()=>{
    const run=await startRun();
    try {
      const r=await run.finish(false);
      expect(r.events.map(e=>e.outcome).slice(-4)).toEqual(['renewed','allowed','allowed','allowed']);
      expect(r.arrivals.map(a=>a.account)).toEqual(['Studio','Business','Studio','Studio','Business']);
      expect(r.arrivals.every(a=>a.accepted)).toBe(true);
    } finally {run.close();}
  });
  it('detects a synthetic credential even inside a nested audit entry',()=>{
    expect(checkBoundary([{body:JSON.stringify({audit:['oops-canary']})}],['canary','other'])).toBe(1);
  });
  it('rejects copied grants, switching accounts and duplicate request IDs',async()=>{
    const gate=new Gate();
    try {
      const binding={device:'Laptop',account:'Studio'};
      const {grant}=await gate.send({...binding,action:'issue'});
      const req={...binding,grant,action:'check',request:'first'};
      expect((await gate.send({...req,device:'Desktop',account:'Business'})).result).toBe('wrong device');
      expect((await gate.send({...req,account:'Business'})).result).toBe('wrong account');
      expect((await gate.send(req)).result).toBe('allowed');
      expect((await gate.send(req)).result).toBe('replay');
    } finally {gate.close();}
  });
});
