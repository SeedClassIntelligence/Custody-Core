import type pg from 'pg';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { git } from './gateway/mirror';
import { insertEvent } from './db';
import { backupDir, checkSnapshot, sha256File, type SnapshotRow } from './snapshots';
import { encryptFile, plaintextDigest } from './vault';

type Target = { project_id:string; repository_id:string; full_name:string; creator_id:string };

// Keep only the affected tip and its history. Never bundle unrelated session refs.
export async function saveRestorePoint(pool:pg.Pool, target:Target, dir:string, sha:string, reason:string) {
  if(!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid restore point');
  const id=randomUUID();
  const ref='refs/heads/recovery';
  const relative=target.project_id+'/'+id+'.bundle';
  const dest=path.join(backupDir(),relative);
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'custody-point-'));
  const bundle=path.join(tmp,'point.bundle');
  try {
    const run=async(args:string[])=>{
      const result=await git(args,{cwd:tmp});
      if(result.code) throw new Error('Could not build a restore point');
    };
    await run(['init','--bare','--quiet','--initial-branch=recovery']);
    await run(['fetch','--no-tags','--quiet',dir,sha+':'+ref]);
    await run(['bundle','create',bundle,'HEAD',ref]);
    await run(['bundle','verify',bundle]);
    await fs.mkdir(path.dirname(dest),{recursive:true,mode:0o700});
    const digest=await sha256File(bundle);
    await encryptFile(bundle,dest+'.partial');
    const check=await plaintextDigest(dest+'.partial');
    if(!check.encrypted || check.sha256!==digest) throw new Error('Restore point did not verify');
    await fs.rename(dest+'.partial',dest);
    const c=await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`INSERT INTO mirror_snapshot(id,repository_id,commit_sha,storage_uri,sha256,size_bytes,trigger,refs)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [id,target.repository_id,sha,'backup-dir:'+relative,digest,check.bytes,reason,{[ref]:sha}]);
      await insertEvent({project_id:target.project_id,actor_type:'system',actor_id:'recovery',action:'mirror.written',
        subject_type:'snapshot',subject_id:id,payload:{repository:target.full_name,commit:sha,trigger:reason,sha256:digest}},c);
      await c.query('COMMIT');
    } catch(err) { await c.query('ROLLBACK'); throw err; }
    finally { c.release(); }
    return id;
  } finally {
    await fs.rm(dest+'.partial',{force:true});
    await fs.rm(tmp,{recursive:true,force:true});
  }
}

async function valid(file:string, row:SnapshotRow) {
  const stat=await fs.lstat(file);
  if(!stat.isFile() || stat.isSymbolicLink()) return false;
  const d=await plaintextDigest(file);
  return d.encrypted && d.sha256===row.sha256 && d.bytes===Number(row.size_bytes);
}

async function copyChecked(src:string, dest:string, row:SnapshotRow, repair=false) {
  const tmp=dest+'.'+randomUUID()+'.partial';
  try {
    await fs.copyFile(src,tmp,fs.constants.COPYFILE_EXCL);
    if(!await valid(tmp,row)) throw new Error('Copy failed verification');
    if(repair) {
      // Retain the original for investigation. A crash here leaves a recoverable missing file.
      try { await fs.rename(dest,dest+'.'+randomUUID()+'.damaged'); }
      catch(err:any) { if(err.code!=='ENOENT') throw err; }
      await fs.rename(tmp,dest);
    } else {
      // Atomic publish without replacing another copy.
      await fs.link(tmp,dest);
    }
  } finally { await fs.rm(tmp,{force:true}); }
}

type Receipt=SnapshotRow & {project_id:string;creator_id:string;primary_state?:string;owner_state?:string};
async function examine(row:Receipt) {
  const primary=await checkSnapshot(row);
  let state:string=primary.ok?'verified':primary.problem;
  const root=process.env.OWNER_BACKUP_DIR;
  if(!root || process.env.OWNER_BACKUP_CREATOR_ID!==row.creator_id) return {state,owner:'unconfigured'};
  let owner='unavailable';
  try {
    // Never create an absent mount, follow an owner-supplied file link or accept a client path.
    if(!path.isAbsolute(root) || !(await fs.lstat(root)).isDirectory()) return {state,owner};
    const server=path.resolve(backupDir());
    const relative=row.storage_uri.slice('backup-dir:'.length);
    const local=path.resolve(server,relative);
    if(!/^backup-dir:[a-zA-Z0-9_./-]+\.bundle$/.test(row.storage_uri) || !local.startsWith(server+path.sep)) return {state,owner};
    if(await fs.realpath(root)===await fs.realpath(server).catch(()=>server)) return {state,owner};
    const external=path.join(root,row.id+'.bundle.locked');
    try {
      owner=await valid(external,row)?'verified':'damaged';
    } catch(err:any) {
      if(err.code==='ENOENT' && primary.ok && primary.encrypted) {
        await copyChecked(local,external,row);
        owner='verified';
      } else if(err.code!=='ENOENT') owner='damaged';
    }
    if(!primary.ok && owner==='verified') {
      await fs.mkdir(path.dirname(local),{recursive:true,mode:0o700});
      await copyChecked(external,local,row,true);
      if((await checkSnapshot(row)).ok) state='repaired';
    }
  } catch { /* Keep the failure visible and retry when storage returns. */ }
  return {state,owner};
}

// Commit the health and event together. A stopped worker leaves the item due.
// Only one server can process a receipt at a time.
export async function verifyDueBackups(pool:pg.Pool, specific?:string) {
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    const {rows}=await c.query<Receipt>(`SELECT s.id,s.storage_uri,s.sha256,s.size_bytes,p.id AS project_id,p.creator_id,h.primary_state,h.owner_state
      FROM mirror_snapshot s JOIN repository r ON r.id=s.repository_id JOIN project p ON p.id=r.project_id
      LEFT JOIN backup_health h ON h.snapshot_id=s.id
      WHERE s.storage_uri IS NOT NULL AND (CASE WHEN $1::uuid IS NULL THEN h.next_check IS NULL OR h.next_check<=now() ELSE s.id=$1 END)
      ORDER BY COALESCE(h.next_check,s.created_at),s.id LIMIT 3 FOR UPDATE OF s SKIP LOCKED`,[specific??null]);
    for(const row of rows) {
      const {state,owner}=await examine(row);
      const good=state==='verified'||state==='repaired';
      const retry=!good || owner==='damaged' || owner==='unavailable';
      await c.query(`INSERT INTO backup_health(snapshot_id,checked_at,primary_state,owner_state,next_check)
        VALUES ($1,now(),$2,$3,now()+$4::interval) ON CONFLICT(snapshot_id) DO UPDATE SET
        checked_at=now(),primary_state=$2,owner_state=$3,next_check=EXCLUDED.next_check`,
        [row.id,state,owner,retry?'5 minutes':'24 hours']);
      if(state!==row.primary_state || owner!==row.owner_state || state==='repaired') {
        await insertEvent({project_id:row.project_id,actor_type:'system',actor_id:'recovery',
          action:state==='repaired'?'mirror.repaired':retry?'mirror.attention':'mirror.verified',
          subject_type:'snapshot',subject_id:row.id,payload:{snapshot_id:row.id,primary:state,owner,sha256:row.sha256}},c);
      }
    }
    await c.query('COMMIT');
    return rows.length;
  } catch(err) { await c.query('ROLLBACK'); throw err; }
  finally { c.release(); }
}
