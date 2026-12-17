import React, { useEffect, useState } from 'react';
import { Eye } from 'lucide-react';
import type { CustodyEvent } from '../types/custody';
import { fetchObservations, grantObservation, revokeObservation, type ObservationList, type WorkSession } from '../utils/integrationApi';

const labels: Record<string, string> = { session: 'Session details', commits: 'Accepted commits', evidence: 'Full evidence report', source: 'Source file' };
const date = (s: string) => new Date(s).toLocaleString();
const field = 'bg-zinc-950 text-zinc-200 border border-zinc-700 px-2 py-1.5 rounded-md min-w-0';

export function ObservationPanel({ session, reads, onChanged }: {
  session: WorkSession; reads: CustodyEvent[]; onChanged: () => void;
}) {
  const [data, setData] = useState<ObservationList>();
  const [error, setError] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [principal, setPrincipal] = useState('');
  const [duration, setDuration] = useState(60);
  const [report, setReport] = useState(false);
  const [file, setFile] = useState('');
  const [now, setNow] = useState(Date.now);
  const [version, refresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchObservations(session.id).then(list => {
      if (!cancelled) { setData(list); setLoadingError(''); setNow(Date.now()); }
    }).catch(e => { if (!cancelled) setLoadingError(e.message); });
    return () => { cancelled = true; };
  }, [session, version]);
  useEffect(() => {
    const expiries = data?.grants.filter(g => !g.revoked_at).map(g => Date.parse(g.expires_at)).filter(t => t > now);
    if (!expiries?.length) return;
    const t = setTimeout(() => setNow(Date.now()), Math.min(60000, Math.max(10, Math.min(...expiries) - Date.now() + 5)));
    return () => clearTimeout(t);
  }, [now, data]);

  const grants = data?.grants ?? [];
  const choices = data?.observers.filter(o => !grants.some(g => !g.revoked_at && g.principal_id === o.id)) ?? [];
  const chosen = choices.find(o => o.id === principal);
  const active = session.status === 'active';
  const close = () => { setOpen(false); setReport(false); setFile(''); setPrincipal(''); setError(''); };
  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await fn(); close(); refresh(v => v + 1); onChanged(); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  return (
    <section aria-label="Session observers" className="mt-3 rounded-lg border border-cyan-900/70 bg-cyan-950/15 p-3 text-xs text-zinc-300 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Eye className="size-4 text-cyan-300" />
        <h4 className="text-cyan-200 font-semibold">Session observers</h4>
        <span className="text-zinc-400">Read only · {reads.length} recorded {reads.length === 1 ? 'read' : 'reads'}</span>
        {!open && <button type="button" className="ml-auto text-cyan-200 hover:underline" onClick={() => {setOpen(true); refresh(v => v + 1);}}>Grant access</button>}
      </div>
      <p className="text-zinc-400 break-all">Session ID · <code>{session.id}</code></p>
      {(loadingError || error) && <div role="alert" className="text-rose-300">{loadingError || error}</div>}
      {grants.map(g => {
        const expired = Date.parse(g.expires_at) <= now;
        const paused = !data?.observers.some(o => o.id === g.principal_id);
        return <div key={g.id} className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-2">
          <div className="flex-1 min-w-0 break-words">
            <strong>{g.name || g.principal_id}</strong>
            <span className="ml-2 text-zinc-400">{g.revoked_at ? 'Revoked · ' + date(g.revoked_at) : expired ? 'Expired' : (paused ? 'Unavailable · ' : '') + 'Expires ' + date(g.expires_at)}</span>
            <p className="mt-1">Details and commits{g.include_evidence && ' · Full evidence report'}{g.source_path && ' · ' + g.source_path + (active ? '' : ' (file access ended)')}</p>
          </div>
          {!g.revoked_at && <button disabled={busy} className="text-rose-300 hover:underline" onClick={() => run(() => revokeObservation(g.id))}>Revoke access</button>}
        </div>;
      })}
      {open && <form className="space-y-3 border-t border-zinc-800 pt-3" onSubmit={e => {
        e.preventDefault();
        if (!chosen || busy || loadingError) return;
        void run(() => grantObservation({ principal_id: chosen.id, work_session_id: session.id,
          expires_at: new Date(Date.now() + duration * 60000).toISOString(), include_evidence: report,
          ...(active && file.trim() ? { source_path: file.trim() } : {}) }));
      }}>
        <p>Only the workspace owner can share this session. The observer can read its details, external context and accepted commits. It cannot push, approve or promote work.</p>
        {choices.length ? <>
          <div className="flex flex-wrap gap-2">
            <select aria-label="Observer" className={field} value={principal} onChange={e => setPrincipal(e.target.value)} required>
              <option value="">Choose an observer</option>
              {choices.map(o => <option key={o.id} value={o.id}>{o.name} · {o.id.slice(0,8)}</option>)}
            </select>
            <select aria-label="Access duration" className={field} value={duration} onChange={e => setDuration(Number(e.target.value))}>
              <option value={15}>15 minutes</option><option value={60}>1 hour</option><option value={240}>4 hours</option><option value={1440}>24 hours</option>
            </select>
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={report} onChange={e => setReport(e.target.checked)} /> Include full evidence report and submitted payloads</label>
          {active && <label className="flex flex-wrap items-center gap-2">One optional text file
            <input className={field + ' flex-1'} placeholder="src/example.ts" value={file} onChange={e => setFile(e.target.value)} />
          </label>}
          <p className="text-zinc-400">Source is off by default. A named file is readable only at accepted commits while this session is active. Every read is logged.</p>
          <button disabled={!chosen || busy || !!loadingError} className="mr-4 bg-cyan-800 hover:bg-cyan-700 disabled:opacity-50 text-white px-3 py-1.5 rounded-md">Grant read-only access</button>
        </> : <p>{data ? 'No eligible observer. Connect one in Agents using “Observe a session”, or revoke an existing grant before reissuing it.' : 'Loading observers…'}</p>}
        <button type="button" onClick={close}>Cancel</button>
      </form>}
      {!!reads.length && <ol aria-label="Recorded reads" className="space-y-1 max-h-44 overflow-auto border-t border-zinc-800 pt-2">
        {reads.map(r => <li className="flex justify-between flex-wrap gap-x-2" key={r.seq}>
          <span className="break-all">{grants.find(g => g.id === r.payload.grant_id)?.name || r.payload.principal_id} · {labels[r.payload.resource] || r.payload.resource} {r.payload.path} {r.payload.commit?.slice(0,8)}</span>
          <span className="text-zinc-400">#{r.seq} · {date(r.timestamp)}</span>
        </li>)}
      </ol>}
    </section>
  );
}
