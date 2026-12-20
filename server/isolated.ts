import express from 'express';
import {createHash, randomBytes, timingSafeEqual} from 'node:crypto';
import type pg from 'pg';
import {creatorOf} from './auth';
import {getDbPool} from './db';

const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const hash = (s:string) => createHash('sha256').update(s).digest('hex');
function matches(secret:unknown, digest:string) {
  return typeof secret==='string' && /^[0-9a-f]{64}$/.test(secret) && /^[0-9a-f]{64}$/.test(digest)
    && timingSafeEqual(Buffer.from(hash(secret),'hex'), Buffer.from(digest,'hex'));
}

class Invalid extends Error { constructor(public status:number) { super(); } }
const visible = 'id,phase,machine,created_at,expires_at,revoked_at,events';
const configured = () => id.test(process.env.PHANTOM_PROJECT_ID??'') && id.test(process.env.PHANTOM_OWNER_ID??'')
  && /^[a-f0-9]{64}$/.test(process.env.PHANTOM_CONNECTOR_SHA256??'');
const eventSQL = (param:string) => `events || jsonb_build_array(jsonb_build_object('name',${param}::text,'at',clock_timestamp()))`;

async function tx(res:express.Response, work:(db:pg.PoolClient)=>Promise<unknown>) {
  res.set('Cache-Control','no-store');
  let db:pg.PoolClient|undefined;
  try {
    db=await getDbPool()?.connect();
    if (!db) throw new Invalid(503);
    await db.query('BEGIN');
    const data=await work(db);
    await db.query('COMMIT');
    res.json(data);
  } catch (err) {
    await db?.query('ROLLBACK').catch(()=>{});
    const status=err instanceof Invalid ? err.status : 503;
    if (status===503) console.error('[isolated] transaction failed');
    res.status(status).json({error:status===409?'The environment changed. Refresh its status.':'Unable to confirm the environment.'});
  } finally { db?.release(); }
}

// Serialize grant, claim, dispatch and revocation per project across app replicas.
async function lock(db:pg.PoolClient, project:string, owner:string) {
  const p=await db.query('SELECT status FROM project WHERE id=$1 AND creator_id=$2 FOR UPDATE',[project,owner]);
  if (!p.rowCount) throw new Invalid(404);
  const active=p.rows[0].status==='active';
  await db.query(`UPDATE isolated_environment SET revoked_at=clock_timestamp(),
    phase=CASE WHEN phase='queued' THEN 'removed' ELSE phase END,events=${eventSQL("'expired'")}
    WHERE project_id=$1 AND revoked_at IS NULL AND (NOT $2::boolean OR expires_at<=clock_timestamp()
    OR (phase='queued' AND created_at<clock_timestamp()-interval '60 seconds'))`,[project,active]);
  return active;
}
export const isolatedRouter=express.Router({mergeParams:true});
isolatedRouter.use((req,res,next)=>{
  if (creatorOf(res)?.role!=='owner') return res.sendStatus(403);
  next();
});
function owner(action:'get'|'start'|'kill'): express.RequestHandler {
  return (req,res)=>tx(res,async db=>{
    const project=String(req.params.id);
    const who=creatorOf(res);
    if (!id.test(project)) throw new Invalid(404);
    const enabled=configured() && project===process.env.PHANTOM_PROJECT_ID && who.id===process.env.PHANTOM_OWNER_ID;
    if (!enabled && action==='start') throw new Invalid(403);
    const active=await lock(db,project,who.id);
    const params=[project,who.id];
    if (action==='start') {
      if (!active || req.body?.confirm!=='private-google-read') throw new Invalid(400);
      if ((await db.query(`SELECT 1 FROM isolated_environment WHERE project_id=$1 AND
        (revoked_at IS NULL OR (phase<>'removed' AND created_at>clock_timestamp()-interval '20 minutes'))`,[project])).rowCount)
        throw new Invalid(409);
      await db.query(`INSERT INTO isolated_environment(project_id,creator_id,events)
        VALUES ($1,$2,jsonb_build_array(jsonb_build_object('name','requested','at',clock_timestamp())))`,params);
    }
    if (action==='kill') {
      const run=String(req.params.run);
      if (!id.test(run)) throw new Invalid(404);
      const stop=await db.query(`UPDATE isolated_environment SET
        events=CASE WHEN revoked_at IS NULL THEN ${eventSQL("'killed'")} ELSE events END,
        phase=CASE WHEN phase='queued' THEN 'removed' ELSE phase END,
        revoked_at=coalesce(revoked_at,clock_timestamp()) WHERE project_id=$1 AND creator_id=$2 AND id=$3`,[...params,run]);
      if (!stop.rowCount) throw new Invalid(404);
    }
    const row=(await db.query(`SELECT ${visible} FROM isolated_environment WHERE project_id=$1 AND creator_id=$2
      ORDER BY created_at DESC LIMIT 1`,params)).rows[0];
    if (action!=='get') await db.query("SELECT append_account_event($1,'creator',$2,$3,$4::jsonb)",
      [who.userId,who.id,'isolated.'+action,JSON.stringify({project_id:project,environment_id:action==='kill'?req.params.run:row.id})]);
    return {enabled:enabled&&active,environment:row??null};
  });
}
isolatedRouter.get('/',owner('get'));
isolatedRouter.post('/',owner('start'));
isolatedRouter.post('/:run/kill',owner('kill'));

// Outbound-only trusted connector. It cannot start sessions, renew, select a project or override a kill.
// No provider credentials, arbitrary messages or raw worker responses are accepted.
export const isolatedConnector:express.RequestHandler=(req,res)=>{
  const key=/^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization')??'')?.[1];
  if (!configured() || !matches(key,process.env.PHANTOM_CONNECTOR_SHA256!)) return res.sendStatus(401);
  const {action,run,lease,machine}=req.body??{};
  return tx(res,async db=>{
    const project=process.env.PHANTOM_PROJECT_ID!, who=process.env.PHANTOM_OWNER_ID!;
    await lock(db,project,who);
    if (action==='claim') {
      const token=randomBytes(32).toString('hex');
      const row=(await db.query(`UPDATE isolated_environment SET phase='starting',lease_hash=$3,
        claimed_at=clock_timestamp(),events=${eventSQL("'claimed'")} WHERE project_id=$1 AND creator_id=$2
        AND phase='queued' AND revoked_at IS NULL RETURNING id,expires_at`,[project,who,hash(token)])).rows[0];
      return row?{...row,lease:token}:{};
    }
    if (typeof run!=='string'||!id.test(run)) throw new Invalid(400);
    const row=(await db.query(`SELECT * FROM isolated_environment WHERE id=$1 AND project_id=$2 AND creator_id=$3 FOR UPDATE`,[run,project,who])).rows[0];
    if (!row || !matches(lease,row.lease_hash??'')) throw new Invalid(403);
    const live=!row.revoked_at && ['starting','running'].includes(row.phase);
    if (action==='status') return {live};
    if (row.phase==='removed') throw new Invalid(409);
    let phase=row.phase, event:string, name=row.machine;
    if (action==='ready' && row.phase==='starting' && live && typeof machine==='string' && /^cc-phantom-[a-f0-9]{12}$/.test(machine)) {
      phase='running'; name=machine; event='isolated';
    } else if (action==='read' && row.phase==='running') {
      event=live?'authorized':'blocked';
    } else if ((action==='delivered' || action==='completed') && row.phase==='running') {
      event=live?action:'withheld';
    } else if (action==='removing' || action==='attention' || action==='removed') {
      phase=event=action;
    } else if (action==='failed') {
      phase='removing'; event='failed';
    } else if (!live && ['replay','queued','fresh','replace','impersonate','direct401','direct403'].includes(action)) {
      event=action;
    } else throw new Invalid(409);
    const terminal=['removing','removed','attention'].includes(phase);
    await db.query(`UPDATE isolated_environment SET phase=$2,machine=$3,events=${eventSQL('$4')},
      revoked_at=CASE WHEN $5 THEN coalesce(revoked_at,clock_timestamp()) ELSE revoked_at END WHERE id=$1`,
      [run,phase,name,event,terminal]);
    return {live:live&&!terminal,allowed:live&&action==='read'};
  });
};
