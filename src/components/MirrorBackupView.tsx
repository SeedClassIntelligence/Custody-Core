import React, { useState, useEffect } from 'react';
import { HardDrive, Download, Loader2 } from 'lucide-react';
import { Project } from '../types/custody';
import { generateExportZip, ExportManifest } from '../utils/zipExport';
import { fetchProjectEvents, fetchSnapshots, downloadSnapshot, checkRecoveryPoint, type Snapshot } from '../utils/api';

function RecoveryPoints({id}:{id:string}) {
  const [points,setPoints]=useState<Snapshot[]|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState('');
  const [more,setMore]=useState(false);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let live=true;
    const load=()=>fetchSnapshots(id).then(list=>{if(live){setPoints(list);setError('');}})
      .catch(()=>{if(live)setError('Could not load recovery points. Try refreshing the page.');});
    void load();
    const timer=setInterval(()=>{if(!document.hidden)void load();},60000);
    return ()=>{live=false;clearInterval(timer);};
  },[id]);
  async function run(s:Snapshot,action:'check'|'locked'|'portable') {
    setBusy(s.id);setNotice('');
    try {
      if(action==='check') {
        await checkRecoveryPoint(id,s.id);
        setNotice('The server copy opened and matched its original record.');
      } else {
        await downloadSnapshot(id,s,{locked:action==='locked'});
        setNotice('Download prepared. Keep the file somewhere you control.');
      }
    } catch(err:any) { setNotice(err.message || 'Unable to complete this action.'); }
    finally { setBusy(''); await fetchSnapshots(id).then(setPoints).catch(()=>setError('Refresh to see current status.')); }
  }
  const label:Record<string,string>={before_restore:'Before restoring',before_merge:'Before merging',before_branch_removal:'Before removing a branch',before_promotion:'Before adding approved work',door_closed:'When access ended'};
  const status:Record<string,string>={verified:'Verified',repaired:'Repaired and verified',missing:'Missing',mismatch:'Contents changed',unreadable:'Cannot open',unconfigured:'No automatic copy set up',unavailable:'Storage unavailable',damaged:'Cannot verify this copy'};
  return <section className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 space-y-4 text-xs text-zinc-300">
    <h2 className="flex gap-2 items-center font-bold text-lg text-zinc-100"><HardDrive size={20}/> Code recovery points</h2>
    <p>Custody saves the affected version before a restore, merge, approved code update or branch removal. It checks backups daily and retries failed checks every five minutes while the service is running.</p>
    <details><summary className="cursor-pointer text-indigo-300">How to recover without Custody Core</summary>
      <p className="mt-2">Save an offline copy to a private drive. It contains readable code and history. With Git installed, open a terminal in that folder and run <code>git clone "your-file.bundle" recovered</code> using the downloaded file name.</p>
      <p className="mt-2">Locked copies need the matching vault key and recovery tool. Keep them separately. Automatic copies require an owner drive configured on the server.</p>
    </details>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    {notice && <p role="status" className="text-amber-200">{notice}</p>}
    {!points && !error && <p>Looking for saved copies…</p>}
    {points?.length===0 && <p>No saved copies yet.</p>}
    {points?.slice(0,more?undefined:5).map(s=><article key={s.id} className="border-t border-zinc-800 pt-4 space-y-2">
      <h3 className="text-white font-semibold break-all">{s.full_name} · {label[s.trigger]??s.trigger?.replaceAll('_',' ')??'Saved version'}</h3>
      <p>{new Date(s.created_at).toLocaleString()} · {Object.values(s.refs??{})[0]?.slice(0,10)} · {(s.size_bytes/1024).toFixed(1)} KB</p>
      <p>Server · {status[s.primary_state??'']??'Waiting for check'}</p>
      <p className={s.owner_state==='verified'?'text-emerald-300':'text-amber-200'}>Your drive · {status[s.owner_state??'']??'Waiting for check'}</p>
      {s.checked_at && <p>Checked {new Date(s.checked_at).toLocaleString()}</p>}
      <details><summary className="cursor-pointer">File fingerprint</summary><code className="break-all">SHA-256 {s.sha256}</code></details>
      <div className="flex flex-wrap gap-3 text-indigo-300">
        <button disabled={!!busy} onClick={()=>run(s,'check')}>{busy===s.id?'Working…':'Check now'}</button>
        <button disabled={!!busy} onClick={()=>run(s,'locked')}>Save locked copy</button>
        <button disabled={!!busy} onClick={()=>run(s,'portable')}>Save offline copy (unencrypted)</button>
      </div>
    </article>)}
    {!!points && points.length>5 && <button onClick={()=>setMore(!more)}>{more?'Show fewer':'See all saved copies'}</button>}
  </section>;
}

interface MirrorBackupViewProps {
  project: Project;
}

export const MirrorBackupView: React.FC<MirrorBackupViewProps> = ({ project }) => {
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [lastExportManifest, setLastExportManifest] = useState<ExportManifest | null>(null);

  const handleExport = async () => {
    setIsExporting(true);
    setExportError(null);
    try {
      // The event log comes from the server, never from the browser.
      const events = await fetchProjectEvents(project.id);
      const { blob, manifest, filename } = await generateExportZip({ project, events });
      setLastExportManifest(manifest);

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setExportError(err.message || 'The export could not be created.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <RecoveryPoints key={project.id} id={project.id}/>
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-5">
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-zinc-100">Export project records</h2>
          <p className="text-xs text-zinc-400 leading-relaxed max-w-2xl">
            Downloads your project record and its full event log, with a manifest listing the SHA-256 hash of each file.
            Save your code separately from Code recovery points above.
          </p>
        </div>
        <button
          onClick={handleExport}
          disabled={isExporting}
          className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold px-5 py-3 rounded-xl flex items-center gap-2 transition-colors shrink-0"
        >
          {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
          <span>{isExporting ? 'Preparing...' : 'Export Records'}</span>
        </button>
      </div>

      {exportError && (
        <div className="p-4 bg-rose-950/50 border border-rose-800 rounded-xl text-xs text-rose-200">{exportError}</div>
      )}

      {lastExportManifest && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-zinc-300 font-semibold text-xs uppercase tracking-wider">
            <span>Manifest included in the file you just downloaded</span>
          </div>
          <pre className="p-4 bg-zinc-900 rounded-xl text-xs font-mono text-zinc-300 overflow-x-auto max-h-60 leading-relaxed border border-zinc-800">
            {JSON.stringify(lastExportManifest, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
};
