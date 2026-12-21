import { useCallback, useEffect, useRef, useState } from 'react';
import { ShieldCheck, Cloud, Power, Check, Ban, Clock3, Monitor, AlertTriangle } from 'lucide-react';
import { authFetch } from '../auth/supabase';
import './isolated.css';

type Run = {
  id:string; phase:string; machine:string|null; created_at:string; expires_at:string;
  revoked_at:string|null; events:{name:string;at:string}[];
};
type View = {enabled:boolean; environment:Run|null};
const labels:Record<string,string>={
  requested:'You requested a private computer', claimed:'Your connector started setup',
  isolated:'Google confirmed a private machine with no attached account',
  authorized:'Custody approved a project status check', delivered:'The worker received the project status',
  completed:'Assistant reported the Google project is active',
  killed:'You killed the Phantom Key', expired:'The permission expired or setup timed out',
  blocked:'A new read was denied', withheld:'Access ended during the read',
  replay:'Repeated request blocked', queued:'Waiting request blocked', fresh:'New request blocked',
  replace:'Replacement key refused', impersonate:'Owner impersonation refused',
  direct401:'Worker reported Google refused direct access (401)',
  direct403:'Worker reported Google refused direct access (403)',
  removing:'Removing the private computer', removed:'Connector confirmed removal',
  failed:'The check stopped early. Some results may be missing.', attention:'Cleanup needs attention'
};
const phases:Record<string,string>={queued:'Waiting for connector',starting:'Setting up',running:'Running',
  removing:'Removing',removed:'Removed',attention:'Check cleanup'};
const denied=new Set(['blocked','replay','queued','fresh','replace','impersonate','direct401','direct403']);
const time=(at:string)=>new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});

export function IsolatedPanel({project}:{project:string}) {
  const [view,setView]=useState<View>();
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const seq=useRef(0);
  const posting=useRef(false);
  const base='/api/v1/projects/'+project+'/isolated';
  const request=useCallback(async (action:'get'|'start'|'kill', run?:string)=>{
    if(posting.current) return;
    const current=++seq.current;
    if(action!=='get'){posting.current=true;setBusy(true);}
    try {
      const res=await authFetch(base+(action==='kill'?'/'+run+'/kill':''), {
        cache:'no-store', method:action==='get'?'GET':'POST', signal:AbortSignal.timeout(9000),
        ...(action==='start'?{headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:'private-google-read'})}:{})
      });
      if(!res.ok) throw Error();
      const data=await res.json();
      if(current===seq.current){setView(data);setError('');}
    } catch {
      if(current===seq.current) setError(action==='kill'?'Could not confirm the kill. Try again.':'Status unavailable. Access may still be active.');
    } finally {
      if(action!=='get'){posting.current=false;setBusy(false);}
    }
  },[base]);
  const run=view?.environment;
  useEffect(()=>{
    let ended=false;
    let timer:ReturnType<typeof setTimeout>;
    async function poll(){
      await request('get');
      if(!ended) timer=setTimeout(poll,run && run.phase!=='removed'?2500:15000);
    }
    void poll();
    return ()=>{ended=true;clearTimeout(timer);};
  },[request,run?.id,run?.phase]);
  if(!view && !error) return null;
  const off=!!run?.revoked_at;
  const canStart=view?.enabled && (!run || run.phase==='removed');
  const isKilled=run?.events.some(e=>e.name==='killed');
  const access=error?'Unconfirmed':off?(isKilled?'Killed':'Ended'):!run?'No access':run.phase==='running'?'Active':'Pending';
  return <section className="iso" aria-label="Isolated assistant">
    <div className="iso-head"><div className="iso-mark"><ShieldCheck size={23}/></div>
      <div><h3>Isolated assistant</h3><p>Google Cloud · Project status only</p></div>
      <div className="iso-role">Owner control</div></div>
    {error && <div className="iso-alert" role="alert">{error} <button onClick={()=>request('get')}>Refresh</button></div>}
    {view && !view.enabled && !run ? <p className="iso-note">Connect a trusted computer to use Phantom Keys for this project. Your Google sign-in stays on that computer.</p> : <>
      <div className="iso-grid" aria-live="polite">
        <div><span><Power size={14}/> Phantom Key</span><b className={off?'iso-killed':run&&!error?'iso-live':''}>{access}</b>
          <small>{off?'Cannot be reused':run?'Ends by '+time(run.expires_at):'One key per session'}</small></div>
        <div><span><Monitor size={14}/> Private computer</span><b>{run?phases[run.phase]:'Not started'}</b>
          <small>{run?.machine || 'No public address'}</small></div>
        <div><span><Cloud size={14}/> Google project</span><b>custody-core</b><small>Read only · No Google keys sent</small></div>
      </div>
      {run?.phase==='attention' && <div className="iso-alert" role="alert">Access has ended. Check the named machine and its network in Google Cloud.</div>}
      <div className="iso-action">
        {run && !off ? <><p>Stop new requests now. Removal takes longer. Data already shared stays visible.</p>
          <button disabled={busy} className="iso-stop" onClick={()=>request('kill',run.id)}><Power size={16}/>{busy?'Stopping…':'Kill Phantom Key'}</button></> :
        canStart ? <><p>Start a fresh private computer for up to 15 minutes. Access ends within 10 minutes. Google may charge for use.</p>
          <button disabled={busy||!!error} className="iso-start" onClick={()=>request('start')}>{busy?'Starting…':'Start isolated assistant'}</button></> :
          <p>{run?.phase==='removed'?'Connect the trusted computer before starting again.':'Access is closed. Computer removal is tracked separately.'}</p>}
      </div>
      {run && <div className="iso-history"><h4>Activity <small>Local time</small></h4>
        <ol>{run.events.map((event,i)=><li key={i}>
          {denied.has(event.name)?<Ban className="iso-killed" size={15}/>:['failed','attention'].includes(event.name)?<AlertTriangle size={15}/>:event.name==='requested'?<Clock3 size={15}/>:<Check size={15}/>}
          <span>{labels[event.name]??'Status updated'}</span><time dateTime={event.at}>{time(event.at)}</time>
        </li>)}</ol></div>}
    </>}
  </section>;
}
