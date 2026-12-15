import React, { useEffect, useState } from 'react';
import { Globe, Loader2 } from 'lucide-react';
import { Project } from '../types/custody';
import * as api from '../utils/sitesApi';

/**
 * Publishing: put the project's approved code on the web with Cloudflare, without leaving Custody Core.
 * What it does, in the card's own words: Cloudflare builds and publishes the project's default branch, which only changes when the owner approves work.
 */
export const SiteCard: React.FC<{ project: Project; canChange: boolean }> = ({ project, canChange }) => {
  const [state, setState] = useState<api.SiteState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [token, setToken] = useState('');
  const [repoId, setRepoId] = useState(project.repositories[0]?.id ?? '');
  const [preset, setPreset] = useState('vite');
  const [buildCommand, setBuildCommand] = useState('');
  const [outputDir, setOutputDir] = useState('');
  const [hostname, setHostname] = useState('');

  useEffect(() => {
    let live = true;
    setState(null);
    setError(null);
    api.fetchSite(project.id).then(
      (s) => live && setState(s),
      (e) => live && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      live = false;
    };
  }, [project.id]);

  const act = async (f: () => Promise<api.SiteState | unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      const out = await f();
      if (out && typeof out === 'object' && 'presets' in (out as object)) setState(out as api.SiteState);
      else setState(await api.fetchSite(project.id));
      after?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const site = state?.site ?? null;
  const btn = 'bg-zinc-900 hover:bg-zinc-800 disabled:opacity-60 text-zinc-200 border border-zinc-700 text-xs font-medium px-3.5 py-2 rounded-xl';
  const primary = 'bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white text-xs font-semibold px-3.5 py-2 rounded-xl';
  const input = 'w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-zinc-100 text-xs';

  return (
    <section aria-label="Publishing" className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 space-y-3">
      <div className="flex items-start gap-2.5">
        <Globe className="w-5 h-5 text-zinc-400 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">Publishing</h2>
          <p className="text-xs text-zinc-400">
            Puts this project on the web with Cloudflare, free to start. Cloudflare builds and publishes the project's main version, which only changes when you approve work, so what is live is always code you approved.
          </p>
        </div>
      </div>

      {error && <div role="alert" className="text-xs text-rose-300 break-words">{error}</div>}
      {!state && !error && (
        <div className="text-xs text-zinc-400 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
        </div>
      )}

      {state && !state.connected && (
        <div className="space-y-2">
          <p className="text-xs text-zinc-300">Connect your Cloudflare account once. You need two things from it:</p>
          <ol className="text-xs text-zinc-400 list-decimal pl-5 space-y-1">
            <li>Your <span className="text-zinc-200">Account ID</span>: Cloudflare dashboard, Workers &amp; Pages, on the right.</li>
            <li>An <span className="text-zinc-200">API token</span>: Profile, API Tokens, Create Token, with the permission <span className="text-zinc-200">Account, Cloudflare Pages, Edit</span> for your account.</li>
          </ol>
          {canChange ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => api.connectCloudflare(accountId.trim(), token.trim()), () => setToken(''));
              }}
            >
              <label className="block space-y-1 text-xs">
                <span className="text-zinc-400">Account ID</span>
                <input value={accountId} onChange={(e) => setAccountId(e.target.value)} required className={input} autoComplete="off" />
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-zinc-400">API token</span>
                <input type="password" value={token} onChange={(e) => setToken(e.target.value)} required className={input} autoComplete="off" />
              </label>
              <button type="submit" disabled={busy} className={primary}>
                Connect Cloudflare
              </button>
            </form>
          ) : (
            <p className="text-xs text-zinc-400">Only the owner or an admin of the workspace can connect Cloudflare.</p>
          )}
        </div>
      )}

      {state && state.connected && !site && (
        <div className="space-y-2">
          <p className="text-xs text-emerald-300">Cloudflare is connected (token ending {state.connection?.token_hint}).</p>
          {canChange ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void act(() => api.createSite(project.id, { repository_id: repoId, preset, ...(preset === 'custom' ? { build_command: buildCommand, output_dir: outputDir } : {}) }));
              }}
            >
              <label className="block space-y-1 text-xs">
                <span className="text-zinc-400">Which repository is the website?</span>
                <select value={repoId} onChange={(e) => setRepoId(e.target.value)} className={input}>
                  {project.repositories.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.full_name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-xs">
                <span className="text-zinc-400">What kind of site is it?</span>
                <select value={preset} onChange={(e) => setPreset(e.target.value)} className={input}>
                  {state.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              {preset === 'custom' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <label className="block space-y-1 text-xs">
                    <span className="text-zinc-400">Build command</span>
                    <input value={buildCommand} onChange={(e) => setBuildCommand(e.target.value)} className={input} />
                  </label>
                  <label className="block space-y-1 text-xs">
                    <span className="text-zinc-400">Folder it makes</span>
                    <input value={outputDir} onChange={(e) => setOutputDir(e.target.value)} className={input} />
                  </label>
                </div>
              )}
              <button type="submit" disabled={busy || !repoId} className={primary}>
                Set up the site
              </button>
              <p className="text-xs text-zinc-500">The first time, Cloudflare may ask you to allow its GitHub app on this repository (Workers &amp; Pages, Create, Pages, Connect to Git). If it does, this page tells you.</p>
            </form>
          ) : (
            <p className="text-xs text-zinc-400">No site is set up yet. Only the owner or an admin of the workspace can set one up.</p>
          )}
        </div>
      )}

      {state && state.connected && site && (
        <div className="space-y-2">
          <p className="text-xs text-zinc-300 break-words">
            Publishing <span className="font-mono">{site.repository}</span> (branch <span className="font-mono">{site.production_branch}</span>) through Cloudflare Pages.
          </p>
          {site.live?.address ? (
            <p className="text-xs">
              Live address:{' '}
              <a href={site.live.address} target="_blank" rel="noreferrer" className="text-indigo-300 underline break-all">
                {site.live.address}
              </a>
            </p>
          ) : null}
          {site.live?.latest ? (
            <p className="text-xs text-zinc-300">
              Latest build: {site.live.latest.stage ?? 'unknown'}, {site.live.latest.status ?? 'unknown'}.
            </p>
          ) : site.live ? (
            <p className="text-xs text-zinc-400">No build yet. It builds by itself when the main version changes, or you can start one now.</p>
          ) : null}
          {site.live_error && <p className="text-xs text-amber-200 break-words">Cloudflare could not be asked: {site.live_error}</p>}
          {canChange && (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => void act(() => api.deploySite(project.id))} disabled={busy} className={primary}>
                Build and publish now
              </button>
              <button onClick={() => void act(() => api.checkSite(project.id))} disabled={busy} className={btn}>
                Check again
              </button>
            </div>
          )}

          <div className="border-t border-zinc-800 pt-3 space-y-2">
            <h3 className="text-xs font-semibold text-zinc-200">Your own address</h3>
            {site.domains.length === 0 && <p className="text-xs text-zinc-400">None yet. The free Cloudflare address above works meanwhile.</p>}
            <ul className="space-y-1">
              {site.domains.map((d) => (
                <li key={d.name} className="text-xs text-zinc-300 flex items-center justify-between gap-2">
                  <span className="break-all">
                    {d.name} <span className="text-zinc-400">({d.status}{d.validation ? `: ${d.validation}` : ''})</span>
                  </span>
                  {canChange && (
                    <button onClick={() => void act(() => api.removeDomain(project.id, d.name))} disabled={busy} className="text-zinc-400 underline shrink-0">
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {canChange && (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(() => api.addDomain(project.id, hostname.trim()), () => setHostname(''));
                }}
              >
                <label className="flex-1 min-w-0">
                  <span className="sr-only">Address</span>
                  <input value={hostname} onChange={(e) => setHostname(e.target.value)} placeholder="www.example.com" className={input} />
                </label>
                <button type="submit" disabled={busy || !hostname.trim()} className={btn}>
                  Add address
                </button>
              </form>
            )}
            <p className="text-xs text-zinc-500">The address has to be on Cloudflare (its DNS). Cloudflare shows here what it still needs.</p>
          </div>
          {canChange && (
            <button onClick={() => void act(() => api.disconnectCloudflare())} disabled={busy} className="text-xs text-zinc-400 underline">
              Disconnect Cloudflare
            </button>
          )}
        </div>
      )}
    </section>
  );
};
