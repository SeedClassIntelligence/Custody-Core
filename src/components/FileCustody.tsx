import React,{useEffect,useRef,useState} from 'react';
import {ArchiveRestore, CheckCircle2, Download, FilePlus2, FolderLock, FolderPlus, LockKeyhole, ShieldCheck, Trash2, X} from 'lucide-react';
import {limits, maxArchive, restoredFile, restoredZip, reviewFiles, sealFiles, unlockFiles} from '../utils/fileCustody';
import {addCopy,getCopy,listCopies,removeCopy,type Receipt} from '../utils/localCopies';
import {FolderAssignments} from './FolderAssignments';

function save(blob:Blob,name:string) {
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');
  link.href=url;
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
}
const bytes=(n:number)=>n<1024?n+' bytes':n<1048576?Math.ceil(n/1024)+' KB':(n/1048576).toFixed(1)+' MB';
const filename=(id:string)=>'custody-'+id.slice(0,8)+'.ccfiles';
type Review=ReturnType<typeof reviewFiles>;
type Restored=Awaited<ReturnType<typeof unlockFiles>>;

export function FileCustody({onClose,local}:{onClose:()=>void;local:boolean}){
  const files=useRef<HTMLInputElement>(null);
  const folder=useRef<HTMLInputElement>(null);
  const copy=useRef<HTMLInputElement>(null);
  const pass=useRef<HTMLInputElement>(null);
  const repeat=useRef<HTMLInputElement>(null);
  const [review,setReview]=useState<Review>();
  const [reviewId,setReviewId]=useState(0);
  const [archive,setArchive]=useState<{blob:Blob;name:string}>();
  const [restored,setRestored]=useState<Restored>();
  const [copies,setCopies]=useState<Receipt[]>([]);
  const [store,setStore]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [storageError,setStorageError]=useState(false);
  async function refresh(){
    try{setCopies(await listCopies());setStorageError(false);}
    catch{setStorageError(true);}
  }
  useEffect(()=>{if(local)void refresh();},[local]);
  function reset(){
    setError('');setMessage('');setReview(undefined);setRestored(undefined);setArchive(undefined);
    if(pass.current)pass.current.value='';
    if(repeat.current)repeat.current.value='';
  }
  function selected(input:HTMLInputElement,restore=false){
    const items=Array.from(input.files??[]);
    input.value='';
    if(!items.length)return;
    reset();
    try{
      if(restore){
        if(items[0].size>maxArchive)throw Error('This copy is too large.');
        setArchive({blob:items[0],name:items[0].name});
      }else {
        setReview(reviewFiles(items));
        setReviewId(previous=>previous+1);
      }
    }catch(e){setError((e as Error).message);}
  }
  async function run(fn:()=>Promise<void>){
    if(busy)return;
    setBusy(true);setError('');
    try{await fn();}
    catch(e){setError(e instanceof Error?e.message:'Could not complete the operation.');}
    finally{setBusy(false);}
  }
  async function protect(){
    const password=pass.current?.value??'';
    if(!review || password!==repeat.current?.value) throw Error('The two passphrases must match.');
    const blob=await sealFiles(review.entries,password);
    const id=crypto.randomUUID();
    const name=filename(id);
    const receipt={id,created:Date.now(),count:review.entries.length,bytes:blob.size,blob};
    reset();
    setArchive({blob,name});
    setMessage('Encrypted '+receipt.count+' files. Save your copy below, then reopen the downloaded file to verify it.');
    if(local && store){
      try{
        await addCopy(receipt);await refresh();
        setMessage('Encrypted copy saved in this browser. Download a separate copy and keep it elsewhere.');
      }catch{setError('Browser storage failed. Download the encrypted copy before leaving.');}
    }
  }
  async function unlock(){
    if(!archive)return;
    const entries=await unlockFiles(archive.blob,pass.current?.value??'');
    if(pass.current)pass.current.value='';
    setMessage('Verified the encrypted copy and its contents. Files you save will be unencrypted.');
    setRestored(entries);
  }
  const current=review?.entries??restored;
  return <section className="dc-card dc-list dc-files">
    <div className="dc-tools"><h2>Protect files & folders</h2><button disabled={busy} onClick={onClose} aria-label="Close file protection"><X/></button></div>
    <p>Make a private, encrypted copy on this device. No GitHub account or upload is needed. Your originals stay where they are. Later changes need a new copy.</p>
    <div className="dc-tools dc-pickers">
      <button disabled={busy} onClick={()=>files.current?.click()}><FilePlus2/>Choose files</button>
      <button disabled={busy} onClick={()=>folder.current?.click()}><FolderPlus/>Choose folder</button>
      <button disabled={busy} onClick={()=>copy.current?.click()}><ArchiveRestore/>Open a saved copy</button>
      {!local && import.meta.env.PROD && <a className="dc-link" href="/app/recover-files.html" download="Recover-files.html">Save offline recovery tool</a>}
    </div>
    <input type="file" multiple hidden ref={files} aria-label="Local files" onChange={e=>selected(e.target)}/>
    <input type="file" multiple hidden ref={folder} {...{webkitdirectory:''}} aria-label="Local folder" onChange={e=>selected(e.target)}/>
    <input type="file" hidden accept=".ccfiles" ref={copy} aria-label="Saved encrypted copy" onChange={e=>selected(e.target,true)}/>
    <small>{limits} Folder structure is preserved for included files. Empty folders, permissions and Git history are omitted.</small>
    {error&&<p role="alert" className="dc-warning">{error}</p>}
    {message&&<p role="status" className="dc-kicker"><CheckCircle2/>{message}</p>}
    {archive&&<div className="dc-row"><FolderLock/><span><b>{archive.name}</b><small>{bytes(archive.blob.size)} · Encrypted copy</small></span>
      <button className="dc-primary" onClick={()=>save(archive.blob,/^custody-[a-f0-9]{8}\.ccfiles$/.test(archive.name)?archive.name:'custody-copy.ccfiles')}><Download/>Download copy</button></div>}
    {current&&<details open><summary><ShieldCheck/>{current.length} files · {bytes(current.reduce((n,f)=>n+f.size,0))} · {restored?'Verified':'Review before saving'}</summary>
      <div className="dc-paths">{current.map(f=><div key={f.path}>{f.path} · {bytes(f.size)}
        {restored&&<button disabled={busy} onClick={()=>void run(async()=>{
          const one=restoredFile(restored,f.path);
          save(one.blob,one.name);
        })}>Save this file</button>}</div>)}</div></details>}
    {review&&<>
      {review.privateRecords>0 && <FolderAssignments key={reviewId} files={review.workspaces} count={review.privateRecords}/>}
      <p>Skipped {review.generated} dependency, history and cache files. Excluded {review.excluded.length} possible key, settings or backup files. Other files may still contain secrets.</p>
      {!!review.excluded.length&&<details><summary>See excluded names</summary><div className="dc-paths">{review.excluded.map((f,i)=><div key={i}>{f}</div>)}</div></details>}
      {!review.entries.length&&<p className="dc-warning">Nothing eligible to protect. Choose another selection.</p>}
    </>}
    {(!!review?.entries.length||archive&&!restored)&&<div className="dc-seal">
      {review&&<p>Choose a unique passphrase of at least 16 characters. Save it separately in your password manager. Custody Core cannot recover it.</p>}
      <div className="dc-fields" key={review?'create':'open'}><label>Passphrase<input type="password" autoComplete="off" maxLength={512} ref={pass} disabled={busy}/></label>
        {review&&<label>Repeat passphrase<input type="password" autoComplete="off" maxLength={512} ref={repeat} disabled={busy}/></label>}</div>
      {review&&local&&!storageError&&<label><input type="checkbox" checked={store} onChange={e=>setStore(e.target.checked)}/> Also keep an encrypted copy in this browser profile. Anyone sharing it can see dates and counts. Clearing site data removes it.</label>}
      <button disabled={busy} className="dc-primary" onClick={()=>void run(review?protect:unlock)}><LockKeyhole/>{busy?'Working…':review?'Create encrypted copy':'Verify and unlock'}</button>
    </div>}
    {restored&&<button disabled={busy} className="dc-primary" onClick={()=>void run(async()=>save(await restoredZip(restored),'restored-files.zip'))}><Download/>Restore as ZIP</button>}
    {(review||archive)&&<button disabled={busy} className="dc-link" onClick={reset}>{restored?'Lock and clear selection':'Clear selection'}</button>}
    {local&&storageError&&<p>Browser storage unavailable. Use downloaded copies.</p>}
    {!!copies.length&&<><h2>Saved in this browser</h2>{copies.map(r=><div className="dc-row" key={r.id}><FolderLock/>
      <span><b>{new Date(r.created).toLocaleString()}</b><small>{r.count} files · {bytes(r.bytes)} · {r.id.slice(0,8)}</small></span>
      <button disabled={busy} onClick={()=>void run(async()=>{
        reset();const item=await getCopy(r.id);if(!item)throw Error('This browser copy is no longer available.');
        setArchive({name:filename(item.id),blob:item.blob});
      })}>Open</button>
      <button disabled={busy} aria-label="Remove browser copy" onClick={()=>void run(async()=>{
        if(window.confirm('Remove this browser copy? Make sure you have a verified download first. Originals and downloads stay unchanged.')){
          await removeCopy(r.id);await refresh();
        }
      })}><Trash2/></button></div>)}</>}
  </section>;
}
