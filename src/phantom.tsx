import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ShieldCheck, Laptop, Monitor, Check, X, KeyRound, ScanLine, Download, ChevronDown,
  CircleStop, RotateCcw, ArrowRight, Activity, FlaskConical, LockKeyhole, RefreshCw, Cable} from 'lucide-react';
import './phantom.css';

type Device = 'Laptop'|'Desktop';
type Report = {
  id:string;
  started:number;
  phase:'renewing'|'killed'|'kept';
  events:{device:Device; label:string; outcome:string; elapsed:number}[];
  arrivals:{account:string;accepted:boolean}[];
  wire:Record<string,string>[];
  proof:{keys:number;gateHits:number;promptHits:number;reportHits:number;detectorOK:boolean};
};

async function action(name:string,id='') {
  const res = await fetch('/phantom/'+name, {
    method:'POST', cache:'no-store', headers:{'X-Phantom-Demo':'local','X-Demo-Id':id},
    keepalive:name==='close'
  });
  if (!res.ok) throw Error(String(res.status));
  return await res.json() as Report;
}

function Computer({name,report}:{name:Device;report:Report}) {
  const laptop = name==='Laptop';
  const account = laptop?'Studio':'Business';
  const waiting = laptop && report.phase==='renewing';
  const off = laptop && report.phase==='killed';
  const calls = report.arrivals.filter(a=>a.account===account && a.accepted).length;
  const Icon = laptop?Laptop:Monitor;
  const Status = waiting?RefreshCw:off?X:Check;
  return <div className={'computer '+(off?'off':waiting?'waiting':'on')}>
    <div className="machine"><Icon size={34} strokeWidth={1.6}/></div>
    <div className="deviceCopy">
      <div className="deviceName">{name}</div>
      <div className="account">{account} account</div>
      <span className="status"><Status size={13} className={waiting?'spin':''}/>{off?'Access killed':waiting?'Renewing':'Connected'}</span>
    </div>
    <div className="calls"><b>{calls}</b> successful {calls===1?'call':'calls'}</div>
  </div>;
}

function Evidence({report:r}:{report:Report}) {
  const [expanded,setExpanded]=useState(false);
  const exchanges = r.wire.filter(w=>w.toCustody).length;
  const transcript = r.wire.map((line,i)=>({
    direction:i%2?'From Custody':'To Custody',
    message:JSON.parse(line.toCustody ?? line.fromCustody)
  }));
  function download(){
    const href=URL.createObjectURL(new Blob([JSON.stringify(r,null,2)],{type:'application/json'}));
    const a=document.createElement('a');
    a.href=href; a.download='phantom-'+r.id.slice(0,8)+'.json'; a.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
  }
  return <section className="panel proof">
    <h2><ScanLine/> Key privacy check</h2>
    <div className="metric"><strong>{r.proof.gateHits}</strong><span>provider keys seen<br/>by the Custody test process</span></div>
    <p>The simulator checked {r.proof.keys} unique fake keys against all {exchanges} messages and {exchanges} replies{r.phase!=='renewing'?', including the final audit record':''}.</p>
    <ul>
      <li><Check/> Separate process for access decisions</li>
      <li><Check/> {r.proof.promptHits} private prompt matches</li>
      <li><Check/> {r.proof.detectorOK?'Leak detector passed a known-key test':'Leak detector failed'}</li>
    </ul>
    <button className="inspect" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>Inspect messages <ChevronDown size={16}/></button>
    {expanded&&<pre tabIndex={0}>{JSON.stringify(transcript,null,2)}</pre>}
    <button className="download" onClick={download}><Download/> Download evidence</button>
  </section>;
}

function App(){
  const [report,setReport]=useState<Report|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function run(name:string){
    setBusy(true);setError('');
    try{ setReport(await action(name,report?.id)); }
    catch(e){setReport(null); setError(e instanceof Error && e.message==='410'?'The five-minute window ended. Start a fresh run.':
      'This run could not be verified. No result is being shown. Close any extra demo tabs and try again.');}
    finally{setBusy(false);}
  }
  useEffect(()=>{void run('start');},[]);
  useEffect(()=>{
    if (report?.phase!=='renewing') return;
    const close=()=>{void action('close',report.id).catch(()=>{});};
    window.addEventListener('pagehide',close);
    return ()=>window.removeEventListener('pagehide',close);
  },[report]);
  const killed=report?.phase==='killed';
  const waiting=report?.phase==='renewing';
  const denied=report?.events.filter(e=>e.outcome==='blocked').length;
  return <>
    <header><div className="wrap top">
      <span className="brand"><b><ShieldCheck/></b>Custody Core</span>
      <span className="crumb">Security Center</span>
      <span className="tag"><FlaskConical/> Local simulation</span>
    </div></header>
    <main className="wrap">
      <div className="title"><div>
        <h1>Phantom Keys</h1>
        <p>Two computers, two simulated accounts. Stop one without interrupting the other.</p>
      </div>{report&&<span className="run">RUN &nbsp;{report.id.slice(0,8)}</span>}</div>
      {!report?<section className="panel" role="status">{error||'Starting two simulated computers…'}
        {error&&<button onClick={()=>run('start')}>Restart demo</button>}</section>:<>
      <section className="scene" aria-label="Device access">
        <div className={'diagram '+(killed?'cut':'')}>
          <Computer name="Laptop" report={report}/>
          <div className="link left">{killed?<X/>:<KeyRound/>}</div>
          <div className="center"><div><ShieldCheck size={38}/></div>Custody Core</div>
          <div className="link right"><KeyRound/></div>
          <Computer name="Desktop" report={report}/>
        </div>
        <div className="decision">
          <div role="status"><h2>{waiting?'Laptop renewal is in progress':killed?'Laptop blocked. Desktop still working.':'Both computers still have access.'}</h2>
            <p>{waiting?'One request is waiting. Choose what happens before the new key arrives.':killed?
              'The new key arrived, but '+denied+' laptop requests were blocked. Neither reached the provider.':
              'Without a kill, the waiting request and the next laptop attempt both went through.'}</p></div>
          <div className="controls">{waiting?<>
            <button className="kill" disabled={busy} onClick={()=>run('kill')}><CircleStop/> Kill laptop access</button>
            <button className="keep" disabled={busy} onClick={()=>run('keep')}>Keep access <ArrowRight/></button>
          </>:<button className="replay" disabled={busy} onClick={()=>run('start')}><RotateCcw/> Run again</button>}</div>
        </div>
      </section>
      <div className="details">
        <section className="panel">
          <h2><Activity/> Request history <span className="count">{report.events.length} events</span></h2>
          <ol>{report.events.map((e,i)=><li key={i}>
            <span className="number">{String(i+1).padStart(2,'0')}</span>
            <span className="who">{e.device==='Laptop'?<Laptop/>:<Monitor/>}{e.device}</span>
            <span className="event">{e.label}</span>
            <span className={'outcome '+e.outcome}>{e.outcome}</span>
          </li>)}</ol>
          {waiting&&<div className="hint"><Cable/> Renewal pauses here until you choose. The demo expires after five minutes.</div>}
        </section>
        <Evidence key={report.id} report={report}/>
      </div>
      <footer><LockKeyhole/> <span>This local test uses generated credentials and a simulated provider. It checks this run only. No real accounts, provider requests or production permissions are involved.</span></footer>
      </>}
    </main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App/>);
