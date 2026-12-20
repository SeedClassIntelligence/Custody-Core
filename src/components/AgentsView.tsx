import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, Copy, Check, Download, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { Project } from '../types/custody';
import { IsolatedPanel } from './IsolatedPanel';
import { Agent, connectAgent, changeAgent, fetchAgent, fetchAgents, AgentRecord, fetchAgentRecord } from '../utils/agentsApi';
import { agentBrief, agentFile, makeAgentKey } from '../utils/agentKey';

const KINDS = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'codex', label: 'Codex' },
  { id: 'other', label: 'Another assistant' }
];
const ACCESS = [
  { id: 'propose', label: 'Work on my code', help: 'It can ask to work on the project, and make changes on its own separate branch. Every piece of work waits for your approval first, and nothing reaches the main version without it.' },
  { id: 'observer', label: 'Observe a session', help: 'Read only the sessions you grant in Work sessions. No work requests, pushes or approvals.' },
  { id: 'look_only', label: 'Look only', help: 'It can ask to read the project, but cannot make any changes.' }
] as const;

const ago = (iso: string) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} minutes ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} hours ago`;
  return `${Math.floor(s / 86400)} days ago`;
};

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
      className="inline-flex items-center gap-1.5 text-xs text-indigo-300 hover:text-indigo-200 border border-zinc-700 rounded-lg px-3 py-1.5"
    >
      {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {copied ? 'Copied' : label}
    </button>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The steps: choose, then hand over. The private key exists only in this component's memory until it is closed. */
const Wizard: React.FC<{ project: Project; owner?: boolean; existing: Agent[]; onClose: (connected: boolean) => void }> = ({ project, owner, existing, onClose }) => {
  const [kind, setKind] = useState('claude-code');
  const [access, setAccess] = useState<'propose' | 'look_only' | 'observer'>('propose');
  const label = KINDS.find((k) => k.id === kind)!.label;
  const taken = new Set(existing.map((a) => a.name));
  const unique = (base: string) => {
    if (!taken.has(base)) return base;
    for (let n = 2; n < 100; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
    return base;
  };
  const [name, setName] = useState(unique(`${label} for ${project.name}`));
  const [nameEdited, setNameEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ agent: Agent; file: string; fileName: string; brief: string } | null>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    if (!nameEdited) setName(unique(`${label} for ${project.name}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const key = await makeAgentKey();
      const out = await connectAgent({ name: name.trim(), kind, project_id: project.id, access, public_key: key.publicJwk });
      const fileName = `custody-agent-${kind}.json`;
      setMade({
        agent: out.agent,
        fileName,
        file: agentFile({ origin: window.location.origin, projectId: project.id, projectName: project.name, principalId: out.agent.id, keyId: out.key_id, privateJwk: key.privateJwk }),
        brief: access === 'observer' ? 'Use ' + fileName + ' only with ' + window.location.origin + '. Keep the private key local. Wait for the owner to provide the exact session ID. Follow the session-evidence-observation contract in /api/v2/openapi.json. Read only authorized evidence and report findings to the owner.' : agentBrief({ origin: window.location.origin, projectName: project.name, fileName, canPush: access === 'propose' })
      });
    } catch (err: any) {
      setError(err.message || 'The agent could not be connected.');
    } finally {
      setBusy(false);
    }
  };

  // After it is made, watch for the agent's first sign-in so the owner can see that it works.
  const stop = useRef(false);
  useEffect(() => {
    if (!made || seen) return;
    stop.current = false;
    const timer = setInterval(async () => {
      try {
        const a = await fetchAgent(made.agent.id);
        if (!stop.current && a.last_seen_at) setSeen(true);
      } catch {
        /* keep waiting */
      }
    }, 3000);
    return () => {
      stop.current = true;
      clearInterval(timer);
    };
  }, [made, seen]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm" role="dialog" aria-label="Connect my agent">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl max-w-xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-5 border-b border-zinc-800 bg-zinc-950 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
            <Bot className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-zinc-100">Connect my agent</h2>
            <p className="text-xs text-zinc-400">{project.name}</p>
          </div>
        </div>
        <div className="p-6 overflow-y-auto space-y-5 text-sm">
          {!made ? (
            <form onSubmit={create} className="space-y-4">
              <fieldset className="space-y-1.5">
                <legend className="text-xs text-zinc-400">Which assistant?</legend>
                <div className="flex flex-wrap gap-2">
                  {KINDS.map((k) => (
                    <button type="button" key={k.id} onClick={() => setKind(k.id)} aria-pressed={kind === k.id} className={`text-xs rounded-lg px-3 py-1.5 border ${kind === k.id ? 'border-indigo-500 bg-indigo-950/40 text-white' : 'border-zinc-700 text-zinc-300'}`}>
                      {k.label}
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset className="space-y-1.5">
                <legend className="text-xs text-zinc-400">What may it do?</legend>
                {ACCESS.filter(a => a.id !== 'observer' || owner).map((a) => (
                  <label key={a.id} className={`flex items-start gap-2 border rounded-lg px-3 py-2 cursor-pointer ${access === a.id ? 'border-indigo-500 bg-indigo-950/30' : 'border-zinc-800 bg-zinc-950'}`}>
                    <input type="radio" name="access" checked={access === a.id} onChange={() => setAccess(a.id)} className="mt-1" />
                    <span>
                      <span className="block text-zinc-100">{a.label}</span>
                      <span className="block text-xs text-zinc-400">{a.help}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">A name you will recognise</span>
                <input value={name} maxLength={100} onChange={(e) => (setName(e.target.value), setNameEdited(true))} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100" />
              </label>
              <p className="text-xs text-zinc-500">It will only ever see and work on <strong>{project.name}</strong>. Pausing or disconnecting ends its open sessions. Resuming requires fresh approval.</p>
              {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800 rounded-lg p-3" role="alert">{error}</div>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => onClose(false)} className="text-zinc-300 text-xs px-4 py-2.5">
                  Cancel
                </button>
                <button disabled={busy || !name.trim()} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold px-4 py-2.5 rounded-xl">
                  {busy ? 'Creating...' : 'Create access'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-950/40 border border-amber-800/70 text-amber-200 text-xs" role="alert">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Step 1. Save this file now. It holds the agent's private key and <strong>cannot be shown again</strong> (Custody Core never keeps it). Keep it private: do not put it in the project or share it. If it is lost, disconnect this agent and connect a new one.
                </span>
              </div>
              <button onClick={() => download(made.fileName, made.file)} className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4 py-2.5 rounded-xl">
                <Download className="w-4 h-4" /> Download {made.fileName}
              </button>
              <div className="space-y-2">
                <p className="text-xs text-zinc-300">Step 2. Give your assistant the file, and paste it these instructions (nothing secret in them).</p>
                <pre className="text-[11px] text-zinc-300 bg-zinc-950 border border-zinc-800 rounded-lg p-3 whitespace-pre-wrap break-words max-h-40 overflow-y-auto" data-testid="brief">{made.brief}</pre>
                <CopyButton text={made.brief} label="Copy the instructions" />
              </div>
              <div className="text-xs" role="status">
                {seen ? (
                  <span className="text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" /> {made.agent.name} has connected.
                  </span>
                ) : (
                  <span className="text-zinc-400 flex items-center gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" /> Step 3. Waiting for {made.agent.name} to connect. This shows when it first signs in.
                  </span>
                )}
              </div>
              <div className="flex justify-end">
                <button onClick={() => onClose(true)} className="bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-semibold px-4 py-2.5 rounded-xl">
                  I have saved the file
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const STATUS: Record<Agent['status'], string> = { active: 'Connected', suspended: 'Paused', revoked: 'Disconnected' };


const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A plain-words record of what happened in this agent's sessions. Counts from the project's own records; never a score. */
const RecordPanel: React.FC<{ agentId: string }> = ({ agentId }) => {
  const [rec, setRec] = useState<AgentRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    fetchAgentRecord(agentId).then(
      (r) => live && setRec(r),
      (e) => live && setError(e.message)
    );
    return () => {
      live = false;
    };
  }, [agentId]);
  if (error) return <div className="text-xs text-rose-300" role="alert">{error}</div>;
  if (!rec) return <div className="text-xs text-zinc-500">Loading…</div>;
  if (rec.sessions.total === 0) return <p className="text-xs text-zinc-400">No sessions yet, so there is nothing to show.</p>;
  const c = rec.independent_check;
  const refused = Object.entries(rec.pushes.refused_by_reason).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ');
  return (
    <section aria-label="Track record" className="text-xs text-zinc-300 space-y-1 bg-zinc-900 border border-zinc-800 rounded-lg p-3">
      <div>{plural(rec.sessions.total, 'session')} so far: {Object.entries(rec.sessions.by_status).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`).join(', ')}.</div>
      <div>
        Pushes: {rec.pushes.accepted} accepted, {rec.pushes.refused} refused{refused ? ` (${refused})` : ''}.
      </div>
      <div>
        Questions: {rec.holds.raised_by_agent} raised by the agent, {rec.holds.raised_by_server} raised by the server, {rec.holds.open} still open.
      </div>
      <div>
        Promotions of its work: {rec.promotions.completed} completed, {rec.promotions.pending} waiting, {rec.promotions.rejected} rejected, {rec.promotions.failed} failed.
      </div>
      {c.sessions_checked > 0 && (
        <div>
          Your independent check, on each session's latest work: {c.passed} passed, {c.failed} failed, {c.no_result} with no result yet, {c.nothing_pushed} where nothing was pushed.
        </div>
      )}
      <p className="text-[11px] text-zinc-500 pt-1">{rec.note}</p>
    </section>
  );
};

const AgentRow: React.FC<{ agent: Agent; onChanged: () => void }> = ({ agent, onChanged }) => {
  const [confirming, setConfirming] = useState(false);
  const [showRecord, setShowRecord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (a: 'pause' | 'resume' | 'disconnect') => {
    setBusy(true);
    setError(null);
    try {
      await changeAgent(agent.id, a);
      setConfirming(false);
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm text-zinc-100 font-medium break-words">{agent.name}</div>
          <div className="text-xs text-zinc-500">
            {agent.access === 'observer' ? 'Read-only session observer' : agent.access === 'propose' ? 'Can work on the code (with your approval)' : agent.access === 'look_only' ? 'Can look only' : 'Custom access'} ·{' '}
            {agent.last_seen_at ? `last seen ${ago(agent.last_seen_at)}` : agent.status === 'revoked' ? 'never connected' : 'has not connected yet'}
          </div>
        </div>
        <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border ${agent.status === 'active' ? 'border-emerald-800 text-emerald-300 bg-emerald-950/50' : agent.status === 'suspended' ? 'border-amber-800 text-amber-300 bg-amber-950/50' : 'border-zinc-700 text-zinc-400 bg-zinc-900'}`}>{STATUS[agent.status]}</span>
      </div>
      <div className="text-xs">
        <button onClick={() => setShowRecord(!showRecord)} aria-expanded={showRecord} className="text-indigo-300 hover:text-indigo-200">
          {showRecord ? 'Hide track record' : 'Track record'}
        </button>
      </div>
      {showRecord && <RecordPanel agentId={agent.id} />}
      {agent.status !== 'revoked' && (
        <div className="flex flex-wrap items-center gap-3 text-xs">
          {agent.status === 'active' ? (
            <button disabled={busy} onClick={() => act('pause')} className="text-indigo-300 hover:text-indigo-200">
              Pause
            </button>
          ) : (
            <button disabled={busy} onClick={() => act('resume')} className="text-indigo-300 hover:text-indigo-200">
              Resume
            </button>
          )}
          {confirming ? (
            <span className="flex items-center gap-2 text-zinc-300">
              It will lose access straight away, for good.
              <button disabled={busy} onClick={() => act('disconnect')} className="text-rose-300 font-semibold">
                Disconnect it
              </button>
              <button onClick={() => setConfirming(false)} className="text-zinc-400">
                Cancel
              </button>
            </span>
          ) : (
            <button onClick={() => setConfirming(true)} className="text-rose-300 hover:text-rose-200">
              Disconnect
            </button>
          )}
        </div>
      )}
      {error && <div className="text-xs text-rose-300" role="alert">{error}</div>}
    </li>
  );
};

export const AgentsView: React.FC<{ project: Project; owner?: boolean }> = ({ project, owner }) => {
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wizard, setWizard] = useState(false);
  const load = useCallback(() => {
    fetchAgents(project.id).then((a) => (setAgents(a), setError(null))).catch((e) => setError(e.message));
  }, [project.id]);
  useEffect(load, [load]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white flex items-center gap-2">
            <Bot className="w-5 h-5 text-indigo-400" /> Agents
          </h2>
          <p className="text-xs text-zinc-400 mt-1 max-w-2xl">Connect an AI assistant to this project. It gets its own access, limited to this project, and nothing it does goes live without your approval. You can pause or disconnect it at any time.</p>
        </div>
        <button onClick={() => setWizard(true)} className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4 py-2.5 rounded-xl">
          Connect my agent
        </button>
      </div>
      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded p-3" role="alert">{error}</div>}
      {owner && <IsolatedPanel key={project.id} project={project.id} />}
      {agents && agents.length === 0 && <p className="text-xs text-zinc-500 bg-zinc-950 border border-zinc-800 rounded-xl p-6 text-center">No agents are connected to this project.</p>}
      <ul className="space-y-2">{agents?.map((a) => <AgentRow key={a.id} agent={a} onChanged={load} />)}</ul>
      {wizard && (
        <Wizard owner={owner}
          project={project}
          existing={agents ?? []}
          onClose={() => {
            setWizard(false);
            load();
          }}
        />
      )}
    </div>
  );
};

export default AgentsView;
