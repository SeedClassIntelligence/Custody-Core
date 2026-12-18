import React, { useCallback, useEffect, useState } from 'react';
import { History as HistoryIcon, RotateCcw, AlertTriangle, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import { Project } from '../types/custody';
import { History, Version, VersionDetail, fetchHistory, fetchVersion, restoreVersion } from '../utils/historyApi';

const CHANGE_WORD: Record<string, string> = { added: 'Added', changed: 'Changed', removed: 'Removed', renamed: 'Renamed', copied: 'Copied' };

/** "3 hours ago" for recent things, the date for older ones. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} minute${Math.floor(s / 60) === 1 ? '' : 's'} ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hour${Math.floor(s / 3600) === 1 ? '' : 's'} ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} day${Math.floor(s / 86400) === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString();
}

const VersionRow: React.FC<{
  projectId: string;
  repositoryId: string;
  history: History;
  version: Version;
  byCommit: Map<string, Version>;
  onRestored: (message: string) => void;
}> = ({ projectId, repositoryId, history, version, byCommit, onRestored }) => {
  const [detail, setDetail] = useState<VersionDetail | null>(null);
  const [open, setOpen] = useState(false);
  const [file,setFile]=useState<string|null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const from = version.restored_from ? byCommit.get(version.restored_from) : undefined;
  const busyNow = history.in_flight.sessions + history.in_flight.doors;

  const toggle = async () => {
    setOpen(!open);
    if (!open && !detail) {
      try {
        setDetail(await fetchVersion(projectId, repositoryId, version.commit));
      } catch (e: any) {
        setError(e.message);
      }
    }
  };

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = file!==null ? await restoreVersion(projectId,repositoryId,version.commit,history.head,file) : await restoreVersion(projectId, repositoryId, version.commit, history.head);
      setConfirming(false);
      if (result?.review) return onRestored("Restore waiting in Code Home → Review changes (#" + result.review.number + "). Your main version has not changed. Finish the review after tests pass.");
      if(file!==null) return onRestored('Restored '+file+'. All other files stayed the same.');
      onRestored(`Restored: the project now has the files it had at "${version.summary}". Nothing was deleted. To undo this, restore the version just above it in the list.`);
    } catch (e: any) {
      setError(e.code === 'head_moved' ? `${e.message}` : e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`bg-zinc-950 border rounded-xl p-4 ${version.is_current ? 'border-indigo-700/70' : 'border-zinc-800'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button onClick={toggle} aria-expanded={open} className="text-left flex-1 min-w-0 flex items-start gap-2">
          {open ? <ChevronDown className="w-4 h-4 mt-0.5 text-zinc-500 shrink-0" /> : <ChevronRight className="w-4 h-4 mt-0.5 text-zinc-500 shrink-0" />}
          <span className="min-w-0">
            <span className="block text-sm text-zinc-100 font-medium break-words">{version.summary || '(no description)'}</span>
            <span className="block text-xs text-zinc-500">
              {version.author} · <span title={new Date(version.at).toLocaleString()}>{ago(version.at)}</span>
              {version.session_id && <> · made by an automated assistant</>}
            </span>
            {version.restored_from && (
              <span className="block text-xs text-amber-300/90">Brought back the files from {from ? `"${from.summary}"` : `version ${version.restored_from.slice(0, 7)}`}</span>
            )}
          </span>
        </button>
        <div className="flex items-center gap-2 shrink-0">
          {version.is_current ? (
            <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border border-indigo-700 bg-indigo-950/60 text-indigo-300">Current</span>
          ) : (
            !confirming && (
              <button onClick={() => {setFile(null);setConfirming(true);}} className="text-xs text-indigo-300 hover:text-indigo-200 border border-zinc-700 hover:border-indigo-600 rounded-lg px-3 py-1.5 flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5" /> Restore this version
              </button>
            )
          )}
        </div>
      </div>

      {open && (
        <div className="mt-3 pl-6 text-xs space-y-1">
          {!detail && !error && <div className="text-zinc-500">Loading...</div>}
          {detail && detail.files.length === 0 && <div className="text-zinc-500">No files changed.</div>}
          {detail?.files.map((f, i) => (
            <div key={i} className="font-mono text-zinc-300">
              <span className="font-sans text-zinc-500 inline-block w-16">{CHANGE_WORD[f.change] ?? f.change}</span>
              {f.from ? `${f.from} → ` : ''}
              {f.path}
              {!version.is_current && !busy && f.change!=='removed' && <button className="ml-3 text-indigo-300 font-sans" onClick={()=>{setFile(f.path);setConfirming(true);}}>Restore only this file</button>}
            </div>
          ))}
          {detail && detail.total_files > detail.files.length && <div className="text-zinc-500">...and {detail.total_files - detail.files.length} more files.</div>}
        </div>
      )}

      {confirming && (
        <div className="mt-3 border-t border-zinc-800 pt-3 space-y-3 text-xs" role="alert">
          <div className="flex items-start gap-2 text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <label className="flex items-center gap-2 mb-2"><input type="checkbox" disabled={busy} checked={file!==null} onChange={e=>setFile(e.target.checked?'':null)} />Restore just one file</label>
              {file!==null ? <>
                <input aria-label="File path" className="w-full bg-zinc-950 border border-zinc-700 rounded p-2 font-mono text-zinc-100" placeholder="e.g. src/home.ts" disabled={busy} value={file} onChange={e=>setFile(e.target.value)} />
                <p>Only this file will come back from “{version.summary}”. Other files stay as they are. Protected projects still require review.</p>
              </> : <p>
                Protected repositories require a review and passing tests in Code Home. This puts the project's files back exactly as they were at <strong>"{version.summary}"</strong> ({ago(version.at)}). Everything made since then is replaced in the current files, but <strong>nothing is deleted</strong>: it all stays in the list, and you can restore any of it later.
              </p>}
              <p>Custody will save a verified restore point first.</p>
              {busyNow > 0 && (
                <p>
                  Work is in progress on this project ({history.in_flight.sessions} automated session{history.in_flight.sessions === 1 ? '' : 's'}, {history.in_flight.doors} shared access{history.in_flight.doors === 1 ? '' : 'es'}). Changes people were about to add may no longer fit and would need to be started again.
                </p>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <button disabled={busy || (file!==null && !file.trim())} onClick={restore} className="bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold px-3 py-1.5 rounded-lg">
              {busy ? 'Restoring...' : file!==null?'Restore this file':'Yes, restore it'}
            </button>
            <button disabled={busy} onClick={() => setConfirming(false)} className="text-zinc-400 px-3 py-1.5">
              Cancel
            </button>
          </div>
        </div>
      )}
      {error && <div className="mt-2 text-xs text-rose-300" role="alert">{error}</div>}
    </li>
  );
};

export const HistoryView: React.FC<{ project: Project }> = ({ project }) => {
  const [repoId, setRepoId] = useState(project.repositories[0]?.id ?? '');
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(
    async (skip = 0) => {
      if (!repoId) return;
      setLoading(true);
      try {
        const h = await fetchHistory(project.id, repoId, { limit: 30, skip });
        setHistory((prev) => (skip > 0 && prev ? { ...h, versions: [...prev.versions, ...h.versions] } : h));
        setError(null);
      } catch (e: any) {
        setError(e.message);
      } finally {
        setLoading(false);
      }
    },
    [project.id, repoId]
  );
  useEffect(() => {
    setHistory(null);
    setDone(null);
    void load();
  }, [load]);

  const byCommit = new Map((history?.versions ?? []).map((v) => [v.commit, v]));

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-white flex items-center gap-2">
          <HistoryIcon className="w-5 h-5 text-indigo-400" /> History
        </h2>
        <p className="text-xs text-zinc-400 mt-1 max-w-2xl">Every version of the project, newest first. If something went wrong, pick the last good version and restore it. Nothing is ever deleted by doing so.</p>
      </div>
      {project.repositories.length > 1 && (
        <label className="block text-xs text-zinc-400">
          Showing
          <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className="mt-1 sm:mt-0 sm:ml-2 block sm:inline-block w-full sm:w-auto max-w-full bg-zinc-900 border border-zinc-700 rounded px-2 py-1 text-zinc-200">
            {project.repositories.map((r) => (
              <option key={r.id} value={r.id}>
                {r.full_name}
              </option>
            ))}
          </select>
        </label>
      )}
      {project.repositories.length === 0 && <p className="text-xs text-zinc-500">Nothing has been added to this project yet.</p>}
      {done && (
        <div className="flex items-start gap-2 text-xs text-emerald-200 bg-emerald-950/40 border border-emerald-800 rounded-lg p-3" role="status">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> {done}
        </div>
      )}
      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded p-3" role="alert">{error}</div>}
      {loading && !history && <p className="text-xs text-zinc-500">Loading...</p>}
      {history && (
        <>
          <ul className="space-y-2">
            {history.versions.map((v) => (
              <VersionRow
                key={v.commit}
                projectId={project.id}
                repositoryId={repoId}
                history={history}
                version={v}
                byCommit={byCommit}
                onRestored={(m) => {
                  setDone(m);
                  void load();
                }}
              />
            ))}
          </ul>
          {history.has_more && (
            <button disabled={loading} onClick={() => load(history.versions.length)} className="text-xs text-indigo-300 hover:text-indigo-200">
              {loading ? 'Loading...' : 'Show older versions'}
            </button>
          )}
        </>
      )}
    </div>
  );
};

export default HistoryView;
