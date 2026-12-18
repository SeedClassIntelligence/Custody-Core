import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import { startScheduler } from '../server/scheduler';
import { saveRestorePoint } from '../server/recovery';
import { decryptFile } from '../server/vault';
import { checkSnapshot, snapshotFile } from '../server/snapshots';
import { verifyDueBackups } from '../server/recovery';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getAdminPool, getDbPool, runMigrations, verifyServerProjectEvents } from '../server/db';
import { forgetInstallationTokens } from '../server/github';
import { assertPoolTargetsTestDb } from './support/safety';
import { startHarness, Harness } from './support/apiHarness';
import { startGitHubStandIn, StandIn } from './support/githubStandIn';

/**
 * Versions and restore (docs/OWNER_HISTORY.md), against a local stand-in for GitHub holding a real git repository:
 * the list reads the default branch, and a restore is a new commit with an earlier version's files, pushed as a fast-forward. Nothing is rewritten.
 */
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
function gl(args: string[], cwd?: string) {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', timeout: 120_000 });
  return { code: r.status ?? 1, out: `${r.stdout}`, err: `${r.stderr}` };
}
const out1 = (args: string[], cwd?: string) => {
  const r = gl(args, cwd);
  expect(r.code, `${args.join(' ')}: ${r.err}`).toBe(0);
  return r.out.trim();
};
const ME = ['-c', 'user.name=Alice Author', '-c', 'user.email=alice@example.com'];
function write(dir: string, file: string, content: string) {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
}
function commitAll(dir: string, message: string) {
  out1(['add', '-A'], dir);
  out1([...ME, 'commit', '--quiet', '-m', message], dir);
  return out1(['rev-parse', 'HEAD'], dir);
}

describe('Versions and restore', () => {
  const db = getDbPool()!;
  const admin = getAdminPool()!;
  let standIn: StandIn;
  let h: Harness;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'custody-history-test-'));
  const savedEnv = { ...process.env };
  const ORG = `org${Date.now()}`;
  const APP = `${ORG}/site`;
  const INSTALLATION = 8000 + Math.floor(Math.random() * 1000);
  let creator: any, other: any;
  let projectId = '', repoId = '';
  let seed = '';
  const v: string[] = [];
  const upstream = () => standIn.upstreamDir(APP);
  const upstreamMain = () => out1(['rev-parse', 'refs/heads/main'], upstream());
  const hist = (who = creator, q = '') => h.api(who, 'GET', `/projects/${projectId}/repositories/${repoId}/history${q}`);
  const restore = (body: unknown, who = creator) => h.api(who, 'POST', `/projects/${projectId}/repositories/${repoId}/restore`, body);
  const events = async (action: string) => (await db.query('SELECT actor_type, actor_id, subject_id, payload FROM event WHERE project_id = $1 AND action = $2 ORDER BY seq', [projectId, action])).rows;

  beforeAll(async () => {
    await assertPoolTargetsTestDb(admin);
    expect((await runMigrations()).success).toBe(true);
    standIn = await startGitHubStandIn();
    Object.assign(process.env, standIn.env, { BACKUP_DIR:path.join(work,'backups'), GATEWAY_DATA_DIR: path.join(work, 'gateway'), APP_URL: '' });
    forgetInstallationTokens();
    standIn.addInstallation(INSTALLATION, ORG, [APP]);
    standIn.createRepo(APP);
    seed = path.join(work, 'seed');
    fs.mkdirSync(seed, { recursive: true });
    out1(['init', '--quiet', '--initial-branch=main'], seed);
    write(seed, 'index.html', '<h1>Welcome</h1>\n');
    write(seed, 'about.html', '<p>About us</p>\n');
    v.push(commitAll(seed, 'First version of the site'));
    write(seed, 'contact.html', '<p>Contact</p>\n');
    v.push(commitAll(seed, 'Add a contact page'));
    fs.rmSync(path.join(seed, 'about.html'));
    write(seed, 'index.html', '<h1>OOPS</h1>\n');
    v.push(commitAll(seed, 'Tidy up'));
    out1(['push', '--quiet', '--force', upstream(), 'main:main'], seed);
    h = await startHarness();
    creator = await h.newCreator('owner');
    other = await h.newCreator('other');
    await db.query(`UPDATE creator SET display_name = 'Olivia Owner' WHERE id = $1`, [creator.id]);
    await db.query(`INSERT INTO github_installation (creator_id, installation_id, account_login, account_type, connected_by_github_login) VALUES ($1, $2, $3, 'Organization', 'octo')`, [creator.id, INSTALLATION, ORG]);
    projectId = (await db.query(`INSERT INTO project (creator_id, name, purpose, status) VALUES ($1, 'Site', 'x', 'active') RETURNING id`, [creator.id])).rows[0].id;
    repoId = (await db.query(`INSERT INTO repository (project_id, github_repo_id, full_name) VALUES ($1, '1', $2) RETURNING id`, [projectId, APP])).rows[0].id;
  }, 180_000);
  afterAll(async () => {
    await h?.stop();
    await standIn?.stop();
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
    forgetInstallationTokens();
    fs.rmSync(work, { recursive: true, force: true });
  });

  it('lists the versions, newest first, in plain words, and says which one is current', async () => {
    const r = await hist();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ branch: 'main', head: v[2], has_more: false, repository: { full_name: APP } });
    expect(r.body.versions.map((x: any) => x.summary)).toEqual(['Tidy up', 'Add a contact page', 'First version of the site']);
    expect(r.body.versions[0]).toMatchObject({ commit: v[2], short: v[2].slice(0, 7), author: 'Alice Author', is_current: true, restored_from: null, session_id: null });
    expect(r.body.versions.filter((x: any) => x.is_current)).toHaveLength(1);
    expect(r.body.in_flight).toEqual({ sessions: 0, doors: 0 });
  });

  it('pages through the versions', async () => {
    const first = await hist(creator, '?limit=2');
    expect(first.body.versions).toHaveLength(2);
    expect(first.body.has_more).toBe(true);
    const next = await hist(creator, '?limit=2&skip=2');
    expect(next.body.versions.map((x: any) => x.commit)).toEqual([v[0]]);
    expect(next.body.has_more).toBe(false);
  });

  it('says what a version changed', async () => {
    const r = await h.api(creator, 'GET', `/projects/${projectId}/repositories/${repoId}/history/${v[2]}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.message).toBe('Tidy up');
    expect(r.body.files).toEqual(expect.arrayContaining([{ change: 'removed', path: 'about.html' }, { change: 'changed', path: 'index.html' }]));
    const first = await h.api(creator, 'GET', `/projects/${projectId}/repositories/${repoId}/history/${v[0]}`);
    expect(first.body.files.map((f: any) => f.change)).toEqual(['added', 'added']);
    expect((await h.api(creator, 'GET', `/projects/${projectId}/repositories/${repoId}/history/nothex`)).status).toBe(400);
    expect((await h.api(creator, 'GET', `/projects/${projectId}/repositories/${repoId}/history/${'1'.repeat(40)}`)).status).toBe(422);
  });

  it('shows nothing to another owner', async () => {
    expect((await hist(other)).status).toBe(404);
    expect((await h.api(other, 'GET', `/projects/${projectId}/repositories/${repoId}/history/${v[0]}`)).status).toBe(404);
    expect((await restore({ commit: v[1], expected_head: v[2] }, other)).status).toBe(404);
    expect(upstreamMain()).toBe(v[2]);
  });

  it('counts the work in flight, so the page can warn before a restore', async () => {
    const door = (await db.query(`INSERT INTO door (project_id, developer_email, job_description, rights_type, status, expires_at) VALUES ($1, 'd@example.com', 'x', 'contribute', 'draft', now() + interval '1 day') RETURNING id`, [projectId])).rows[0].id;
    await db.query(`INSERT INTO door_repository (door_id, repository_id, access) VALUES ($1, $2, 'read')`, [door, repoId]);
    expect((await hist()).body.in_flight.doors).toBe(0); // a draft is not open yet
    await admin.query(`UPDATE door SET status = 'awaiting_signature' WHERE id = $1`, [door]);
    expect((await hist()).body.in_flight.doors).toBe(1);
    await admin.query(`UPDATE door SET status = 'closed', closed_at = now() WHERE id = $1`, [door]);
    expect((await hist()).body.in_flight.doors).toBe(0);
  });

  it('refuses what it should, and changes nothing', async () => {
    const bad = [
      {}, { commit: v[1] }, { expected_head: v[2] }, { commit: 'x', expected_head: v[2] }, { commit: v[1], expected_head: v[2], force: true }, { commit: v[1], expected_head: 'y'.repeat(40) }
    ];
    for (const body of bad) expect((await restore(body)).status, JSON.stringify(body)).toBe(400);
    const stale = await restore({ commit: v[0], expected_head: v[1] });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'head_moved', head: v[2] });
    const same = await restore({ commit: v[2], expected_head: v[2] });
    expect(same.status).toBe(409);
    expect(same.body.code).toBe('already_this_version');
    // A commit that exists in the repository but is not on the main line (it lives on another branch).
    out1(['checkout', '--quiet', '-b', 'side', v[0]], seed);
    write(seed, 'side.html', 'side\n');
    const sideCommit = commitAll(seed, 'Experiment');
    out1(['push', '--quiet', '--force', upstream(), 'side:side'], seed);
    out1(['checkout', '--quiet', 'main'], seed);
    const off = await restore({ commit: sideCommit, expected_head: v[2] });
    expect(off.status).toBe(422);
    expect(off.body.code).toBe('not_a_version');
    expect(upstreamMain()).toBe(v[2]);
    expect(await events('repository.restored')).toHaveLength(0);
  });

  let restoredHead = '';
  it('brings an earlier version back as a new commit, keeping every version in the history', async () => {
    const r = await restore({ commit: v[1], expected_head: v[2] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    restoredHead = r.body.head;
    expect(r.body).toMatchObject({ previous_head: v[2], restored: { commit: v[1], summary: 'Add a contact page' } });
    expect(upstreamMain()).toBe(restoredHead);
    // A fast-forward: the old head is the parent, nothing was rewritten, and the files are exactly those of the chosen version.
    expect(out1(['rev-parse', `${restoredHead}^`], upstream())).toBe(v[2]);
    expect(out1(['rev-parse', `${restoredHead}^{tree}`], upstream())).toBe(out1(['rev-parse', `${v[1]}^{tree}`], upstream()));
    for (const c of v) expect(gl(['merge-base', '--is-ancestor', c, restoredHead], upstream()).code).toBe(0);
    const msg = out1(['log', '-1', '--format=%B', restoredHead], upstream());
    expect(msg).toContain(`Restore version ${v[1].slice(0, 7)}`);
    expect(msg).toContain(`Custody-Restored-From: ${v[1]}`);
    expect(out1(['log', '-1', '--format=%an <%ae>|%cn', restoredHead], upstream())).toBe('Olivia Owner <noreply@custody-core.invalid>|Custody Core');
    const ev = await events('repository.restored');
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ actor_type: 'creator', actor_id: creator.id, subject_id: repoId });
    expect(ev[0].payload).toMatchObject({ repository: APP, branch: 'main', restored_commit: v[1], previous_head: v[2], new_head: restoredHead });
    expect((await verifyServerProjectEvents(projectId)).isValid).toBe(true);
  });

  it('shows the restore in the list, as a restore of that version', async () => {
    const r = await hist();
    expect(r.body.head).toBe(restoredHead);
    expect(r.body.versions[0]).toMatchObject({ commit: restoredHead, is_current: true, restored_from: v[1], author: 'Olivia Owner' });
    expect(r.body.versions[0].summary).toBe(`Restore version ${v[1].slice(0, 7)}`);
    expect(r.body.versions).toHaveLength(4);
    expect(r.body.versions.map((x: any) => x.commit)).toEqual([restoredHead, ...[...v].reverse()]);
  });

  it('can be undone the same way: the mistaken version is still there to bring back', async () => {
    const r = await restore({ commit: v[2], expected_head: restoredHead });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(out1(['rev-parse', `${r.body.head}^{tree}`], upstream())).toBe(out1(['rev-parse', `${v[2]}^{tree}`], upstream()));
    expect((await restore({ commit: v[2], expected_head: restoredHead })).body.code).toBe('head_moved');
  });

  it('lets only one of two simultaneous restores through', async () => {
    const head = (await hist()).body.head;
    const results = await Promise.all([restore({ commit: v[0], expected_head: head }), restore({ commit: v[1], expected_head: head })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(['head_moved', 'push_refused']).toContain(results.find((r) => r.status === 409)!.body.code);
    expect(out1(['rev-list', '--count', `${head}..main`], upstream())).toBe('1');
  });

  it('recovers just one file, verifies an owner copy, repairs loss and clones offline',async()=>{
    const head=upstreamMain();
    const before=out1(['show',head+':index.html'],upstream());
    const commit=before.includes('OOPS')?v[0]:v[2];
    const req={commit,expected_head:head,path:'index.html'};
    for(const name of ['../index.html','', '/index.html','a\\b','no-such-file','*.html']) {
      expect([400,422]).toContain((await restore({...req,path:name})).status);
    }
    expect((await restore(req,other)).status).toBe(404);
    expect(upstreamMain()).toBe(head);
    const root=path.join(work,'owner');
    process.env.OWNER_BACKUP_DIR=root;
    process.env.OWNER_BACKUP_CREATOR_ID=other.id;
    const response=await restore(req);
    expect(response.status,JSON.stringify(response.body)).toBe(200);
    const after=upstreamMain();
    expect(out1(['diff','--name-only',head,after],upstream())).toBe('index.html');
    const value=out1(['show',after+':index.html'],upstream());
    expect(value).toBe(out1(['show',commit+':index.html'],upstream()));
    const snap=(await db.query("SELECT * FROM mirror_snapshot WHERE repository_id=$1 AND trigger='before_restore' ORDER BY created_at DESC LIMIT 1",[repoId])).rows[0];
    expect(snap.commit_sha).toBe(head);
    const file=snapshotFile(snap.storage_uri)!;
    const copy=path.join(root,snap.id+'.bundle.locked');
    const health=async()=> (await db.query('SELECT * FROM backup_health WHERE snapshot_id=$1',[snap.id])).rows[0];
    await verifyDueBackups(db,snap.id);
    expect((await health()).owner_state).toBe('unconfigured');
    process.env.OWNER_BACKUP_CREATOR_ID=creator.id;
    await verifyDueBackups(db,snap.id);
    expect((await health()).owner_state).toBe('unavailable');
    expect(fs.existsSync(root)).toBe(false);
    fs.mkdirSync(root);
    await db.query("UPDATE backup_health SET next_check=now() WHERE snapshot_id=$1",[snap.id]);
    while(await verifyDueBackups(db)) { /* drain due batches */ }
    expect(await health()).toMatchObject({primary_state:'verified',owner_state:'verified'});
    expect(fs.existsSync(copy)).toBe(true);
    fs.unlinkSync(file);
    const bundle=path.join(work,'offline.bundle');
    expect((await decryptFile(copy,bundle)).sha256).toBe(snap.sha256);
    const offline=path.join(work,'offline');
    out1(['clone','--quiet',bundle,offline]);
    expect(out1(['rev-parse','HEAD'],offline)).toBe(head);
    expect(out1(['show','HEAD:index.html'],offline)).toBe(before);
    await verifyDueBackups(db,snap.id);
    expect((await health()).primary_state).toBe('repaired');
    expect((await checkSnapshot(snap)).ok).toBe(true);
    fs.writeFileSync(file,'corrupted');
    const checked=await h.api(creator,'POST','/projects/'+projectId+'/snapshots/'+snap.id+'/verify',{});
    expect(checked.status,JSON.stringify(checked.body)).toBe(200);
    const list=await h.api(creator,'GET','/projects/'+projectId+'/snapshots');
    expect(list.body.snapshots[0]).toMatchObject({primary_state:'repaired',owner_state:'verified'});
    fs.writeFileSync(copy,'damaged');
    await verifyDueBackups(db,snap.id);
    expect(await health()).toMatchObject({owner_state:'damaged',primary_state:'verified'});
    expect(fs.readFileSync(copy,'utf8')).toBe('damaged');
    expect((await verifyServerProjectEvents(projectId)).isValid).toBe(true);
    console.info('Single-file recovery proof',JSON.stringify({head,after,before,value,changed:'index.html',offlineHead:head,sha256:snap.sha256}));
  });

  it('checks a pending restore point at scheduler startup and delivers the right downloads only to its owner',async()=>{
    const sha=upstreamMain();
    const id=await saveRestorePoint(db,{project_id:projectId,repository_id:repoId,creator_id:creator.id,full_name:APP},upstream(),sha,'before_restore');
    const {firstRun,stop}=startScheduler();
    try {
      await firstRun;
      let state='';
      for(let i=0;i<150 && !state;i++) {
        state=(await db.query('SELECT primary_state FROM backup_health WHERE snapshot_id=$1',[id])).rows[0]?.primary_state;
        if(!state) await new Promise(resolve=>setTimeout(resolve,100));
      }
      expect(state).toBe('verified');
    } finally {stop();}
    const url=h.base+'/api/v1/projects/'+projectId+'/snapshots/'+id+'/bundle';
    const download=(who:any,locked=false)=>fetch(url+(locked?'?encrypted=1':''),{headers:{'x-test-creator':who.id}});
    expect((await download(other,true)).status).toBe(404);
    const locked=await download(creator,true);
    expect(locked.status).toBe(200);
    expect(Buffer.from(await locked.arrayBuffer()).subarray(0,8).toString()).toBe('CCVAULT1');
    const plain=await download(creator);
    expect(plain.status).toBe(200);
    const bundle=path.join(work,'downloaded.bundle');
    fs.writeFileSync(bundle,Buffer.from(await plain.arrayBuffer()));
    expect(out1(['bundle','list-heads',bundle,'HEAD'],upstream())).toBe(sha+' HEAD');
  });

  it('blocks a restore if a verified safety copy cannot be made',async()=>{
    const head=upstreamMain();
    const old=process.env.BACKUP_DIR;
    process.env.BACKUP_DIR=path.join(seed,'index.html');
    try {
      const req={commit:v.find(x=>out1(['rev-parse',x+'^{tree}'],upstream())!==out1(['rev-parse',head+'^{tree}'],upstream())),expected_head:head};
      const result=await restore(req);
      expect(result.body.code).toBe('backup_failed');
      expect(upstreamMain()).toBe(head);
    } finally { if(old) process.env.BACKUP_DIR=old; else delete process.env.BACKUP_DIR; }
  });
});
