// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LibraryView } from '../src/components/LibraryView';

const repo = (id: string, name: string, locked: boolean) => ({ id, project_id: 'p', github_repo_id: id, full_name: name, default_branch: 'main', is_core: false, locked_at: locked ? '2026-01-01T00:00:00Z' : null });
const project = (id: string, name: string, repos: any[] = []) => ({ id, creator_id: 'c', name, purpose: `${name} purpose`, status: 'active', created_at: '2026-01-01T00:00:00Z', repositories: repos }) as any;
afterEach(cleanup);

describe('Library', () => {
  const projects = [project('p1', 'Marketing site', [repo('1', 'acme/site', true), repo('2', 'acme/blog', false)]), project('p2', 'Mobile app', [repo('3', 'acme/app', true)]), project('p3', 'Empty one')];

  it('lists every project with its repositories and whether each is protected', () => {
    render(<LibraryView projects={projects} activeProjectId="p1" onOpen={() => {}} onClaimNew={() => {}} />);
    expect(screen.getByText('3 projects · 3 repositories')).toBeTruthy();
    expect(screen.getByText('Marketing site')).toBeTruthy();
    expect(screen.getByText('acme/blog')).toBeTruthy();
    expect(screen.getAllByText(/not protected yet/)).toHaveLength(2); // the repository's badge and the project's summary line
    expect(screen.getByText('All protected')).toBeTruthy();
    expect(screen.getByText('No repositories yet.')).toBeTruthy();
    expect(screen.getByText('Open', { selector: 'span' })).toBeTruthy(); // marks the current project
  });

  it('opens a project, and adds a new one', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onClaimNew = vi.fn();
    render(<LibraryView projects={projects} activeProjectId="p1" onOpen={onOpen} onClaimNew={onClaimNew} />);
    await user.click(screen.getByRole('button', { name: 'Open Mobile app' }));
    expect(onOpen).toHaveBeenCalledWith('p2');
    expect(screen.getByRole('button', { name: 'Open Marketing site' }).textContent).toBe('Go to project');
    await user.click(screen.getByRole('button', { name: /Add a project/ }));
    expect(onClaimNew).toHaveBeenCalledOnce();
  });

  it('searches projects and repositories when there are many', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 6 }, (_, i) => project(`q${i}`, `Project ${i}`, [repo(`r${i}`, `acme/repo-${i}`, true)]));
    render(<LibraryView projects={many} activeProjectId="q0" onOpen={() => {}} onClaimNew={() => {}} />);
    await user.type(screen.getByLabelText('Search the library'), 'repo-4');
    expect(screen.getByText('Project 4')).toBeTruthy();
    expect(screen.queryByText('Project 3')).toBeNull();
    await user.clear(screen.getByLabelText('Search the library'));
    await user.type(screen.getByLabelText('Search the library'), 'zzz');
    expect(screen.getByText(/Nothing matches/)).toBeTruthy();
  });

  it('says what to do when there is nothing yet, and hides search when few', () => {
    render(<LibraryView projects={[]} activeProjectId="" onOpen={() => {}} onClaimNew={() => {}} />);
    expect(screen.getByText('Nothing here yet.')).toBeTruthy();
    expect(screen.getByText(/Add a project to protect its repositories/)).toBeTruthy();
    expect(screen.queryByLabelText('Search the library')).toBeNull();
  });
});
