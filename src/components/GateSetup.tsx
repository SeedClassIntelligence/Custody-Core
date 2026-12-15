import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { GateStatus, connectGate, disconnectGate, fetchGate } from '../utils/strictProtocolApi';
import { agentFile, makeAgentKey } from '../utils/agentKey';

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
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Strict protocol, step 2, in plain steps: your own CI runs the checks and reports the result, signed. This page makes the key in your browser
 * (only the public half is sent), hands you the key file and the workflow file, and says where each goes. The key file exists only here until you leave this page.
 */
export const GateSetup: React.FC<{ projectId: string; projectName: string; canChange: boolean }> = ({ projectId, projectName, canChange }) => {
  const [gate, setGate] = useState<GateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ keyFile: string } | null>(null);

  useEffect(() => {
    let live = true;
    setGate(null);
    setMade(null);
    fetchGate(projectId).then(
      (g) => live && setGate(g),
      (e) => live && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      live = false;
    };
  }, [projectId]);

  const setup = async () => {
    setBusy(true);
    setError(null);
    try {
      const key = await makeAgentKey();
      const out = await connectGate(projectId, key.publicJwk);
      setMade({ keyFile: agentFile({ origin: window.location.origin, projectId, projectName, principalId: out.principal_id, keyId: out.key_id, privateJwk: key.privateJwk }) });
      setGate(await fetchGate(projectId));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      setGate(await disconnectGate(projectId));
      setMade(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div aria-label="Independent check" className="border-t border-zinc-800 pt-3 space-y-2">
      <h3 className="text-xs font-semibold text-zinc-200">Independent check (your own CI)</h3>
      {error && <div role="alert" className="text-xs text-rose-300">{error}</div>}
      {!gate && !error && <div className="text-xs text-zinc-400">Loading…</div>}
      {gate && (
        <>
          {gate.connected ? (
            <p className="text-xs text-emerald-300">
              Connected. New AI work in this project cannot be promoted until your CI reports that the checks passed for that exact change (within {Math.round(gate.max_age_seconds / 3600)} hours).
            </p>
          ) : (
            <p className="text-xs text-amber-200">
              Not connected, so the protocol is on but nothing independent checks the work. Set it up to require a passing check before AI work can be promoted.
            </p>
          )}
          {gate.connected && gate.ci?.key_fingerprint && <p className="text-xs text-zinc-400 break-all">Key fingerprint: <span className="font-mono">{gate.ci.key_fingerprint}</span></p>}

          {made && (
            <div className="space-y-3 bg-zinc-900 border border-zinc-800 rounded-xl p-3">
              <p className="text-xs text-zinc-200 font-medium">Three things to do now. The key file cannot be shown again.</p>
              <ol className="text-xs text-zinc-300 list-decimal pl-5 space-y-2">
                <li>
                  Save the key file, then in your repository add it as a secret named <span className="font-mono">CUSTODY_CI_KEY</span> (Settings, Secrets and variables, Actions). Keep it private.
                  <div className="pt-1">
                    <button onClick={() => download('custody-ci-key.json', made.keyFile)} className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-3.5 py-2 rounded-xl">
                      Save the key file
                    </button>
                  </div>
                </li>
                <li>
                  Add this file to your repository yourself, at <span className="font-mono">.github/workflows/custody-gate.yml</span> (Custody Core never gets permission to write workflows).
                  <div className="flex gap-2 pt-1">
                    <CopyButton text={gate.workflow} label="Copy the workflow file" />
                    <button type="button" onClick={() => download('custody-gate.yml', gate.workflow)} className="text-xs text-indigo-300 hover:text-indigo-200 border border-zinc-700 rounded-lg px-3 py-1.5">
                      Save it
                    </button>
                  </div>
                </li>
                <li>On GitHub, require review for changes to <span className="font-mono">.github/workflows/</span> and <span className="font-mono">.forge/</span>, and make the check required for your default branch.</li>
              </ol>
              <button onClick={() => setMade(null)} className="text-xs text-zinc-400 underline">I have saved them</button>
            </div>
          )}

          {canChange && !made && (
            <div className="flex gap-2 pt-1">
              <button onClick={setup} disabled={busy} className="bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-zinc-200 border border-zinc-700 text-xs font-medium px-3.5 py-2 rounded-xl">
                {gate.connected ? 'Replace the key' : 'Set up the check'}
              </button>
              {gate.connected && (
                <button onClick={disconnect} disabled={busy} className="text-xs text-zinc-300 px-3 py-2">
                  Disconnect
                </button>
              )}
            </div>
          )}
          {!canChange && !gate.connected && <p className="text-xs text-zinc-400">Only the owner or an admin of the workspace can set this up.</p>}
        </>
      )}
    </div>
  );
};
