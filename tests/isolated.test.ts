import {describe,it,expect,afterAll,beforeAll} from 'vitest';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {getDbPool,runMigrations} from '../server/db';
import {startHarness,type Harness} from './support/apiHarness';
import {assertPoolTargetsTestDb} from './support/safety';

describe('isolated owner controls',()=>{
  const token=randomBytes(32).toString('hex');
  let h:Harness, owner:any, other:any, path:string;
  const db=getDbPool()!;
  beforeAll(async()=>{
    await assertPoolTargetsTestDb(db);
    expect((await runMigrations()).success).toBe(true);
    h=await startHarness();
    owner=await h.newCreator('isolated');
    other=await h.newCreator('other');
    const project=(await db.query("INSERT INTO project(creator_id,name,purpose) VALUES ($1,'First','demo') RETURNING id",[owner.id])).rows[0].id;
    Object.assign(process.env,{PHANTOM_PROJECT_ID:project,PHANTOM_OWNER_ID:owner.id,
      PHANTOM_CONNECTOR_SHA256:createHash('sha256').update(token).digest('hex')});
    path='/projects/'+project+'/isolated';
  });
  afterAll(async()=>{
    await h?.stop();
    for(const k of ['PHANTOM_PROJECT_ID','PHANTOM_OWNER_ID','PHANTOM_CONNECTOR_SHA256']) delete process.env[k];
  });
  const call=async(action:string,data:object={},credential=token)=>{
    const res=await fetch(h.base+'/api/isolated-connector',{method:'POST',headers:{Authorization:'Bearer '+credential,
      'Content-Type':'application/json'},body:JSON.stringify({...data,action})});
    return {status:res.status,...await res.json().catch(()=>({})) as any};
  };
  const start=()=>h.api(owner,'POST',path,{confirm:'private-google-read'});
  it('isolates tenants, rejects duplicate claims, and cannot revive a killed machine',async()=>{
    expect((await h.api(other,'GET',path)).status).not.toBe(200);
    expect((await call('claim',{},'wrong')).status).toBe(401);
    expect((await h.api(owner,'POST',path)).status).toBe(400);
    const started=await start();
    expect(started.status).toBe(200);
    expect((await start()).status).toBe(409);
    const {id:run,lease}=await call('claim');
    expect(run).toBe(started.body.environment.id);
    expect((await call('claim')).id).toBeUndefined();
    expect((await call('status',{run,lease:'fake'})).status).toBe(403);
    const bound={run,lease};
    expect((await call('read',bound)).status).toBe(409);
    expect((await call('ready',{...bound,machine:'cc-phantom-123456789abc'})).live).toBe(true);
    expect((await call('read',bound)).allowed).toBe(true);
    const kill=path+'/'+run+'/kill';
    expect((await h.api(other,'POST',kill)).status).not.toBe(200);
    expect((await h.api(owner,'POST',kill)).status).toBe(200);
    expect((await call('read',bound)).allowed).toBe(false);
    expect((await call('delivered',bound)).live).toBe(false);
    expect((await call('ready',{...bound,machine:'cc-phantom-123456789abc'})).status).toBe(409);
    await expect(db.query('UPDATE isolated_environment SET revoked_at=NULL WHERE id=$1',[run])).rejects.toThrow(/reactivation|reassign/);
    const state=(await h.api(owner,'GET',path)).body.environment;
    expect(state.revoked_at).toBeTruthy();
    expect(state.events.map((e:any)=>e.name)).toContain('blocked');
    expect(JSON.stringify(state)).not.toContain(lease);
    expect((await call('removed',bound)).live).toBe(false);
    expect((await start()).status).toBe(200);
    await h.api(owner,'POST',kill);
    const current=(await h.api(owner,'GET',path)).body.environment;
    expect(current.revoked_at).toBeNull();
    expect((await h.api(owner,'POST',path+'/'+current.id+'/kill')).body.environment.phase).toBe('removed');
    expect((await call('claim')).id).toBeUndefined();
    expect((await h.api(owner,'POST',path+'/'+randomUUID()+'/kill')).status).toBe(404);
  });
  it('expires a permission during a read without any browser polling',async()=>{
    const startResult=await start();
    expect(startResult.status).toBe(200);
    const {id:run,lease}=await call('claim');
    const bound={run,lease};
    expect((await call('ready',{...bound,machine:'cc-phantom-001122334455'})).live).toBe(true);
    expect((await call('read',bound)).allowed).toBe(true);
    await db.query("UPDATE isolated_environment SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[run]);
    expect((await call('status',bound)).live).toBe(false);
    expect((await call('read',bound)).allowed).toBe(false);
    const state=(await h.api(owner,'GET',path)).body.environment;
    expect(state.events.map((e:any)=>e.name)).toContain('expired');
    expect((await call('removed',bound)).live).toBe(false);
  });
});
