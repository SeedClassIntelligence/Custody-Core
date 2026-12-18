import React, {useState} from 'react';
// Only display caller-provided IDs. External context never establishes an identity,
// chooses a project, grants access or determines which session to approve.
export function assignmentIds(value: unknown) {
  if (!value || typeof value !== 'object') return;
  const {queue_seed_id, workcell_id} = value as Record<string, unknown>;
  const safe = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(s);
  if (safe(queue_seed_id) && safe(workcell_id)) return {seed:queue_seed_id, cell:workcell_id};
}

// This local preview has no network or file-writing capabilities. Read only
// the descriptor the owner selected, never its referenced files or commands.
export async function readAssignment(file: File) {
  if (file.size > 128 * 1024) throw Error('Too large');
  const data = JSON.parse(await file.text());
  const ids = assignmentIds(data);
  if (!ids || data.workspace_kind !== 'workcell_browser_ide' ||
      !Array.isArray(data.allowed_paths) || !Array.isArray(data.restricted_paths) ||
      ![...data.allowed_paths,...data.restricted_paths].every(p=>typeof p==='string' && p.length>0 && p.length<=1024))
    throw Error('Unsupported description');
  return {...ids, included:data.allowed_paths.length, restricted:data.restricted_paths.length};
}

export function FolderAssignments({files,count}:{files:File[];count:number}) {
  const [selected,setSelected] = useState(0);
  const [result,setResult] = useState<Awaited<ReturnType<typeof readAssignment>> | null>();
  const [busy,setBusy] = useState(false);
  async function preview() {
    setBusy(true);
    try {setResult(await readAssignment(files[selected]));}
    catch {setResult(null);}
    finally {setBusy(false);}
  }
  return <div className="dc-assignment">
    <b>SRT-1 records stay separate</b>
    <p>Skipped {count} internal files from .srt1. This backup covers the files listed above. It gives assistants no access.</p>
    {files.length>0 && <>
      <p>Found {files.length} WorkCell descriptions. Compare a local description with the Seed and WorkCell shown on a Custody request. These details are unverified and stay in this tab.</p>
      {files.length>1 && <select aria-label="WorkCell description" value={selected} disabled={busy}
          onChange={e=>{setSelected(Number(e.target.value));setResult(undefined);}}>
        {files.map((f,i)=><option key={i} value={i}>{f.webkitRelativePath.split('/')[3]}</option>)}
      </select>}
      <button type="button" disabled={busy} className="dc-link" onClick={preview}>Review local WorkCell</button>
      {result===null && <p role="alert">Could not read this description. Its contents were left out of the backup.</p>}
      {result && <div role="status">Seed {result.seed} · WorkCell {result.cell}
        <p>{result.included} allowed path entries · {result.restricted} restricted path entries</p>
        <small>Only Custody’s approval record can confirm repository access.</small>
      </div>}
    </>}
  </div>;
}
