import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { githubApi, GitHubError, installationToken, gitAuthHeader, upstreamGitUrl } from './github';
import { saveRestorePoint } from './recovery';
import { git } from './gateway/mirror';
import { insertEvent } from './db';

export class HomeError extends Error {
  constructor(message: string, readonly status = 409, readonly code = 'review_unavailable') { super(message); }
}
const enc = encodeURIComponent;
function actionJob(run:any):number|null {
  if(run.app?.slug!=='github-actions' || typeof run.details_url!=='string') return null;
  const match=/\/actions\/runs\/\d+\/job\/(\d+)(?:\?.*)?$/.exec(run.details_url);
  return match && Number.isSafeInteger(Number(match[1]))?Number(match[1]):null;
}
const SHA = /^[0-9a-f]{40}$/;
const POLICY = 'Code Home • owner review';
const reserved = 'custody-review/';
type Rights = Record<string, 'read' | 'write'>;
const read: Rights = { contents: 'read' };
const review: Rights = { contents: 'read', pull_requests: 'read' };
const admin: Rights = { administration: 'write', contents: 'read' };
type Target = { project_id: string; repository_id: string; full_name: string; github_repo_id: string | number; installation_id: number; creator_id: string };
type Stamp = { name: string; app: number };
export type Binding = { number: number; branch: string; base: string; head: string; promotion?: string; restore?: string; restorePath?: string };
export type LocalChange = { dir: string; authHeader: string; url: string; branch: string; base: string; head: string; promotion?: string; restore?: string; restorePath?: string };

export function homeError(err: unknown) {
  if (err instanceof HomeError) return err;
  if (err instanceof GitHubError) {
    if (err.status === 403 || err.status === 422) return new HomeError('GitHub refused this request. Check the app permissions, repository rules and available plan. Refresh before retrying.', 403);
    if (err.status === 404) return new HomeError('GitHub could not find this item or the app cannot access it. Refresh and check the connection.', 404);
    if (err.status === 405 || err.status === 409) return new HomeError('GitHub blocked this change. Refresh to check for newer work, required reviews or failing tests.');
  }
  return new HomeError('Could not verify the result. Refresh Code Home before retrying.', 502);
}

function requireState(condition: unknown, message: string): asserts condition {
  if (!condition) throw new HomeError(message);
}
const moved = 'The work changed since you reviewed it. Refresh and review the latest version.';
const matches = (a: Stamp, b: Stamp) => a.name === b.name && a.app === b.app;
function ruleChecks(rules: any[]): Stamp[] {
  return rules.filter(r => r.type === 'required_status_checks').flatMap(r =>
    (r.parameters?.required_status_checks ?? []).map((c: any) => ({ name: c.context, app: c.integration_id ?? 0 })));
}
const has = (rules: any[], key: string) => rules.some(r => r.type === key);

export class CodeHome {
  private path: string;
  private repo: string;
  private constructor(private db: pg.Pool, readonly t: Target) {
    this.path = '/repos/' + t.full_name;
    this.repo = t.full_name.split('/')[1];
  }

  static async open(db: pg.Pool, owner: string, project: string, repo: string) {
    const t = (await db.query(`SELECT r.id repository_id,r.project_id,r.github_repo_id,r.full_name,p.creator_id,gi.installation_id
      FROM repository r JOIN project p ON p.id=r.project_id
      LEFT JOIN github_installation gi ON gi.creator_id=p.creator_id
      WHERE r.id=$1 AND r.project_id=$2 AND p.creator_id=$3 AND r.provider='github'`, [repo, project, owner])).rows[0];
    if (!t) throw new HomeError('No such repository.', 404);
    requireState(t.github_repo_id && t.installation_id && /^[\w.-]+\/[\w.-]+$/.test(t.full_name) && !t.full_name.split('/').some((p:string)=>p==='.'||p==='..'), 'Connect this repository to the GitHub App first.');
    return new CodeHome(db, t);
  }

  async api(path: string, permissions: Rights = read, method = 'GET', data?: unknown) {
    const token = await installationToken(this.t.installation_id, this.repo, { metadata:'read', ...permissions });
    return githubApi(method, this.path + path, token, data);
  }

  async log(action: string, payload: Record<string, unknown>) {
    await insertEvent({ project_id: this.t.project_id, actor_type: 'gateway', actor_id: 'code-home:' + this.t.creator_id,
      subject_type: 'repository', subject_id: this.t.repository_id, action: 'code_home.' + action, payload: { ...payload, owner: this.t.creator_id } });
  }

  private async latest(action: string, filter: Record<string,unknown> = {}) {
    return (await this.db.query(`SELECT payload FROM event WHERE project_id=$1 AND subject_id=$2 AND subject_type='repository'
      AND actor_type='gateway' AND action=$3 AND payload @> $4::jsonb ORDER BY seq DESC LIMIT 1`,
      [this.t.project_id,this.t.repository_id,'code_home.' + action, JSON.stringify(filter)])).rows[0]?.payload;
  }

  async snapshot(forDelivery=false) {
    const repo = await this.api('');
    requireState(repo.full_name.toLowerCase() === this.t.full_name.toLowerCase() && String(repo.id) === String(this.t.github_repo_id),
      'The linked repository identity changed. Verify the connection first.');
    const name = repo.default_branch;
    const [branch,receipt] = await Promise.all([this.api('/branches/' + enc(name)),this.db.query(
      `SELECT action,payload FROM event WHERE project_id=$1 AND subject_id=$2 AND subject_type='repository'
       AND actor_type='gateway' AND action IN ('code_home.protection_started','code_home.protected')
       ORDER BY seq DESC LIMIT 1`,[this.t.project_id,this.t.repository_id])]);
    const last=receipt.rows[0];
    const pending=last?.action==='code_home.protection_started';
    let saved=last?.payload;
    // The process can stop after GitHub applies a rule but before we record its ID.
    // Reconcile the exact request on refresh. Never create a rule during recovery.
    if(pending && saved.branch===name) {
      const candidates=(await this.list('/rulesets',admin)).filter(r=>r.name===saved.name &&
        r.source_type==='Repository' && r.source===repo.full_name && Number.isSafeInteger(r.id));
      if(candidates.length===1) saved={...saved,id:candidates[0].id};
    }
    requireState(typeof branch.protected==='boolean','GitHub did not confirm branch protection.');
    const rules = forDelivery && !branch.protected && !saved ? [] : await this.api('/rules/branches/' + enc(name) + '?per_page=100');
    requireState(branch.name === name && SHA.test(branch.commit?.sha) && Array.isArray(rules) && rules.length < 100, 'Could not verify all branch rules.');
    const managed = saved?.id ? rules.filter((r:any) => r.ruleset_id === saved.id) : [];
    const checks = ruleChecks(rules);
    const classic = branch.protection?.required_status_checks?.contexts ?? [];
    for (const name of classic) if (!checks.some(c => c.name === name)) checks.push({name, app:0});
    let verified = false;
    if (saved && saved.branch === name && has(managed,'pull_request') && has(managed,'deletion') && has(managed,'non_fast_forward') &&
        managed.some((r:any)=>r.type==='required_status_checks' && r.parameters?.strict_required_status_checks_policy === true) &&
        ruleChecks(managed).some(c=>matches(c,saved.check))) {
      const own = await this.api('/rulesets/' + saved.id, admin);
      verified = own.enforcement === 'active' && own.target === 'branch' && own.bypass_actors?.length === 0;
      if(pending) {
        verified=verified && own.name===saved.name && own.conditions?.ref_name?.include?.includes('~DEFAULT_BRANCH') &&
          own.conditions?.ref_name?.exclude?.length===0;
        if(verified) await this.log('protected',{branch:name,check:saved.check,id:saved.id,recovered:true});
      }
    }
    return {
      historyOnly: rules.length>0 && rules.every((r:any)=>['deletion','non_fast_forward'].includes(r.type)) && !checks.length,
      branch: String(name), sha: String(branch.commit.sha), autoDelete: repo.delete_branch_on_merge === true,
      requiresPR: has(rules,'pull_request'), protected: branch.protected === true, checks,
      deletion: has(rules,'deletion'), force: has(rules,'non_fast_forward'),
      verified, drift: !!saved && !verified, selected: saved?.check as Stamp | undefined
    };
  }

  async checks(sha: string, required: Stamp[]) {
    const [runs, statuses] = await Promise.all([
      this.api('/commits/' + sha + '/check-runs?per_page=100', { checks:'read' }),
      this.api('/commits/' + sha + '/status?per_page=100', { statuses:'read' })
    ]);
    requireState(Array.isArray(runs.check_runs) && Array.isArray(statuses.statuses) && runs.total_count === runs.check_runs.length &&
      statuses.total_count === statuses.statuses.length, 'GitHub returned an incomplete list of tests. Approval is blocked.');
    const results = [
      ...runs.check_runs.map((c:any)=>({name:String(c.name),job:actionJob(c),app:Number(c.app?.id ?? 0),actions:c.app?.slug==='github-actions',
        state:c.status==='completed' ? c.conclusion || 'unknown' : 'pending', detail:String(c.output?.title ?? '').slice(0,170)})),
      ...statuses.statuses.map((s:any)=>({name:String(s.context),job:null,app:0,actions:false,state:s.state,detail:String(s.description ?? '').slice(0,170)}))
    ];
    for(const c of results.filter(c=>c.job && ['failure','timed_out','cancelled'].includes(c.state)).slice(0,4)){
      try {
        const job=await this.api('/actions/jobs/'+c.job,{actions:'read'});
        const step=job.steps?.find((step:any)=>step.conclusion==='failure');
        if(job.head_sha===sha && step) c.detail='Stopped at “'+String(step.name).slice(0,140)+'”.';
      } catch {
        if(!c.detail)c.detail='Step details unavailable. Check the GitHub App’s Actions permission.';
      }
    }
    const missing = required.filter(r=> !results.some(c=> c.name===r.name && (!r.app || r.app===c.app)));
    const failed = results.filter(c=> !['success','pending','queued','in_progress'].includes(c.state));
    const state = failed.length ? 'failed' : missing.length || !results.length || results.some(c=>c.state!=='success') ? 'waiting' : 'passed';
    return { state, results, missing };
  }

  async retry(number:number,sha:string,jobId:number) {
    const p=await this.api('/pulls/'+number,review);
    const current=await this.snapshot();
    requireState(p.state==='open' && p.base.ref===current.branch && p.head.sha===sha && p.head.repo?.id===p.base.repo?.id,
      'Only an open proposal from this repository can be retried.');
    const checks=await this.checks(sha,current.checks);
    const failed=checks.results.find(r=>r.job===jobId && r.actions && ['failure','timed_out','cancelled'].includes(r.state));
    requireState(failed,'Only a failed test on the same version can be retried.');
    const job=await this.api('/actions/jobs/'+jobId,{actions:'read'});
    requireState(job.head_sha===sha && job.status==='completed' && job.name===failed.name && job.conclusion===failed.state,moved);
    const run=await this.api('/actions/runs/'+job.run_id,{actions:'read'});
    requireState(run.event==='pull_request' && run.head_sha===sha && run.head_repository?.id===p.base.repo.id &&
      run.pull_requests?.some((pr:any)=>pr.number===number),'Only a verified pull request test can run here.');
    await this.api('/actions/jobs/'+jobId+'/rerun',{actions:'write'},'POST',{});
    await this.log('retry_requested',{number,sha,jobId});
    return {queued:true};
  }

  async protect(sha:string, check:Stamp) {
    const before = await this.snapshot();
    requireState(sha === before.sha, moved);
    const ci = await this.checks(sha, []);
    requireState(ci.results.some(c=>c.actions && c.state==='success' && c.app>0 && matches(c,check)), 'Pick a successful GitHub Actions test on the current version.');
    await installationToken(this.t.installation_id,this.repo,{pull_requests:'write',contents:'write',metadata:'read'});
    const old = await this.latest('protected');
    if (old && !matches(old.check,check)) throw new HomeError('Changing the required test needs a separate policy review.');
    if (before.verified) return before;
    // Add a separate rule. Never edit a third-party rule or weaken the existing repository lock.
    const spec = {
      name: POLICY + ' ' + randomUUID(), target:'branch', enforcement:'active', bypass_actors:[],
      conditions:{ref_name:{include:['~DEFAULT_BRANCH'],exclude:[]}},
      rules:[
        {type:'deletion'},{type:'non_fast_forward'},
        {type:'pull_request',parameters:{required_approving_review_count:0,dismiss_stale_reviews_on_push:true,
          require_code_owner_review:false,require_last_push_approval:false,required_review_thread_resolution:true}},
        {type:'required_status_checks',parameters:{strict_required_status_checks_policy:true,
          required_status_checks:[{context:check.name,integration_id:check.app}]}}
      ]
    };
    await this.log('protection_started',{branch:before.branch,check,name:spec.name});
    const added = await this.api('/rulesets',admin,'POST',spec);
    requireState(Number.isSafeInteger(added?.id),'The new rule could not be verified. Refresh before trying again.');
    await this.log('protected',{branch:before.branch,check,id:added.id});
    const after = await this.snapshot();
    requireState(after.verified,'GitHub has not confirmed all protections. Refresh before retrying.');
    return after;
  }

  async autoDelete(sha:string) {
    const before=await this.snapshot();
    requireState(sha===before.sha,moved);
    await this.api('',admin,'PATCH',{delete_branch_on_merge:true});
    requireState((await this.snapshot()).autoDelete,'GitHub did not confirm automatic cleanup.');
    await this.log('cleanup_enabled',{branch:before.branch});
  }

  private async list(path:string, rights:Rights) {
    const values:any[]=[];
    for(let page=1;page<=10;page++){
      const items = await this.api(path+(path.includes('?')?'&':'?')+'per_page=100&page='+page,rights);
      requireState(Array.isArray(items),'GitHub did not return a complete list.');
      values.push(...items);
      if(items.length<100)return values;
    }
    throw new HomeError('More than 1,000 entries. Cleanup is blocked until the complete list is available.');
  }

  async pulls() {
    return (await this.list('/pulls?state=open',review)).map(p=>({
      number:p.number,title:p.title,author:p.user?.login,branch:p.head.ref,head:p.head.sha,
      base:p.base.ref,local:p.head.repo?.id===p.base.repo?.id,draft:!!p.draft
    }));
  }

  async access() {
    const users = await this.list('/collaborators?affiliation=all',{metadata:'read'});
    return users.map(u=>({login:u.login,role:u.role_name ?? 'unknown',write:!!(u.permissions?.push || u.permissions?.admin),admin:!!u.permissions?.admin}));
  }

  async branches() {
    const [snap,branches,prs] = await Promise.all([this.snapshot(),this.list('/branches',read),this.pulls()]);
    const busy = new Set((await this.db.query(
      "SELECT 'session/'||id AS path FROM work_session WHERE repository_id=$1 AND status IN ('requested','approved','provisioning','active','awaiting_evidence') UNION SELECT 'door/'||door.id FROM door JOIN door_repository dr ON dr.door_id=door.id WHERE dr.repository_id=$1 AND door.status IN ('awaiting_signature','open')",
      [this.t.repository_id])).rows.map(r=>r.path));
    return Promise.all(branches.filter(b=>b.name!==snap.branch).map(async b=>{
      requireState(typeof b.protected==='boolean' && SHA.test(b.commit?.sha),'Branch safety could not be confirmed. Cleanup is paused.');
      const active=busy.has(b.name.split("/").slice(0,2).join("/")) || prs.some(p=>(p.local && p.branch===b.name)||p.base===b.name);
      const comparison = await this.api('/compare/'+snap.sha+'...'+b.commit.sha);
      return {name:b.name,sha:b.commit.sha,active,protected:b.protected===true,ahead:comparison.ahead_by,
        merged:comparison.ahead_by===0 && comparison.merge_base_commit?.sha===b.commit.sha};
    }));
  }

  private async preserve(dir:string, sha:string, reason:string) {
    try { await saveRestorePoint(this.db,this.t,dir,sha,reason); }
    catch { throw new HomeError('Could not save and verify a restore point. Check backup storage and the vault key before trying again.',503,'backup_failed'); }
  }

  async clean(name:string,sha:string,archive:boolean) {
    const branch = (await this.branches()).find(b=>b.name===name);
    requireState(branch && branch.sha===sha && SHA.test(sha),moved);
    requireState(!branch.protected && !branch.active,'Keep this branch. It is protected or involved in an open review.');
    requireState(branch.merged || archive,'This work is not in the main version. Save an archive first.');
    const ref='refs/heads/'+name;
    requireState((await git(['check-ref-format',ref])).code===0,'Invalid branch name.');
    const token = await installationToken(this.t.installation_id,this.repo);
    const url = upstreamGitUrl(this.t.full_name);
    const auth = ['-c','http.extraHeader='+gitAuthHeader(token),'-c','credential.helper='];
    // Archive at the exact observed object, not at a potentially moving branch name.
    const tag=archive?'archive/'+name+'-'+sha.slice(0,12):null;
    if(tag){
      try {
        await this.api('/git/refs',{contents:'write'},'POST',{ref:'refs/tags/'+tag,sha});
      } catch(e) {
        if(!(e instanceof GitHubError && e.status===422)) throw e;
      }
      const saved = await this.api('/git/ref/tags/'+tag.split('/').map(enc).join('/'));
      requireState(saved.ref==='refs/tags/'+tag && saved.object?.type==='commit' && saved.object.sha===sha,
        'The archive could not be verified. The branch was kept.');
      await this.log('archived',{name,sha,tag});
    }
    const fresh = (await this.branches()).find(b=>b.name===name);
    requireState(fresh && fresh.sha===sha && !fresh.protected && !fresh.active && (archive || fresh.merged),moved);
    // REST DELETE cannot compare the old tip. A Git lease rejects even a last-moment push.
    const {refreshRealMirror} = await import('./gateway/realMirror');
    const mirror=await refreshRealMirror(this.t.repository_id,url,gitAuthHeader(token));
    requireState(mirror.defaultRef!==ref,moved);
    await this.preserve(mirror.dir,sha,'before_branch_removal');
    const removed=await git([...auth,'push','--no-verify','--force-with-lease='+ref+':'+sha,url,':'+ref],{cwd:mirror.dir});
    requireState(!removed.code,'GitHub refused cleanup or this branch changed. Refresh before retrying.');
    requireState(!(await this.list('/branches',read)).some(b=>b.name===name),'Branch removal could not be verified.');
    await this.log('removed',{name,sha,tag});
    return {tag};
  }

  async stage(change: LocalChange): Promise<Binding | null> {
    const s=await this.snapshot(true);
    if(s.branch!==change.branch || s.sha!==change.base) throw new HomeError(moved,409,'head_moved');
    requireState(!s.drift,'Your saved protections changed. Repair them in Code Home first.');
    const old = change.promotion ? await this.latest('opened',{promotion:change.promotion}) : undefined;
    if(old) return old;
    await this.preserve(change.dir,change.base,change.restore?'before_restore':'before_promotion');
    if(s.historyOnly || (!s.protected && !s.requiresPR && !s.checks.length)) return null;
    const branch=reserved+(change.promotion?'work-':'restore-')+randomUUID();
    const ref='refs/heads/'+branch;
    const rights:Rights = {contents:'write',pull_requests:'write'};
    await installationToken(this.t.installation_id,this.repo, {metadata:'read',...rights});
    const pushed=await git(['--git-dir',change.dir,'-c','http.extraHeader='+change.authHeader,'-c','credential.helper=',
      'push','--no-verify','--force-with-lease='+ref+':',change.url,change.head+':'+ref]);
    requireState(!pushed.code,'GitHub refused the review branch. The main version has not been changed.');
    const title=change.promotion?'Review approved work '+change.head.slice(0,8):(change.restorePath?'Bring back one file from ':'Bring back version ')+change.restore!.slice(0,8);
    const pr=await this.api('/pulls',rights,'POST',{title,head:branch,base:s.branch,body:'Requested through Custody Core. Finish this review in Code Home after tests pass.'});
    requireState(pr.head.sha===change.head && pr.head.ref===branch && pr.base.ref===s.branch && pr.base.sha===s.sha,moved);
    const link:Binding={number:pr.number,branch,base:s.sha,head:change.head,promotion:change.promotion,restore:change.restore,restorePath:change.restorePath};
    await this.log('opened',{...link});
    return link;
  }

  async inspect(number:number, includeFiles=true) {
    requireState(Number.isSafeInteger(number) && number>0,'Invalid review number.');
    const [s,p,link] = await Promise.all([this.snapshot(), this.api('/pulls/'+number,review), this.latest('opened',{number}) as Promise<Binding|undefined>]);
    requireState(p.number===number && p.state==='open' && p.base.ref===s.branch && p.base.sha===s.sha && SHA.test(p.head.sha),moved);
    const [ci,files,compare]=await Promise.all([
      this.checks(p.head.sha,s.checks),
      includeFiles?this.list('/pulls/'+number+'/files',review):[],
      this.api('/compare/'+s.sha+'...'+p.head.sha)
    ]);
    const blocks:string[]=[];
    if(s.drift)blocks.push('Repair the changed protection settings.');
    if(!ci.results.some(c=>c.actions && c.state==='success'))blocks.push('No successful GitHub Actions test has been verified for this version.');
    if(p.draft)blocks.push('This work is still a draft.');
    if(p.mergeable!==true)blocks.push('GitHub has not confirmed a conflict-free merge.');
    if(compare.merge_base_commit?.sha!==s.sha)blocks.push('Bring this work up to date with the main version.');
    if(ci.state!=='passed')blocks.push(ci.state==='failed'?'Fix the failed checks and run them again.':'Waiting for successful checks on this exact version.');
    const sessionWork = !link && (await this.db.query(
      'SELECT 1 FROM session_commit sc JOIN work_session ws ON ws.id=sc.work_session_id WHERE ws.repository_id=$1 AND sc.real_sha=$2 LIMIT 1',
      [this.t.repository_id,p.head.sha])).rowCount;
    if(!link && (sessionWork || p.head.ref.startsWith('session/')))blocks.push('Approve this work in Work Sessions first. Only its verified Code Home review can be merged.');
    if(p.head.ref.startsWith(reserved) && !link)blocks.push('The original approval record is missing.');
    if(link && (link.branch!==p.head.ref || link.head!==p.head.sha || link.base!==s.sha || p.head.repo?.id!==p.base.repo?.id))blocks.push('The approved version changed. Reject it and request a new review.');
    if(includeFiles){
      requireState(files.length===p.changed_files,'The list of changes is incomplete. Approval is blocked.');
      const latest=await this.api('/pulls/'+number,review);
      requireState(latest.head.sha===p.head.sha && latest.base.sha===s.sha && latest.state==='open',moved);
    }
    return {number,head:p.head.sha as string,base:s.sha,branch:p.head.ref as string,title:p.title,author:p.user?.login,
      body:String(p.body??'').slice(0,3000),ci,blocks,kind: link?.promotion?'promotion':link?.restore?'restore':'change',
      files:files.map(f=>({name:f.filename,change:f.status,added:f.additions,removed:f.deletions,patch:f.patch?.slice(0,12000),partial:!f.patch||f.patch.length>12000})),link};
  }

  async decide(input:{number:number;head:string;base:string},merge:boolean,
      validate:(link:Binding)=>Promise<void>) {
    const v=await this.inspect(input.number);
    requireState(input.head===v.head && input.base===v.base,moved);
    const path='/pulls/'+v.number;
    if(!merge){
      const r=await this.api(path,{pull_requests:'write'},'PATCH',{state:'closed'});
      requireState(r.state==='closed' && !r.merged,'The review did not close as expected.');
      await this.log('rejected',{number:v.number,head:v.head});
      return {merged:false,link:v.link};
    }
    requireState(!v.blocks.length,v.blocks.join(' '));
    const {refreshRealMirror}=await import('./gateway/realMirror');
    const token=await installationToken(this.t.installation_id,this.repo);
    const mirror=await refreshRealMirror(this.t.repository_id,upstreamGitUrl(this.t.full_name),gitAuthHeader(token));
    requireState(mirror.defaultTip===v.base,moved);
    await this.preserve(mirror.dir,v.base,'before_merge');
    const [last,now]=await Promise.all([this.api(path,review),this.snapshot()]);
    requireState(!now.drift && now.sha===v.base && last.base.sha===v.base && last.head.sha===v.head && last.base.ref===now.branch && last.state==='open' && !last.draft,moved);
    requireState((await this.checks(v.head,now.checks)).state==='passed','The test result changed. Refresh before approving.');
    if(v.link) await validate(v.link);
    const result=await this.api(path+'/merge',{contents:'write',pull_requests:'write'},'PUT',{
      sha:v.head,merge_method:'merge',...(v.link?.restore?{commit_message:'Restored through Code Home.\n\n'+(v.link.restorePath?'Custody-File-Restored-From: ':'Custody-Restored-From: ')+v.link.restore}:{})
    });
    requireState(result.merged===true && SHA.test(result.sha),'GitHub did not confirm the merge. Review the checks again.');
    const [landed,source]=await Promise.all([this.api('/git/commits/'+result.sha),this.api('/git/commits/'+v.head)]);
    requireState(landed.parents?.[0]?.sha===v.base && landed.parents?.[1]?.sha===v.head && landed.tree?.sha && landed.tree.sha===source.tree?.sha,
      'GitHub reported a merge but the resulting files could not be verified. Inspect history before continuing.');
    await this.log('merged',{number:v.number,head:v.head,previous:v.base,commit:result.sha});
    return {merged:true,commit:result.sha as string,link:v.link};
  }
}
