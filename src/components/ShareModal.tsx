import React, { useState } from 'react';
import { Share2, X, Copy, Check, AlertTriangle } from 'lucide-react';
import { Project } from '../types/custody';
import { createDoor, inviteDeveloper, ServerDoor } from '../utils/api';

interface ShareModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: Project;
  githubConnected: boolean;
  onShared: (door: ServerDoor) => void;
}

const LENGTHS = [
  { days: 7, label: 'One week' },
  { days: 30, label: 'One month' },
  { days: 90, label: 'Three months' },
  { days: 365, label: 'One year' }
];

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2">
      <code className="flex-1 text-[11px] font-mono text-zinc-200 break-all">{text}</code>
      <button
        type="button"
        aria-label="Copy the link"
        onClick={() => {
          void navigator.clipboard?.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
        className="text-zinc-400 hover:text-zinc-100 shrink-0"
      >
        {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

/**
 * Share a project with one person: their email, whether they can only look or also make changes, and for how long. Everything else has a sensible default.
 * Underneath it is the same door as before (they sign an agreement, get their own credential, and it closes by itself), so nothing about the protection is weaker.
 */
export const ShareModal: React.FC<ShareModalProps> = ({ isOpen, onClose, project, githubConnected, onShared }) => {
  const [email, setEmail] = useState('');
  const [level, setLevel] = useState<'read' | 'write'>('write');
  const [days, setDays] = useState(30);
  const [note, setNote] = useState('');
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ email: string; link: string; expires: string } | null>(null);

  if (!isOpen) return null;

  const repos = project.repositories.filter((r) => !skip[r.id]);
  const close = () => {
    setResult(null);
    setError(null);
    setEmail('');
    setNote('');
    setSkip({});
    onClose();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (repos.length === 0) return setError('Choose at least one thing to share.');
    setBusy(true);
    try {
      const door = await createDoor(project.id, {
        developer_email: email.trim(),
        job_description: note.trim() || `Helping with ${project.name}`,
        rights_type: 'contribute',
        expires_at: new Date(Date.now() + days * 86400_000).toISOString(),
        repositories: repos.map((r) => ({ repository_id: r.id, access: level }))
      });
      const invited = await inviteDeveloper(project.id, door.id);
      setResult({ email: email.trim(), link: invited.invite.url, expires: invited.invite.expires_at });
      onShared(invited.door);
    } catch (err: any) {
      setError(err.message || 'It could not be shared.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm" role="dialog" aria-label="Share">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="px-6 py-5 border-b border-zinc-800 bg-zinc-950 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400">
              <Share2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-zinc-100">Share {project.name}</h2>
              <p className="text-xs text-zinc-400">Give one person access. You can end it any time.</p>
            </div>
          </div>
          <button onClick={close} aria-label="Close" className="text-zinc-400 hover:text-zinc-200 p-1.5 rounded-lg hover:bg-zinc-800">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-sm">
          {result ? (
            <div className="space-y-4">
              <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-950/40 border border-amber-800/70 text-amber-200 text-xs">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Send this link to <strong>{result.email}</strong>. It is shown <strong>only once</strong>, works only for that email address, and stops working on {new Date(result.expires).toLocaleDateString()}.
                  Custody Core does not send emails yet.
                </span>
              </div>
              <CopyLine text={result.link} />
              <p className="text-xs text-zinc-400">They open the link, make an account, read the agreement and sign it. Then they can get to work. You will see it appear under Doors.</p>
              <div className="flex justify-end">
                <button onClick={close} className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4 py-2.5 rounded-xl">
                  Done
                </button>
              </div>
            </div>
          ) : !githubConnected ? (
            <p className="text-zinc-300">Connect GitHub first (top bar). Sharing works through it.</p>
          ) : project.repositories.length === 0 ? (
            <p className="text-zinc-300">Add something to this project first, then you can share it.</p>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">Who? Their email address</span>
                <input type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100" />
              </label>
              <fieldset className="space-y-1.5">
                <legend className="text-xs text-zinc-400">What can they do?</legend>
                {([['read', 'Can view', 'They can look at everything but cannot change anything.'], ['write', 'Can edit', 'They can make changes. Their changes stay separate until you accept them.']] as const).map(([v, label, help]) => (
                  <label key={v} className={`flex items-start gap-2 border rounded-lg px-3 py-2 cursor-pointer ${level === v ? 'border-indigo-500 bg-indigo-950/30' : 'border-zinc-800 bg-zinc-950'}`}>
                    <input type="radio" name="level" checked={level === v} onChange={() => setLevel(v)} className="mt-1" />
                    <span>
                      <span className="block text-zinc-100">{label}</span>
                      <span className="block text-xs text-zinc-400">{help}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">For how long?</span>
                <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100">
                  {LENGTHS.map((l) => (
                    <option key={l.days} value={l.days}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <span className="block text-xs text-zinc-500">Access ends by itself after this. You can end it sooner.</span>
              </label>
              {project.repositories.length > 1 && (
                <fieldset className="space-y-1">
                  <legend className="text-xs text-zinc-400">What are you sharing?</legend>
                  {project.repositories.map((r) => (
                    <label key={r.id} className="flex items-center gap-2 text-xs text-zinc-200">
                      <input type="checkbox" checked={!skip[r.id]} onChange={(e) => setSkip({ ...skip, [r.id]: !e.target.checked })} />
                      <span className="font-mono">{r.full_name}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <label className="block space-y-1">
                <span className="text-xs text-zinc-400">What are they helping with? (optional)</span>
                <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={`Helping with ${project.name}`} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100" />
                <span className="block text-xs text-zinc-500">This goes into the agreement they sign.</span>
              </label>
              {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-800 rounded-lg p-3" role="alert">{error}</div>}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={close} className="text-zinc-300 text-xs px-4 py-2.5">
                  Cancel
                </button>
                <button disabled={busy || !email.trim()} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold px-4 py-2.5 rounded-xl">
                  {busy ? 'Sharing...' : 'Share'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default ShareModal;
