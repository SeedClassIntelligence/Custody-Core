import React, {useCallback, useEffect, useState} from 'react';
import { ShieldCheck, RefreshCw, CheckCircle2, AlertTriangle, GitPullRequest, Archive, Users, History } from 'lucide-react';
import type { Project } from '../types/custody';
import type { CodeHome } from '../../server/codeHome';
import { authFetch } from '../auth/supabase';
import { HistoryView } from './HistoryView';

type Result<K extends keyof CodeHome> = CodeHome[K] extends (...args:any[])=>infer T ? Awaited<T>:never;
type Status = Result<'snapshot'> & {ci:Result<'checks'> & {error?:string}};
type Review = Result<'inspect'>;
type Choice = {title:string;detail:string;action:string;body:Record<string,unknown>;label:string};
const tabs=[['Protection',ShieldCheck],['Review changes',GitPullRequest],['Clean up',Archive],['Access',Users],['Recover',History]] as const;
type Page=typeof tabs[number][0];
const primary='rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 disabled:cursor-not-allowed font-semibold text-white text-sm px-3 py-2';
const secondary='rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-45 text-zinc-100 text-sm px-3 py-2';
const small='text-sm leading-relaxed text-zinc-400';
const row='flex flex-wrap gap-3 items-center justify-between py-3 border-b border-zinc-800 last:border-0';
const short=(sha:string)=>sha.slice(0,8);
const time=()=>new Date().toLocaleTimeString([],{hour:'numeric',minute:'2-digit'});

function Check({ok,children}:{ok:boolean;children:React.ReactNode}){
  return <li className="flex gap-2 items-start text-sm">
    {ok?<CheckCircle2 aria-label="Verified" className="text-emerald-400 w-4 h-4 shrink-0 mt-0.5"/>:<AlertTriangle aria-label="Needs attention" className="text-amber-400 w-4 h-4 shrink-0 mt-0.5"/>}
    {children}
  </li>
}

function Tests({ci}:{ci:Review['ci']}) {
  return <div className="space-y-1">
    {ci.results.map((c,i)=><p key={i} className={c.state==='success'?'text-emerald-300':'text-amber-300'}>
      {c.name} · {c.state==='success'?'Passed':c.state==='pending'?'Running':c.state.replaceAll('_',' ')}
      {c.detail && c.state!=='success' && <span className="block text-zinc-300">{c.detail}</span>}
    </p>)}
    {ci.missing.map((c,i)=><p key={i} className="text-amber-300">Waiting for {c.name} to report.</p>)}
    {!ci.results.length && !ci.missing.length && <p className={small}>No tests have reported on this version yet.</p>}
  </div>
}

function Protection({s,ask}:{s:Status;ask:(c:Choice)=>void}) {
  const candidates=(s.ci.results??[]).filter(c=>c.actions && c.state==='success' && c.app>0 && (!s.selected || (c.name===s.selected.name && c.app===s.selected.app)));
  const [choice,setChoice]=useState('');
  const selected=candidates.find(c=>c.app+'/'+c.name===choice)??(candidates.length===1?candidates[0]:undefined);
  return <div className="grid gap-6 md:grid-cols-2">
    <div className="space-y-4">
      <h3 className="font-semibold text-base text-white">What keeps your main version safe?</h3>
      <ul className="space-y-3">
        <Check ok={s.requiresPR}>{s.requiresPR?'Changes must go through a pull request.':'Code Home cannot verify that every change needs a pull request.'}</Check>
        <Check ok={!!s.checks.length}>{s.checks.length?'Required tests · '+s.checks.map(c=>c.name).join(', '):'No required test was found. Passing tests alone do not block a merge.'}</Check>
        <Check ok={s.deletion && s.force}>{s.deletion && s.force?'Rules block deleting or rewriting the main branch.':'Protection against deletion and rewriting is not fully verified.'}</Check>
        <Check ok={s.verified}>{s.verified?'The Code Home rule allows no bypass, including for the app.':'No verified Code Home rule covers everyone.'}</Check>
      </ul>
      {!s.verified && <div className="space-y-3">
        {s.drift && <p role="alert" className="text-amber-300">Your saved rules changed. Merging through Code Home is paused.</p>}
        {candidates.length>1 && <label className="block">Which test must pass?
          <select className="ml-2 max-w-full bg-zinc-900 border border-zinc-700 rounded p-2" value={choice} onChange={e=>setChoice(e.target.value)}>
            <option value="">Choose a test</option>{candidates.map(c=><option key={c.app+'/'+c.name} value={c.app+'/'+c.name}>{c.name}</option>)}
          </select></label>}
        {selected ? <button className={primary} onClick={()=>ask({action:'protect',title:'Protect '+s.branch+'?',label:'Require review and tests',body:{sha:s.sha,check:{name:selected.name,app:selected.app}},detail:'Everyone, including you and Custody Core, must use a pull request. The '+selected.name+' test must pass on up-to-date work. This blocks deleting or rewriting the main version. Existing rules stay in place. No second person is required by this new rule.'})}>{s.drift?'Repair protection':'Protect my code'} · {selected.name}</button>
        :!candidates.length && <p className={small}>First run a successful GitHub Actions test on {s.branch} that also runs on pull requests. Code Home will never invent a passing result.</p>}
      </div>}
      <p className="text-xs text-zinc-400">Other GitHub rules may apply. Repository administrators can change settings. Use Refresh to check them again.</p>
    </div>
    <div className="space-y-4">
      <div className="bg-zinc-900 rounded-xl p-4 space-y-2">
        <h3 className="font-semibold text-white">Latest tests on {s.branch} <span className="text-xs font-mono text-zinc-400">{short(s.sha)}</span></h3>
        {s.ci.error?<p role="alert" className="text-amber-300">Could not read tests. {s.ci.error}</p>:<Tests ci={s.ci}/>}
        <p className={small}>These results apply only to this version. Each proposed change has its own checks.</p>
      </div>
      <div className="space-y-2">
        <h3 className="font-semibold text-white">Cleanup after merging</h3>
        <p className={small}>{s.autoDelete?'GitHub automatically removes eligible working branches after a merge.':'Merged branches can pile up. Automatic cleanup keeps unfinished work in place.'}</p>
        {!s.autoDelete && <button className={secondary} onClick={()=>ask({action:'auto-delete',body:{sha:s.sha},title:'Turn on automatic cleanup?',detail:'GitHub will delete eligible working branches after future pull requests merge. This applies to the entire repository.',label:'Turn on cleanup'})}>Turn on automatic cleanup</button>}
      </div>
    </div>
  </div>;
}

function changeSummary(files:Review['files']) {
  if(!files.length)return 'This proposal changes the project history only.';
  const counts=new Map<string,number>();
  for(const file of files){
    const name=String(file.name);
    const group=/^\.github\/workflows\//i.test(name)?'automation':/migration|\.sql$/i.test(name)?'database':
      /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\./i.test(name)?'test':/^docs\/|\.md$/i.test(name)?'documentation':
      /(^|\/)(auth|security|permissions?|roles?)[./]/i.test(name)?'access control':/package(-lock)?\.json$/i.test(name)?'dependency':
      /^src\/(components|pages)\//i.test(name)?'screen':'project';
    counts.set(group,(counts.get(group)??0)+1);
  }
  const parts=[...counts].map(([group,count])=>count+' '+group+' file'+(count===1?'':'s'));
  const removed=files.filter(f=>f.change==='removed').length;
  const sensitive=['automation','access control','database','dependency'].some(group=>counts.has(group));
  return 'This touches '+parts.join(', ')+'.'+(removed?' It deletes '+removed+' file'+(removed===1?'':'s')+'.':'')+
    (sensitive?' These files can affect how your project runs or who can change it. Check the details carefully.':'');
}

function Change({item:v,ask,back}:{item:Review;ask:(c:Choice)=>void;back:()=>void}) {
  const request=(merge:boolean)=>ask({action:merge?'merge':'reject',body:{number:v.number,sha:v.head,base:v.base},
    title:merge?'Approve this version?':'Reject this change?',label:merge?'Approve and merge':'Close without merging',
    detail:merge?'Apply #'+v.number+' ('+short(v.head)+') to your main version. Code Home will recheck the version and tests first.':'Close #'+v.number+' without changing the main version. The working branch will stay available.'});
  return <div className="space-y-4">
    <button className="text-indigo-300 hover:underline" onClick={back}>← All proposed changes</button>
    <div><h3 className="font-semibold text-base text-white">{v.title}</h3>
      <p className={small}>#{v.number} · {v.author} · {v.kind==='restore'?'Recover a previous version':v.kind==='promotion'?'Approved session work':'Proposed work'} · {short(v.head)}</p>
      <p className="mt-3">{changeSummary(v.files)}</p>
      {v.body && <details className="text-zinc-400 mt-2"><summary className="cursor-pointer">Author’s description</summary><p className="whitespace-pre-line mt-2">{v.body}</p></details>}
    </div>
    <div className="bg-zinc-900 p-4 rounded-xl space-y-2" aria-live="polite">
      <h4 className="font-semibold">{v.blocks.length?'Approval is blocked':'Checks passed. Review the files before approving.'}</h4>
      <Tests ci={v.ci}/>{v.blocks.map(b=><p key={b} className="text-amber-300">{b}</p>)}
      {v.ci.results.filter(c=>c.job && ['failure','timed_out','cancelled'].includes(c.state)).map(c=>
        <button key={c.job} className={secondary} onClick={()=>ask({action:'retry',body:{number:v.number,job:c.job,sha:v.head},title:'Run this test again?',detail:'GitHub will run '+c.name+' and dependent steps again on '+short(v.head)+'. This may use billed minutes. Code Home will still require your approval.',label:'Run tests again'})}>Retry {c.name}</button>)}
      {v.ci.state==='failed' && <p className={small}>Your main version has not changed. Retry a temporary failure or ask the author to fix the problem before approving.</p>}
    </div>
    <div><h4 className="font-semibold">{v.files.length?`${v.files.length} file${v.files.length===1?'':'s'} affected`:'No files changed'}</h4>
      {v.files.map(f=><details key={f.name} className="border-b border-zinc-800 py-2">
        <summary className="cursor-pointer"><span className="text-zinc-100">{f.name}</span> · {f.change} · <span className="text-emerald-300">+{f.added}</span> <span className="text-rose-300">−{f.removed}</span></summary>
        {f.partial && <p className="text-amber-300">Only part of this file can be previewed. Ask the author for details before approving.</p>}
        <pre className="text-xs mt-3 max-h-64 overflow-auto p-3 rounded-lg bg-zinc-900">{f.patch}</pre>
      </details>)}
    </div>
    <div className="flex gap-3 flex-wrap"><button disabled={!!v.blocks.length} className={primary} onClick={()=>request(true)}>Approve and merge</button><button className={secondary} onClick={()=>request(false)}>Reject</button></div>
  </div>
}

function OwnerPanel({project,repo}:{project:Project;repo:Project['repositories'][number]}) {
  const [page,show]=useState<Page>('Protection');
  const [status,setStatus]=useState<Status>();
  const [reviews,setReviews]=useState<Result<'pulls'>>();
  const [number,pick]=useState<number>();
  const [review,setReview]=useState<Review>();
  const [branches,setBranches]=useState<Result<'branches'>>();
  const [people,setPeople]=useState<Result<'access'>>();
  const [choice,ask]=useState<Choice>();
  const [loading,setLoading]=useState(false);
  const [saving,setSaving]=useState(false);
  const [notice,say]=useState('');
  const [error,fail]=useState('');
  const [checked,stamp]=useState('');
  const [tick,refresh]=React.useReducer(n=>n+1,0);
  const call=useCallback(async(action:string,body?:object)=>{
    const res=await authFetch(`/api/v1/projects/${project.id}/repositories/${repo.id}/code-home/${action}`,
      body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const json=await res.json().catch(()=>null);
    if(!res.ok || !json)throw new Error(json?.error??'The repository could not be checked. Refresh before retrying.');
    return json;
  },[project.id,repo.id]);

  useEffect(()=>{
    if(choice || saving)return;
    let live=true;
    const load=async()=>{
      setLoading(true);
      try{
        const s=await call('status');
        if(!live)return;
        setStatus(s);
        if(page==='Review changes'){
          if(number){const item=await call('review?number='+number);if(live)setReview(item);}
          else {const items=await call('reviews');if(live)setReviews(items);}
        }
        if(page==='Clean up'){const items=await call('branches');if(live)setBranches(items);}
        if(page==='Access'){const items=await call('access');if(live)setPeople(items);}
        if(live){stamp(time());fail('');}
      }catch(e:any){if(live){fail(e.message);setStatus(undefined);}}
      finally{if(live)setLoading(false);}
    };
    void load();
    const timer=window.setInterval(()=>{if(!document.hidden)refresh();},number?20000:90000);
    return ()=>{live=false;window.clearInterval(timer);};
  },[call,page,number,tick,choice,saving]);

  function navigate(next:Page,id?:number){
    show(next);pick(id);setReview(undefined);setBranches(undefined);setPeople(undefined);setReviews(undefined);
    ask(undefined);fail('');say('');
  }

  async function confirm(){
    if(!choice||saving)return;
    setSaving(true);say('');fail('');
    try{
      const result=await call(choice.action,choice.body);
      if(choice.action==='merge'||choice.action==='reject')navigate('Review changes');
      say(choice.action==='retry'?'Test requested. This page will refresh while you wait.':choice.action==='merge'?'Merged and verified the files at '+short(result.commit)+'. Check Protection for the new test run.':
          choice.action==='reject'?'Review closed. Your main version was unchanged.':
          choice.action==='clean'?(result.tag?'Verified '+result.tag+' before deleting the working branch.':'Merged branch deleted.'):
          choice.action==='auto-delete'?'Automatic cleanup verified.':'Protection verified on GitHub.');
    }catch(e:any){say('Action not confirmed. '+e.message);}
    finally{ask(undefined);setSaving(false);refresh();}
  }
  const visible=status && !error;
  return <div className="space-y-4 text-sm text-zinc-200 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap gap-x-4 gap-y-2 items-center justify-between">
      <div aria-live="polite" className={visible && status.verified?'text-emerald-300':'text-amber-300'}>
        {error?'Status unknown':status?(status.verified?'Protection verified':status.drift?'Protection changed':'Protection needs review')+' · '+status.branch:'Checking GitHub…'}
      </div>
      <button onClick={refresh} disabled={loading||saving||!!choice} className="flex items-center gap-2 text-zinc-400 hover:text-white disabled:opacity-60">
        <RefreshCw className={'w-3.5 h-3.5 '+(loading?'animate-spin':'')}/>{loading?'Checking…':'Refresh'}{checked&&!error?' · '+checked:''}
      </button>
    </div>
    <nav className="flex gap-1 flex-wrap border-b border-zinc-800 pb-2" aria-label="Manage my code">
      {tabs.map(([title,Icon])=><button key={title} aria-pressed={page===title} disabled={saving} onClick={()=>navigate(title)} className={'flex gap-1.5 items-center px-3 py-2 rounded-lg font-medium '+(page===title?'bg-indigo-500/15 text-indigo-200':'text-zinc-400 hover:text-white')}>
        <Icon className="w-4 h-4"/>{title}</button>)}
    </nav>
    {error && <div role="alert" className="text-amber-300">{error} {number && <button className={secondary} onClick={()=>navigate('Review changes')}>Back to reviews</button>}</div>}
    {notice && <p role="status" className={notice.startsWith('Action')?'text-amber-300':'text-emerald-300'}>{notice}</p>}
    {choice?<div role="alertdialog" aria-label={choice.title} className="bg-zinc-900 rounded-xl p-4 space-y-3 border border-indigo-500/50">
      <h3 className="text-white font-semibold">{choice.title}</h3>
      <p className="text-zinc-300 leading-relaxed">{choice.detail}</p>
      <div className="flex gap-3"><button className={primary} onClick={confirm} disabled={saving}>{saving?'Verifying…':choice.label}</button>
        <button className={secondary} disabled={saving} onClick={()=>ask(undefined)}>Cancel</button></div>
    </div>:<>
      {visible && page==='Protection' && <Protection s={status} ask={ask}/>}
      {visible && page==='Review changes' && !number && reviews && <>
        <p className={small}>A pull request is a proposal to change your code. Open one to see the files and tests before you decide.</p>
        {!reviews.length && <p>No open proposals.</p>}
        {reviews.map(r=><div key={r.number} className={row}><div className="min-w-0 flex-1"><strong>{r.title}</strong><p className={small}>#{r.number} · {r.author} → {r.base}{r.draft?' · Draft':''}</p></div>
          {r.base===status.branch?<button onClick={()=>navigate('Review changes',r.number)} className={secondary}>Review #{r.number} →</button>:<span>Targets a working branch</span>}</div>)}
      </>}
      {visible && page==='Review changes' && review && number===review.number && <Change item={review} ask={ask} back={()=>navigate('Review changes')}/>}
      {visible && page==='Clean up' && branches && <>
        <p className={small}>Branches are separate copies of work. For unfinished work, Code Home saves and verifies an archive tag before removal. Open reviews, active sessions and protected branches are kept.</p>
        {!branches.length && <p>Only {status.branch} remains. Nothing to clean up.</p>}
        {branches.map(b=><div key={b.name} className={row}>
          <div className="min-w-0 flex-1"><strong>{b.name}</strong>
            <p className={small}>{b.active?'In use by a review or active workspace':b.protected?'Protected':b.merged?'Already included in '+status.branch:b.ahead+' unpublished commit'+(b.ahead===1?'':'s')} · {short(b.sha)}</p>
          </div>
          {!b.protected&&!b.active&&<button className={secondary} onClick={()=>ask({action:'clean',body:{name:b.name,sha:b.sha,archive:!b.merged},title:'Remove '+b.name+'?',label:b.merged?'Delete merged branch':'Archive and remove',
            detail:b.merged?'This work is already in your main version. The branch name will be removed.':'This saves an archive tag at '+short(b.sha)+' before deleting the branch. It does not merge any unpublished work.'})}>{b.merged?'Delete merged branch':'Archive and remove'}</button>}
        </div>)}
      </>}
      {visible && page==='Access' && people && <>
        <p className={small}>GitHub users with repository access, including access through teams. Administrators can change protection settings. This list excludes app installations and deploy keys. See Doors for access granted through Custody Core.</p>
        {people.map(u=><div className={row} key={u.login}><strong>{u.login}</strong><span>{u.admin?'Can change settings':u.write?'Can submit code':'Can read'} · {u.role}</span></div>)}
      </>}
      {page==='Recover' && <HistoryView project={{...project,repositories:[repo]}}/>}
    </>}
  </div>;
}

export function CodeHomePanel({project}:{project: Project}) {
  const repos=project.repositories.filter(r=>r.github_repo_id);
  const [id,setId]=useState('');
  const repo=repos.find(r=>r.id===id)??repos[0];
  if(!repo)return null;
  return <section aria-label="Code Home" className="rounded-2xl bg-zinc-950 border border-zinc-800 p-4 sm:p-6 space-y-4 shadow-xl">
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <h2 className="text-lg font-semibold text-white flex gap-2 items-center"><ShieldCheck className="w-5 h-5 text-indigo-400"/>Code Home</h2>
      {repos.length>1?<select aria-label="Repository" className="max-w-full bg-zinc-900 px-3 py-2 text-sm text-zinc-100 rounded-lg" value={repo.id} onChange={e=>setId(e.target.value)}>
        {repos.map(r=><option key={r.id} value={r.id}>{r.full_name}</option>)}</select>:<span className="text-sm text-zinc-400 break-all">{repo.full_name}</span>}
    </div>
    <OwnerPanel key={repo.id} project={project} repo={repo}/>
  </section>;
}
