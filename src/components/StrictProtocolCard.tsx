import React, { useEffect, useState } from 'react';
import { ShieldCheck, Loader2 } from 'lucide-react';
import { GateSetup } from './GateSetup';
import { StrictProtocol, fetchStrictProtocol, setStrictProtocol } from '../utils/strictProtocolApi';

/**
 * The per-project strict-protocol switch. Off by default. Turning it on asks first and says what it does (the server's own list of
 * effects); turning it off is one click, and the card says that sessions already requested keep the stricter rule.
 * Only the owner or a workspace admin can change it; everyone else sees the state.
 */
export const StrictProtocolCard: React.FC<{ projectId: string; projectName?: string; canChange: boolean }> = ({ projectId, projectName = '', canChange }) => {
  const [state, setState] = useState<StrictProtocol | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setState(null);
    setError(null);
    setConfirming(false);
    fetchStrictProtocol(projectId).then(
      (s) => live && setState(s),
      (e) => live && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      live = false;
    };
  }, [projectId]);

  const change = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setState(await setStrictProtocol(projectId, enabled));
      setConfirming(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Strict protocol" className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <ShieldCheck className="w-5 h-5 text-zinc-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-white">Strict protocol</h2>
            <p className="text-xs text-zinc-400">Keeps the files that carry your rules out of reach of AI agents and outside developers.</p>
          </div>
        </div>
        {state && (
          <span className={`text-xs font-medium shrink-0 ${state.enabled ? 'text-emerald-400' : 'text-zinc-400'}`}>{state.enabled ? 'On' : 'Off'}</span>
        )}
      </div>

      {!state && !error && (
        <div className="text-xs text-zinc-400 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
        </div>
      )}
      {error && <div role="alert" className="text-xs text-rose-300">{error}</div>}

      {state && (
        <>
          <ul className="text-xs text-zinc-300 list-disc pl-5 space-y-1">
            {state.effects.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
          <p className="text-xs text-zinc-400 break-words">
            Files covered: <span className="font-mono">{state.protocol_paths.join('  ')}</span>
          </p>
          {!state.enabled && !canChange && <p className="text-xs text-zinc-400">Only the owner or an admin of the workspace can turn this on.</p>}
          {state.enabled && !canChange && <p className="text-xs text-zinc-400">Only the owner or an admin of the workspace can turn this off.</p>}

          {canChange && !state.enabled && !confirming && (
            <button onClick={() => setConfirming(true)} className="bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-700 text-xs font-medium px-3.5 py-2 rounded-xl">
              Turn on
            </button>
          )}
          {canChange && !state.enabled && confirming && (
            <div className="space-y-2">
              <p className="text-xs text-amber-200">
                From now on, work that touches those files is refused, including pushes from a door that is already open. Your own pushes to GitHub are not affected.
              </p>
              <div className="flex gap-2">
                <button
                  onClick={() => change(true)}
                  disabled={busy}
                  className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold px-3.5 py-2 rounded-xl"
                >
                  Turn on the strict protocol
                </button>
                <button onClick={() => setConfirming(false)} disabled={busy} className="text-xs text-zinc-300 px-3 py-2">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {canChange && state.enabled && (
            <div className="space-y-2">
              <button
                onClick={() => change(false)}
                disabled={busy}
                className="bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-zinc-200 border border-zinc-700 text-xs font-medium px-3.5 py-2 rounded-xl"
              >
                Turn off
              </button>
              <p className="text-xs text-zinc-400">Sessions already requested while it was on keep the stricter rule. Close them and request new ones to lift it.</p>
            </div>
          )}
          {state.enabled && <GateSetup projectId={projectId} projectName={projectName} canChange={canChange} />}
        </>
      )}
    </section>
  );
};
