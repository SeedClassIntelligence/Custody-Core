import React, { useState } from 'react';
import { Library, Plus, Lock, AlertTriangle, Search } from 'lucide-react';
import { Project } from '../types/custody';

/** Everything the owner has, in one place: each project with its repositories and whether they are protected. */
export const LibraryView: React.FC<{
  projects: Project[];
  activeProjectId: string;
  onOpen: (projectId: string) => void;
  onClaimNew: () => void;
  onProtectFiles?: () => void;
}> = ({ projects, activeProjectId, onOpen, onClaimNew, onProtectFiles }) => {
  const [filter, setFilter] = useState('');
  const q = filter.trim().toLowerCase();
  const shown = q ? projects.filter((p) => p.name.toLowerCase().includes(q) || p.repositories.some((r) => r.full_name.toLowerCase().includes(q))) : projects;
  const repoCount = projects.reduce((n, p) => n + p.repositories.length, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white flex items-center gap-2">
            <Library className="w-5 h-5 text-indigo-400" /> Library
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            {projects.length === 0 ? 'Nothing here yet.' : `${projects.length} project${projects.length === 1 ? '' : 's'} · ${repoCount} repositor${repoCount === 1 ? 'y' : 'ies'}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        {onProtectFiles && <button onClick={onProtectFiles} className="border border-teal-700 text-teal-200 text-xs font-semibold px-4 py-2.5 rounded-xl flex items-center gap-1.5">
          <Lock size={15}/> Protect files & folders
        </button>}
        <button onClick={onClaimNew} className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold px-4 py-2.5 rounded-xl flex items-center gap-1.5">
          <Plus className="w-4 h-4" /> Add a project
        </button>
        </div>
      </div>

      {projects.length > 4 && (
        <label className="flex items-center gap-2 bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-xs text-zinc-400">
          <Search className="w-4 h-4" />
          <input aria-label="Search the library" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search projects and repositories" className="flex-1 bg-transparent text-zinc-100 outline-none" />
        </label>
      )}

      {projects.length === 0 && (
        <p className="text-xs text-zinc-500 bg-zinc-950 border border-zinc-800 rounded-xl p-6 text-center">
          Add a project to protect its repositories: share them, keep their history, and connect assistants.
        </p>
      )}
      {projects.length > 0 && shown.length === 0 && <p className="text-xs text-zinc-500">Nothing matches "{filter}".</p>}

      <ul className="grid md:grid-cols-2 gap-3">
        {shown.map((p) => {
          const current = p.id === activeProjectId;
          const unlocked = p.repositories.filter((r) => !r.locked_at).length;
          return (
            <li key={p.id} className={`bg-zinc-950 border rounded-xl p-4 space-y-3 ${current ? 'border-indigo-700/70' : 'border-zinc-800'}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm text-zinc-100 font-medium break-words">{p.name}</div>
                  <div className="text-xs text-zinc-500 break-words">{p.purpose}</div>
                </div>
                {current && <span className="text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded border border-indigo-700 bg-indigo-950/60 text-indigo-300 shrink-0">Open</span>}
              </div>
              <ul className="space-y-1 text-xs">
                {p.repositories.length === 0 && <li className="text-zinc-500">No repositories yet.</li>}
                {p.repositories.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <span className="font-mono text-zinc-300 break-all">{r.full_name}</span>
                    {r.locked_at ? (
                      <span className="text-emerald-400 flex items-center gap-1 shrink-0"><Lock className="w-3 h-3" /> protected</span>
                    ) : (
                      <span className="text-amber-400 flex items-center gap-1 shrink-0"><AlertTriangle className="w-3 h-3" /> not protected yet</span>
                    )}
                  </li>
                ))}
              </ul>
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-500">
                  {unlocked > 0 ? `${unlocked} not protected yet` : p.repositories.length > 0 ? 'All protected' : ''}
                </span>
                <button onClick={() => onOpen(p.id)} className="text-indigo-300 hover:text-indigo-200 border border-zinc-700 hover:border-indigo-600 rounded-lg px-3 py-1.5" aria-label={`Open ${p.name}`}>
                  {current ? 'Go to project' : 'Open'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

export default LibraryView;
