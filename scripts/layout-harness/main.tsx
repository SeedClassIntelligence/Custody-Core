import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './harness.css';
import { Header } from '../../src/components/Header';
import { HistoryView } from '../../src/components/HistoryView';
import { AgentsView } from '../../src/components/AgentsView';
import { SessionsView } from '../../src/components/SessionsView';
import { IntegrationsView } from '../../src/components/IntegrationsView';
import { ProjectHomeView } from '../../src/components/ProjectHomeView';
import { LibraryView } from '../../src/components/LibraryView';
import { TeamView } from '../../src/components/TeamView';
import { ShareModal } from '../../src/components/ShareModal';

const project: any = {
  id: '11111111-1111-4111-8111-111111111111', creator_id: 'c', name: 'Marketing Website With A Long Name', purpose: 'The public site for our company, including the blog and the pricing pages', status: 'active', created_at: '2026-01-01T00:00:00Z',
  repositories: [{ id: 'r1', full_name: 'acme-corporation/a-really-long-repository-name-for-the-marketing-website', github_repo_id: '1', locked_at: '2026-01-02T00:00:00Z', lock_checked_at: '2026-01-02T00:00:00Z' }, { id: 'r2', full_name: 'acme/blog', github_repo_id: '2', locked_at: null, lock_error: 'The repository could not be locked.' }]
};
const params = new URLSearchParams(location.search);

function Page() {
  const [tab, setTab] = useState(params.get('view') ?? 'dashboard');
  const [share, setShare] = useState(params.get('share') === '1');
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <Header currentTab={tab} onSelectTab={setTab} roleMode="creator" onSelectRoleMode={() => {}} connections={[]} github={{ configured: true, connected: true, account_login: 'acme-corporation' } as any}
        onConnectGitHub={() => {}} onOpenSetup={() => {}} userEmail="olivia.owner@example.com" onSignOut={() => {}} waitingSessions={2} onShare={() => setShare(true)} projects={[{ id: project.id, name: project.name }, { id: 'p2', name: 'Mobile app' }]} activeProjectId={project.id} onSelectProject={() => {}} />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {tab === 'dashboard' && <ProjectHomeView project={project} events={[]} onOpenNewDoor={() => {}} onClaimNewProject={() => {}} onSelectTab={setTab} github={{ configured: true, connected: true, account_login: 'acme' } as any} doors={[]} onConnectGitHub={() => {}} onAddRepositories={async () => {}} onCheckLock={async () => {}} onSelectDoor={() => {}} canChangeProtocol />}
        {tab === 'library' && <LibraryView projects={[project, { ...project, id: 'p2', name: 'Mobile app', repositories: [] }]} activeProjectId={project.id} onOpen={() => {}} onClaimNew={() => {}} />}
        {tab === 'team' && <TeamView projects={[{ id: project.id, name: project.name }, { id: 'p2', name: 'Mobile app' }]} />}
        {tab === 'history' && <HistoryView project={project} />}
        {tab === 'agents' && <AgentsView project={project} />}
        {tab === 'sessions' && <SessionsView projectId={project.id} />}
        {tab === 'integrations' && <IntegrationsView />}
      </main>
      <ShareModal isOpen={share} onClose={() => setShare(false)} project={project} githubConnected onShared={() => {}} />
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<Page />);
