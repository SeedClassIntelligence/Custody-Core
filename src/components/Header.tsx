import React, { useEffect, useState } from 'react';
import { AccountSecurity } from '../auth/AccountSecurity';
import {
  Shield,
  Key,
  FolderLock,
  HardDrive,
  Activity,
  Terminal,
  FileCheck,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Database,
  GitPullRequest,
  Plug,
  Share2,
  Bot,
  History as HistoryIcon
} from 'lucide-react';
import { RoleMode, Connection } from '../types/custody';
import type { GitHubStatus } from '../utils/api';
import { visibleNav, useSimpleView } from '../navigation';

const NAV_ICONS: Record<string, React.ReactNode> = {
  workspace: <Terminal className="w-3.5 h-3.5" />,
  agents: <Bot className="w-3.5 h-3.5 text-indigo-400" />,
  history: <HistoryIcon className="w-3.5 h-3.5 text-indigo-400" />,
  sessions: <GitPullRequest className="w-3.5 h-3.5 text-indigo-400" />,
  integrations: <Plug className="w-3.5 h-3.5 text-indigo-400" />,
  activity: <Activity className="w-3.5 h-3.5 text-emerald-400" />,
  backup: <HardDrive className="w-3.5 h-3.5 text-cyan-400" />,
  acceptance: <FileCheck className="w-3.5 h-3.5 text-amber-400" />
};

interface HeaderProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
  roleMode: RoleMode;
  onSelectRoleMode: (mode: RoleMode) => void;
  connections: Connection[];
  github: GitHubStatus | null;
  onConnectGitHub: () => void;
  onOpenSetup: () => void;
  userEmail: string;
  onSignOut: () => void;
  /** Automated sessions waiting for the owner's approval. */
  waitingSessions?: number;
  /** Opens the Share dialog; the button shows only when there is a project to share. */
  onShare?: () => void;
  /** With more than one project, a picker for the one being worked on. */
  projects?: Array<{ id: string; name: string }>;
  activeProjectId?: string;
  onSelectProject?: (projectId: string) => void;
  /** True when the signed-in person cannot change the project on screen: they see a note and no Share button. */
  readOnly?: boolean;
}

export const Header: React.FC<HeaderProps> = ({
  currentTab,
  onSelectTab,
  roleMode,
  onSelectRoleMode,
  connections,
  github,
  onConnectGitHub,
  onOpenSetup,
  userEmail,
  onSignOut,
  waitingSessions = 0,
  onShare,
  projects = [],
  activeProjectId = '',
  onSelectProject,
  readOnly = false
}) => {
  const [simple, setSimple] = useSimpleView();
  const [dbStatus, setDbStatus] = useState<'checking' | 'connected' | 'not_connected'>('checking');

  useEffect(() => {
    fetch('/api/v1/health')
      .then(res => res.json())
      .then(data => {
        if (data?.database?.status === 'connected') {
          setDbStatus('connected');
        } else {
          setDbStatus('not_connected');
        }
      })
      .catch(() => {
        setDbStatus('not_connected');
      });
  }, []);

  const s3Conn = connections.find(c => (c.kind === 'storage_s3' || c.kind === 'storage_drive') && c.status === 'connected');

  return (
    <header className="border-b border-zinc-800 bg-zinc-950 text-zinc-100 lg:sticky lg:top-0 z-40 backdrop-blur-md bg-opacity-95">
      {/* Top Banner: Real Service Status */}
      <div className="bg-gradient-to-r from-zinc-900 via-zinc-900 to-zinc-950 px-4 py-1.5 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
        <div className="flex items-center gap-2">
          <span className={`flex h-2 w-2 rounded-full ${dbStatus === 'connected' ? 'bg-emerald-400' : dbStatus === 'checking' ? 'bg-zinc-500' : 'bg-amber-400'}`} />
          <span className="font-mono text-zinc-400">Custody Core</span>
          {!simple && (
            <>
              <span className="text-zinc-600">|</span>
              <span className="text-zinc-300">Phase 1: Custody Core</span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-400">
          {!simple && (
            <>
              <div className="flex items-center gap-1.5">
                <Database className="w-3 h-3 text-emerald-400" />
                <span>Database: {dbStatus === 'connected' ? (
                  <strong className="text-emerald-400">PostgreSQL Connected</strong>
                ) : (
                  <span className="text-amber-400 font-medium">Not connected yet (Set DATABASE_URL)</span>
                )}</span>
              </div>
              <span className="text-zinc-700">•</span>
            </>
          )}
          <div className="flex items-center gap-1.5">
            <FolderLock className="w-3 h-3 text-zinc-400" />
            <span>GitHub: {github?.connected ? (
              <strong className="text-emerald-400">Connected ({github.account_login})</strong>
            ) : github && !github.configured ? (
              <span className="text-amber-400">GitHub App not set up on the server</span>
            ) : (
              <button onClick={onConnectGitHub} className="text-indigo-400 hover:text-indigo-300 underline underline-offset-2">
                Connect GitHub
              </button>
            )}</span>
          </div>
          {!simple && (
            <>
              <span className="text-zinc-700">•</span>
              <div className="flex items-center gap-1.5">
                <HardDrive className="w-3 h-3 text-zinc-400" />
                <span>Backup Storage: {s3Conn ? (
                  <strong className="text-zinc-200">Connected</strong>
                ) : (
                  <span className="text-zinc-500">Not connected yet</span>
                )}</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Main Navigation Bar */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-2.5 cursor-pointer shrink-0" onClick={() => onSelectTab('dashboard')}>
            <div className="h-9 w-9 rounded-lg bg-gradient-to-br from-indigo-500 to-indigo-700 flex items-center justify-center shadow-lg shadow-indigo-500/20 border border-indigo-400/30">
              <Shield className="w-5 h-5 text-white" />
            </div>
            <div className="hidden sm:block">
              <div className="text-base font-bold tracking-tight text-white flex items-center gap-2">
                Custody Core
                {!simple && (
                  <span className="text-[10px] font-mono uppercase tracking-widest bg-zinc-800 text-zinc-300 px-1.5 py-0.5 rounded border border-zinc-700">
                    Phase 1
                  </span>
                )}
              </div>
              <p className="hidden lg:block text-[11px] text-zinc-400 leading-none">Creator-Owned Code Custody & Git Gateway</p>
            </div>
          </div>

          {/* Primary View Switcher */}
          <nav aria-label="Main" className="order-last w-full min-w-0 flex items-center gap-1 overflow-x-auto bg-zinc-900/90 p-1 rounded-lg border border-zinc-800 text-xs">
            {visibleNav(simple, currentTab).map((item) => {
              const active = currentTab === item.id;
              const dev = item.id === 'workspace';
              return (
                <button
                  key={item.id}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    if (item.id === 'dashboard') onSelectRoleMode('creator');
                    if (dev) onSelectRoleMode('developer');
                    onSelectTab(item.id);
                  }}
                  className={`px-3 py-1.5 rounded-md font-medium transition-all flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    active ? (dev ? 'bg-indigo-600 text-white shadow-sm' : 'bg-zinc-800 text-white shadow-sm') : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {NAV_ICONS[item.id]}
                  {item.text}
                  {item.id === 'sessions' && waitingSessions > 0 && (
                    <span className="bg-amber-500 text-zinc-950 text-[10px] font-bold rounded-full px-1.5" aria-label={`${waitingSessions} waiting for approval`}>
                      {waitingSessions}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

        {/* Right Action Tools */}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5 sm:gap-x-3 min-w-0">
          {projects.length > 1 && onSelectProject && (
            <select
              aria-label="Project"
              value={activeProjectId}
              onChange={(e) => onSelectProject(e.target.value)}
              className="max-w-[7rem] sm:max-w-[14rem] truncate bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1.5 text-xs text-zinc-200"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
          {readOnly && <span className="text-[11px] text-zinc-300 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1" title="You can look at everything but not change anything">View only</span>}
          {onShare && !readOnly && (
            <button
              onClick={onShare}
              className="inline-flex items-center gap-1.5 text-xs text-white bg-indigo-600 hover:bg-indigo-500 px-3.5 py-1.5 rounded-lg transition-colors font-semibold"
            >
              <Share2 className="w-3.5 h-3.5" />
              Share
            </button>
          )}
          <button
            onClick={() => setSimple(!simple)}
            aria-pressed={!simple}
            title={simple ? 'Show every tool, including the record, exports and integrations' : 'Show only what most people need'}
            className="inline-flex items-center whitespace-nowrap text-xs text-zinc-400 hover:text-zinc-200 px-2 py-1.5 rounded-lg"
          >
            {simple ? 'All tools' : 'Simple view'}
          </button>
          <button
            onClick={onOpenSetup}
            className="hidden md:inline-flex items-center gap-1.5 text-xs text-zinc-300 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 px-3 py-1.5 rounded-lg transition-colors font-medium"
            title="Setup guide for Supabase, GitHub App, and Storage"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            Setup Guide
          </button>

          <AccountSecurity />
          <span className="hidden lg:inline text-xs text-zinc-400 max-w-[14rem] truncate" title={userEmail}>
            {userEmail}
          </span>
          <button
            onClick={onSignOut}
            className="inline-flex items-center gap-1 text-xs text-zinc-300 hover:text-white bg-zinc-900 hover:bg-zinc-800 border border-zinc-700/80 px-3 py-1.5 rounded-lg transition-colors font-medium"
          >
            Sign out
          </button>

        </div>
      </div>
    </header>
  );
};
