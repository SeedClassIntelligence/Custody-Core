import { ObservationPanel } from './ObservationPanel';
import type { CustodyEvent } from '../types/custody';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GitPullRequest, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import {
  WorkSession, EvidenceReport, Contribution, Attestation, Promotion, Authority,
  waitingApprovals, fetchWorkSessions, approveWorkSession, rejectWorkSession, fetchEvidence, fetchAttribution, fetchAttestations, deliverAttestation, attestationStatementToSign,
  fetchSessionPromotions, requestPromotion, approvePromotion, rejectPromotion, fetchAuthorities, Hold, clearHold, fetchHolds } from '../utils/integrationApi';

const STATUS_STYLE: Record<string, string> = {
  requested: 'bg-amber-950/60 text-amber-300 border-amber-800',
  approved: 'bg-sky-950/60 text-sky-300 border-sky-800',
  provisioning: 'bg-sky-950/60 text-sky-300 border-sky-800',
  active: 'bg-emerald-950/60 text-emerald-300 border-emerald-800',
  awaiting_evidence: 'bg-indigo-950/60 text-indigo-300 border-indigo-800',
  completed: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  rejected: 'bg-rose-950/60 text-rose-300 border-rose-800',
  closed: 'bg-zinc-800 text-zinc-400 border-zinc-700',
  expired: 'bg-zinc-800 text-zinc-400 border-zinc-700'
};
const STATUS_TEXT: Record<string, string> = {
  requested: 'Waiting for your approval',
  approved: 'Approved',
  provisioning: 'Being set up',
  active: 'Running',
  awaiting_evidence: 'Waiting for evidence',
  completed: 'Completed',
  rejected: 'Rejected',
  closed: 'Closed',
  expired: 'Expired'
};
const PROMOTION_STATUS_TEXT: Record<string, string> = {
  pending: 'Waiting for your approval',
  approved: 'Approved · check Code Home',
  completed: 'Done: the default branch moved',
  rejected: 'Rejected',
  failed: 'Did not happen'
};
const FAILURE_TEXT: Record<string, string> = {
  review_declined: 'The owner closed this review without merging.',
  review_unavailable: 'Check Code Home for changed rules or missing GitHub permissions.',
  session_not_running: 'The session is no longer running.',
  evidence_not_ready: 'The evidence was no longer ready when the branch was about to move.',
  provider_unavailable: 'The repository host could not be reached or refused access.',
  default_branch_changed: 'The default branch is no longer the one this session started from.',
  commit_missing: 'The gateway no longer holds that commit.',
  not_fast_forward: 'The commit would not be a straight continuation of the default branch.'
};

const short = (s?: string | null) => (s ? s.slice(0, 8) : '');
const when = (s?: string | null) => (s ? new Date(s).toLocaleString() : '');

export const StatusBadge: React.FC<{ status: string; texts?: Record<string, string> }> = ({ status, texts = STATUS_TEXT }) => (
  <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border ${STATUS_STYLE[status] ?? STATUS_STYLE.closed}`}>{texts[status] ?? status}</span>
);

/** Runs an action, showing its failure as text. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e: any) {
      setError(e?.message ?? String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run };
}

// --- Evidence ----------------------------------------------------------------------------------------------------

const REQ_STATE_TEXT: Record<string, string> = {
  satisfied: 'Met',
  failed: 'Failed',
  inconclusive: 'Inconclusive',
  missing: 'Not delivered yet',
  stale: 'Too old',
  issuer_unavailable: 'Its issuer or key was revoked'
};

const EvidencePanel: React.FC<{ report: EvidenceReport | null; session: WorkSession }> = ({ report, session }) => {
  const reqs = session.evidence_requirements ?? [];
  return (
    <section className="space-y-2" aria-label="Evidence">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Evidence</h4>
      {reqs.length === 0 && <p className="text-xs text-zinc-500">This session was started with no evidence requirements, so nothing gates a promotion.</p>}
      {reqs.map((r, i) => {
        const ev = report?.evaluation?.requirements?.find((x) => x.evidence_type === r.type && x.issuer_principal_id === r.issuer_principal_id);
        return (
          <div key={i} className="bg-zinc-900 border border-zinc-800 rounded px-2.5 py-2 text-xs space-y-1">
            <div className="flex justify-between gap-2">
              <span className="font-mono text-zinc-200">{r.type}</span>
              <span className={ev?.state === 'satisfied' ? 'text-emerald-300' : 'text-zinc-400'}>{ev ? REQ_STATE_TEXT[ev.state ?? ''] ?? ev.state : 'No commit pushed yet'}</span>
            </div>
            <div className="text-zinc-500">
              {r.required ? 'Required' : 'Optional'} · issuer {short(r.issuer_principal_id)} · {r.tied_to_commit ? 'tied to the exact commit' : 'any commit'}
            </div>
            {r.issuer_is_requester && (
              <div className="flex items-start gap-1.5 text-amber-300" role="alert">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                <span>The requester is also the one who issues this evidence. The same system is checking its own work.</span>
              </div>
            )}
          </div>
        );
      })}
      {report?.evaluation && (
        <p className={`text-xs font-medium ${report.evaluation.ready ? 'text-emerald-300' : 'text-amber-300'}`}>
          {report.evaluation.ready ? `Ready for commit ${short(report.evaluation.commit)}` : 'Not ready: required evidence is missing or failed.'}
        </p>
      )}
    </section>
  );
};

// --- Attribution -------------------------------------------------------------------------------------------------

const AttributionPanel: React.FC<{ items: Contribution[] | null }> = ({ items }) => (
  <section className="space-y-2" aria-label="Attribution">
    <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Who wrote what</h4>
    {items && items.length === 0 && <p className="text-xs text-zinc-500">Nothing pushed yet.</p>}
    {items?.map((c, i) => (
      <div key={i} className="bg-zinc-900 border border-zinc-800 rounded px-2.5 py-2 text-xs space-y-0.5">
        <div className="font-mono text-zinc-200">{short(c.commit)}</div>
        <div className="text-zinc-400">
          Author: {String(c.author?.executor?.display_name ?? c.author?.executor?.type ?? c.author?.kind ?? 'unknown')} (set by the gateway, not by the commit)
        </div>
        {c.declared_author?.value && <div className="text-zinc-500">The commit claims: {c.declared_author.value} (not trusted)</div>}
      </div>
    ))}
  </section>
);

// --- Attestations --------------------------------------------------------------------------------------------------

const AttestationPanel: React.FC<{ projectId: string; session: WorkSession; items: Attestation[] | null; onChanged: () => void }> = ({ projectId, session, items, onChanged }) => {
  const [authorities, setAuthorities] = useState<Authority[]>([]);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ authority_id: '', claim: '', subject_commit: '', issued_at: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), payload: '', signature: '' });
  const [statement, setStatement] = useState('');
  const { busy, error, run } = useAction();
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (open) fetchAuthorities().then((a) => setAuthorities(a.filter((x) => !x.revoked_at))).catch(() => setAuthorities([]));
  }, [open]);

  useEffect(() => {
    let cancelled = false;
    setFormError(null);
    if (!form.authority_id || !form.claim || !/^[0-9a-f]{40}$/.test(form.subject_commit)) return setStatement('');
    let payload: Record<string, unknown> | undefined;
    try {
      payload = form.payload.trim() ? JSON.parse(form.payload) : undefined;
      if (payload !== undefined && (typeof payload !== 'object' || payload === null || Array.isArray(payload))) throw new Error('not an object');
    } catch {
      setFormError('The payload must be a JSON object, or empty.');
      return setStatement('');
    }
    attestationStatementToSign({ authority_id: form.authority_id, work_session_id: session.id, claim: form.claim, subject_commit: form.subject_commit, issued_at: form.issued_at, payload })
      .then((s) => !cancelled && setStatement(s))
      .catch(() => !cancelled && setStatement(''));
    return () => {
      cancelled = true;
    };
  }, [form.authority_id, form.claim, form.subject_commit, form.issued_at, form.payload, session.id]);

  const authority = authorities.find((a) => a.id === form.authority_id);
  const submit = async () => {
    const ok = await run(async () => {
      await deliverAttestation(projectId, session.id, {
        authority_id: form.authority_id,
        claim: form.claim,
        subject_commit: form.subject_commit,
        issued_at: form.issued_at,
        ...(form.payload.trim() ? { payload: JSON.parse(form.payload) } : {}),
        signature: { algorithm: (authority?.algorithm as 'Ed25519' | 'ES256') ?? 'Ed25519', value: form.signature.trim() }
      });
    });
    if (ok) {
      setOpen(false);
      setForm({ ...form, signature: '' });
      onChanged();
    }
  };

  return (
    <section className="space-y-2" aria-label="Attestations">
      <div className="flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Attestations</h4>
        <button className="text-xs text-indigo-400 hover:text-indigo-300" onClick={() => setOpen(!open)}>
          {open ? 'Cancel' : 'Deliver an attestation'}
        </button>
      </div>
      {items && items.length === 0 && <p className="text-xs text-zinc-500">None delivered.</p>}
      {items?.map((a) => (
        <div key={a.id} className="bg-zinc-900 border border-zinc-800 rounded px-2.5 py-2 text-xs flex flex-wrap justify-between gap-1">
          <span className="font-mono text-zinc-200">{a.claim}</span>
          <span className="text-zinc-400">
            by {a.authority?.name ?? short(a.authority?.id)}
            {a.authority?.active === false ? ' (revoked since)' : ''} · commit {short(a.subject_commit)}
          </span>
        </div>
      ))}
      {open && (
        <div className="bg-zinc-900 border border-zinc-800 rounded p-3 space-y-2 text-xs">
          <p className="text-zinc-400">
            An attestation is a statement a signing authority you registered has signed. Sign the text shown below with that authority's key, then paste the signature.
          </p>
          <label className="block">
            <span className="text-zinc-400">Authority</span>
            <select className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1" value={form.authority_id} onChange={(e) => setForm({ ...form, authority_id: e.target.value })}>
              <option value="">Choose...</option>
              {authorities.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.algorithm})
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-zinc-400">Claim (for example security_review.passed)</span>
            <input className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono" value={form.claim} onChange={(e) => setForm({ ...form, claim: e.target.value })} />
          </label>
          <label className="block">
            <span className="text-zinc-400">Commit (full 40-character id)</span>
            <input className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono" value={form.subject_commit} onChange={(e) => setForm({ ...form, subject_commit: e.target.value.trim() })} />
          </label>
          <label className="block">
            <span className="text-zinc-400">Issued at (UTC, whole seconds)</span>
            <input className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono" value={form.issued_at} onChange={(e) => setForm({ ...form, issued_at: e.target.value.trim() })} />
          </label>
          <label className="block">
            <span className="text-zinc-400">Payload (JSON object, optional)</span>
            <textarea className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono" rows={2} value={form.payload} onChange={(e) => setForm({ ...form, payload: e.target.value })} />
          </label>
          {statement && (
            <div>
              <div className="text-zinc-400">Text to sign (the exact bytes, UTF-8)</div>
              <code data-testid="statement" className="block mt-1 bg-zinc-950 border border-zinc-800 rounded px-2 py-1 font-mono text-[11px] text-zinc-300 break-all select-all">
                {statement}
              </code>
            </div>
          )}
          <label className="block">
            <span className="text-zinc-400">Signature (base64url, 64 bytes)</span>
            <input className="mt-1 w-full bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono" value={form.signature} onChange={(e) => setForm({ ...form, signature: e.target.value })} />
          </label>
          {(formError || error) && <div className="text-rose-300" role="alert">{formError || error}</div>}
          <button
            disabled={busy || !statement || !form.signature.trim()}
            onClick={submit}
            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-semibold px-3 py-1.5 rounded"
          >
            {busy ? 'Checking...' : 'Record attestation'}
          </button>
        </div>
      )}
    </section>
  );
};

// --- Promotions ----------------------------------------------------------------------------------------------------

const PromotionPanel: React.FC<{ projectId: string; session: WorkSession; items: Promotion[] | null; onChanged: () => void }> = ({ projectId, session, items, onChanged }) => {
  const [commit, setCommit] = useState('');
  const [reason, setReason] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const running = session.status === 'active' || session.status === 'awaiting_evidence';
  return (
    <section className="space-y-2" aria-label="Promotions">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Promotion to the default branch</h4>
      {items && items.length === 0 && <p className="text-xs text-zinc-500">No promotion requested.</p>}
      {items?.map((p) => (
        <div key={p.id} className="bg-zinc-900 border border-zinc-800 rounded px-2.5 py-2 text-xs space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-zinc-200">
              {short(p.commit)} → {p.target_branch ?? 'default branch'}
            </span>
            <StatusBadge status={p.status} texts={PROMOTION_STATUS_TEXT} />
          </div>
          {p.status === 'approved' && <p className="text-sky-300">For protected work, finish the review in Code Home after tests pass. Approval alone does not confirm delivery.</p>}
          {p.status === 'failed' && <div className="text-rose-300">{FAILURE_TEXT[p.failure_code ?? ''] ?? p.failure_code ?? 'It failed.'}</div>}
          {p.status === 'rejected' && p.rejected_reason && <div className="text-zinc-400">Reason: {p.rejected_reason}</div>}
          {p.status === 'completed' && <div className="text-zinc-500">Previous tip {short(p.previous_tip)}. Moved {when(p.completed_at)}.</div>}
          {p.status === 'pending' && (
            <div className="space-y-2 pt-1">
              {confirmId === p.id ? (
                <div className="space-y-2">
                  <div className="flex items-start gap-1.5 text-amber-300" role="alert">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
                    <span>On protected repositories, approval opens a proposal in Code Home → Review changes. Otherwise it moves the repository's default branch immediately.</span>
                  </div>
                  <div className="flex gap-2">
                    <button disabled={busy} className="bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold px-3 py-1.5 rounded" onClick={async () => (await run(() => approvePromotion(projectId, p.id))) && (setConfirmId(null), onChanged())}>
                      {busy ? 'Moving...' : 'Move the default branch'}
                    </button>
                    <button className="text-zinc-400 px-3 py-1.5" onClick={() => setConfirmId(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 items-center">
                  <button className="bg-emerald-800 hover:bg-emerald-700 text-white px-3 py-1.5 rounded font-medium" onClick={() => setConfirmId(p.id)}>
                    Approve
                  </button>
                  <input aria-label="Reason for rejecting" placeholder="Reason (optional)" className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1" value={reason} onChange={(e) => setReason(e.target.value)} />
                  <button disabled={busy} className="text-rose-300 hover:text-rose-200" onClick={async () => (await run(() => rejectPromotion(projectId, p.id, reason))) && (setReason(''), onChanged())}>
                    Reject
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ))}
      {running && (
        <div className="flex flex-wrap gap-2 items-center text-xs pt-1">
          <input aria-label="Commit to promote" placeholder="Commit (blank: the newest)" className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono w-64" value={commit} onChange={(e) => setCommit(e.target.value.trim())} />
          <button disabled={busy} className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold px-3 py-1.5 rounded" onClick={async () => (await run(() => requestPromotion(projectId, session.id, commit || undefined))) && (setCommit(''), onChanged())}>
            Request a promotion
          </button>
        </div>
      )}
      {error && <div className="text-xs text-rose-300" role="alert">{error}</div>}
    </section>
  );
};


// --- Holds -----------------------------------------------------------------------------------------------------------

const HOLD_SOURCE: Record<Hold['source'], string> = {
  agent: 'Raised by the assistant',
  protocol_path_refused: 'Raised by the server: a push tried to change the protocol\'s own files',
  gate_failed: 'Raised by the server: your independent check reported a failure'
};

/** Questions the session may not answer for itself. While one is open the session cannot be promoted; only you (or an admin) can answer it, with a note. */
const HoldsPanel: React.FC<{ projectId: string; session: WorkSession; onChanged: () => void }> = ({ projectId, session, onChanged }) => {
  const [holds, setHolds] = useState<Hold[] | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const load = useCallback(() => {
    let cancelled = false;
    fetchHolds(projectId, { sessionId: session.id }).then((hs) => !cancelled && setHolds(hs)).catch(() => !cancelled && setHolds([]));
    return () => { cancelled = true; };
  }, [projectId, session]);
  useEffect(load, [load]);
  if (!holds || holds.length === 0) return null;
  const open = holds.filter((h) => h.status === 'open');
  return (
    <section aria-label="Holds" className="space-y-2">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Questions waiting for you ({open.length} open)</h4>
      {open.length > 0 && <p className="text-xs text-amber-200">This session cannot be promoted until each open question below is answered.</p>}
      {holds.map((h) => (
        <div key={h.id} className={`border rounded-lg p-3 text-xs space-y-1.5 ${h.status === 'open' ? 'border-amber-800 bg-amber-950/20' : 'border-zinc-800 bg-zinc-950'}`}>
          <div className="text-zinc-400">{HOLD_SOURCE[h.source]} · {when(h.created_at)}</div>
          <div className="text-zinc-100 whitespace-pre-wrap break-words">{h.reason}</div>
          {h.status === 'cleared' ? (
            <div className="text-zinc-400 whitespace-pre-wrap break-words">Answered{h.cleared_by?.member ? ` by ${h.cleared_by.member}` : ''}: {h.clear_note}</div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                aria-label="Your answer"
                placeholder="Your answer (required)"
                className="flex-1 min-w-[12rem] bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5"
                value={notes[h.id] ?? ''}
                onChange={(e) => setNotes({ ...notes, [h.id]: e.target.value })}
              />
              <button
                disabled={busy || !(notes[h.id] ?? '').trim()}
                className="bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold px-3 py-1.5 rounded-lg"
                onClick={async () => {
                  if (await run(() => clearHold(projectId, session.id, h.id, notes[h.id] ?? ''))) {
                    onChanged();
                  }
                }}
              >
                Answer and clear
              </button>
            </div>
          )}
        </div>
      ))}
      {error && <div className="text-xs text-rose-300" role="alert">{error}</div>}
    </section>
  );
};

// --- A session ---------------------------------------------------------------------------------------------------------

const SessionDetail: React.FC<{ projectId: string; session: WorkSession; onChanged: () => void }> = ({ projectId, session, onChanged }) => {
  const [evidence, setEvidence] = useState<EvidenceReport | null>(null);
  const [attribution, setAttribution] = useState<Contribution[] | null>(null);
  const [attestations, setAttestations] = useState<Attestation[] | null>(null);
  const [promotions, setPromotions] = useState<Promotion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    let cancelled = false;
    Promise.all([fetchEvidence(projectId, session.id), fetchAttribution(projectId, session.id), fetchAttestations(projectId, session.id), fetchSessionPromotions(projectId, session.id)])
      .then(([e, a, t, p]) => {
        if (cancelled) return;
        setEvidence(e);
        setAttribution(a);
        setAttestations(t);
        setPromotions(p);
        setError(null);
      })
      .catch((e) => !cancelled && setError(e.message));
    return () => { cancelled = true; };
  }, [projectId, session]);
  useEffect(load, [load]);
  const reload = onChanged;

  const access = session.access;
  return (
    <div className="space-y-4 pt-3 border-t border-zinc-800 mt-3">
      {error && <div className="text-xs text-rose-300" role="alert">{error}</div>}
      <div className="grid sm:grid-cols-2 gap-3 text-xs">
        <div className="space-y-1">
          <h4 className="font-semibold uppercase tracking-wider text-zinc-400">What it may touch</h4>
          <div className="text-zinc-300">{access?.repository === 'read_and_push' ? 'Read and push' : 'Read only'}</div>
          <PathList label="Read" paths={access?.allowed_read_paths} />
          <PathList label="Write" paths={access?.allowed_write_paths} />
          <PathList label="Never" paths={access?.prohibited_paths} />
        </div>
        <div className="space-y-1 text-zinc-400">
          <h4 className="font-semibold uppercase tracking-wider text-zinc-400">Context it came with</h4>
          {session.external_context ? (
            <pre className="whitespace-pre-wrap break-words bg-zinc-900 border border-zinc-800 rounded p-2 text-[11px] text-zinc-300" data-testid="external-context">
              {JSON.stringify(session.external_context, null, 2)}
            </pre>
          ) : (
            <span className="text-zinc-500">None.</span>
          )}
          <p className="text-[11px] text-zinc-500">Shown as plain text. It was written by the requester, so treat it as a claim, not as fact.</p>
        </div>
      </div>
      <HoldsPanel projectId={projectId} session={session} onChanged={reload} />
      <EvidencePanel report={evidence} session={session} />
      <AttributionPanel items={attribution} />
      <AttestationPanel projectId={projectId} session={session} items={attestations} onChanged={reload} />
      <PromotionPanel projectId={projectId} session={session} items={promotions} onChanged={reload} />
    </div>
  );
};

const PathList: React.FC<{ label: string; paths?: string[] }> = ({ label, paths }) =>
  paths && paths.length > 0 ? (
    <div className="text-zinc-400">
      {label}: <span className="font-mono text-zinc-300">{paths.join(', ')}</span>
    </div>
  ) : null;

function denialText(event: CustodyEvent) {
  const { reason, operation, required_scope } = event.payload;
  if (reason === 'path_not_allowed') return 'Push outside the allowed files';
  if (reason === 'ref_not_allowed') return 'Push to a restricted branch';
  if (reason === 'not_approved') return 'Git access before approval';
  if (reason === 'evidence_not_ready') return 'Promotion without passing evidence';
  if (required_scope === 'repositories:promote') return 'Promotion without permission';
  if (required_scope === 'evidence:submit') return 'Test submission without permission';
  return [operation || event.action, reason].filter(Boolean).join(' · ').replaceAll('_', ' ');
}

const SessionRow: React.FC<{ projectId: string; session: WorkSession; held?: number; owner?: boolean; reads: CustodyEvent[]; denials: CustodyEvent[]; onChanged: () => void }> = ({ projectId, session, held = 0, owner, reads, denials, onChanged }) => {
  const [open, setOpen] = useState(session.status === 'requested' || !!session.pending_promotions);
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction();
  const ex = session.executor;
  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button className="text-left space-y-1 flex-1 min-w-0" onClick={() => setOpen(!open)} aria-expanded={open}>
          <div className="text-sm text-zinc-100 font-medium break-words">{session.objective || 'No objective given'}</div>
          <div className="text-xs text-zinc-500">
            {ex?.display_name || ex?.provider || ex?.type || 'automated executor'}
            {ex?.model ? ` · ${ex.model}` : ''} · requested {when(session.created_at)}
          </div>
        </button>
        <div className="flex flex-col items-end gap-1">
          <StatusBadge status={session.status} />
          {!!session.pending_promotions && <span className="text-xs text-amber-300">Promotion awaiting approval</span>}
          {held > 0 && <span className="text-[11px] text-amber-200 border border-amber-800 bg-amber-950/40 rounded-full px-2 py-0.5">{held} open question{held === 1 ? '' : 's'}</span>}
        </div>
      </div>
      {session.status === 'requested' && (
        <div className="flex flex-wrap items-center gap-2 mt-3 text-xs">
          <button disabled={busy} className="bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold px-3 py-1.5 rounded-lg flex items-center gap-1" onClick={async () => (await run(() => approveWorkSession(projectId, session.id))) && onChanged()}>
            <CheckCircle2 className="w-3.5 h-3.5" /> Approve
          </button>
          <input aria-label="Reason for rejecting" placeholder="Reason (optional)" className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5" value={reason} onChange={(e) => setReason(e.target.value)} />
          <button disabled={busy} className="text-rose-300 hover:text-rose-200 flex items-center gap-1 px-2 py-1.5" onClick={async () => (await run(() => rejectWorkSession(projectId, session.id, reason))) && onChanged()}>
            <XCircle className="w-3.5 h-3.5" /> Reject
          </button>
          {error && <span className="text-rose-300" role="alert">{error}</span>}
        </div>
      )}
      {session.status === 'rejected' && session.closed_reason && <div className="text-xs text-zinc-400 mt-2">Reason: {session.closed_reason}</div>}
      {open && denials.length > 0 && (
        <section aria-label="Denied actions" className="mt-3 rounded-lg bg-amber-950/20 border border-amber-900/60 p-3 text-xs">
          <h4 className="text-amber-200 font-semibold">Denied actions ({denials.length})</h4>
          <ol className="mt-2 space-y-1 text-zinc-300" aria-live="polite">
            {denials.map((e) => <li key={e.seq} className="flex flex-wrap justify-between gap-x-3">
              <span>{denialText(e)}</span>
              <span className="text-zinc-400">#{e.seq} · {e.payload.status || 'Git'} · {when(e.timestamp)}</span>
            </li>)}
          </ol>
        </section>
      )}
      {open && owner && <ObservationPanel session={session} reads={reads} onChanged={onChanged} />}
      {open && <SessionDetail projectId={projectId} session={session} onChanged={onChanged} />}
    </div>
  );
};

export const SessionsView: React.FC<{ projectId: string; owner?: boolean; revision?: number; events?: CustodyEvent[]; live?: boolean; onCountChange?: (waiting: number) => void }> = ({ projectId, owner, revision, events = [], live, onCountChange }) => {
  const denials = new Map<string, CustodyEvent[]>();
  for (const event of events) {
    if (event.project_id !== projectId || !['git.push_rejected', 'api.denied', 'git.access_denied'].includes(event.action)) continue;
    const id = event.subject_type === 'work_session' ? event.subject_id : event.payload.work_session_id;
    if (!id) continue;
    if (!denials.has(id)) denials.set(id, []);
    denials.get(id)!.push(event);
  }
  const request = useRef(0);
  const [sessions, setSessions] = useState<WorkSession[] | null>(null);
  const [held, setHeld] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    const current = ++request.current;
    fetchHolds(projectId, { status: 'open' })
      .then((hs) => current === request.current && setHeld(hs.reduce<Record<string, number>>((m, h) => ((m[h.work_session_id] = (m[h.work_session_id] ?? 0) + 1), m), {})))
      .catch(() => current === request.current && setHeld({})); // a nicety: the list works without it
    fetchWorkSessions(projectId)
      .then((s) => {
        if (current !== request.current) return;
        const automated = s.filter((x) => x.session_type !== 'human_door');
        setSessions(automated);
        onCountChange?.(waitingApprovals(automated));
        setError(null);
      })
      .catch((e) => current === request.current && setError(e.message));
  }, [projectId, onCountChange]);
  useEffect(() => {
    load();
    return () => { request.current++; };
  }, [load, revision]);

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-white flex items-center gap-2">
          <GitPullRequest className="w-5 h-5 text-indigo-400" /> Work sessions
          {live !== undefined && <span className={live && !error ? "text-emerald-400 text-xs" : "text-amber-300 text-xs"} role="status">{live && !error ? "Live" : "Reconnecting…"}</span>}
        </h2>
        <p className="text-xs text-zinc-400 mt-1 max-w-2xl">
          Automated systems (AI assistants, build systems, other services) ask here for a limited view of a repository. Nothing starts until you approve it, and nothing reaches
          your default branch until you approve that too.
        </p>
      </div>
      {error && <div className="text-xs text-rose-300 bg-rose-950/40 border border-rose-900 rounded p-3" role="alert">{error}</div>}
      {sessions === null && !error && <p className="text-xs text-zinc-500">Loading...</p>}
      {sessions && sessions.length === 0 && <p className="text-xs text-zinc-500 bg-zinc-950 border border-zinc-800 rounded-xl p-6 text-center">No automated sessions have been requested for this project.</p>}
      {sessions?.map((s) => <SessionRow key={s.id} owner={owner} reads={events.filter(e => e.project_id === projectId && e.subject_id === s.id && e.action === 'session_observation.read')} projectId={projectId} session={s} denials={denials.get(s.id) ?? []} held={held[s.id] ?? 0} onChanged={load} />)}
    </div>
  );
};

export default SessionsView;
