// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NAV_ITEMS, readSimplePreference, visibleNav } from '../src/navigation';
import { Header } from '../src/components/Header';

describe('which tabs are shown', () => {
  const ids = (simple: boolean, current = 'dashboard') => visibleNav(simple, current).map((i) => i.id);

  it('Simple view is the seven things most people need, in plain words', () => {
    expect(visibleNav(true, 'dashboard').map((i) => i.text)).toEqual(['Project', 'Library', 'Shared with me', 'Agents', 'Team', 'History', 'Approvals']);
  });
  it('All tools shows every tab, with its full name', () => {
    expect(ids(false)).toEqual(NAV_ITEMS.map((i) => i.id));
    expect(visibleNav(false, 'dashboard').map((i) => i.text)).toContain('Event Chain & Verification (Server)');
  });
  it('a tab you are on stays in the bar even when it is not in the simple set', () => {
    expect(ids(true, 'activity')).toContain('activity');
    expect(ids(true, 'activity')).not.toContain('backup');
  });
  it('nothing is lost: every tab appears in All tools, and the simple set is a subset', () => {
    expect(new Set(ids(true))).toEqual(new Set(NAV_ITEMS.filter((i) => i.simple).map((i) => i.id)));
    for (const id of ids(true)) expect(ids(false)).toContain(id);
    expect(new Set(ids(false)).size).toBe(NAV_ITEMS.length);
  });
  it('defaults to simple, remembers "all", and survives storage that fails', () => {
    expect(readSimplePreference({ getItem: () => null })).toBe(true);
    expect(readSimplePreference({ getItem: () => 'all' })).toBe(false);
    expect(readSimplePreference({ getItem: () => 'simple' })).toBe(true);
    expect(readSimplePreference({ getItem: () => { throw new Error('blocked'); } })).toBe(true);
    expect(readSimplePreference(null)).toBe(true);
  });
});

describe('the header', () => {
  const props = (over: Record<string, unknown> = {}) => ({
    currentTab: 'dashboard', onSelectTab: vi.fn(), roleMode: 'creator' as const, onSelectRoleMode: vi.fn(), connections: [], github: { configured: true, connected: true, account_login: 'acme' } as any,
    onConnectGitHub: vi.fn(), onOpenSetup: vi.fn(), userEmail: 'o@example.com', onSignOut: vi.fn(), ...over
  });
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ database: { status: 'connected' } }), { status: 200 })));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));

  it('starts in Simple view: only the seven tabs, no technical banner, GitHub status kept', () => {
    render(<Header {...props()} />);
    expect(nav().getAllByRole('button').map((b) => b.textContent)).toEqual(['Project', 'Library', 'Shared with me', 'Agents', 'Team', 'History', 'Approvals']);
    expect(screen.queryByText(/Phase 1/)).toBeNull();
    expect(screen.queryByText(/Database:/)).toBeNull();
    expect(screen.queryByText(/Backup Storage/)).toBeNull();
    expect(screen.getByText(/GitHub:/)).toBeTruthy();
  });

  it('"All tools" shows everything, and the choice is remembered', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Header {...props()} />);
    await user.click(screen.getByRole('button', { name: 'All tools' }));
    expect(nav().getAllByRole('button')).toHaveLength(NAV_ITEMS.length);
    expect(nav().getByRole('button', { name: /Integrations/ })).toBeTruthy();
    expect(screen.getByText(/Database:/)).toBeTruthy();
    expect(localStorage.getItem('custody-core.view')).toBe('all');
    unmount();
    render(<Header {...props()} />); // a later visit
    expect(nav().getAllByRole('button')).toHaveLength(NAV_ITEMS.length);
    await user.click(screen.getByRole('button', { name: 'Simple view' }));
    expect(nav().getAllByRole('button')).toHaveLength(7);
    expect(localStorage.getItem('custody-core.view')).toBe('simple');
  });

  it('shows how many approvals are waiting, only on Approvals', () => {
    render(<Header {...props({ waitingSessions: 3 })} />);
    expect(nav().getByRole('button', { name: /Approvals/ }).textContent).toContain('3');
    expect(nav().getByLabelText('3 waiting for approval')).toBeTruthy();
    expect(nav().getByRole('button', { name: 'Agents' }).textContent).toBe('Agents');
  });

  it('keeps the tab you are on visible, marks it as current, and the buttons still navigate', async () => {
    const user = userEvent.setup();
    const p = props({ currentTab: 'activity' });
    render(<Header {...p} />);
    const current = nav().getByRole('button', { name: /Event Chain/ });
    expect(current.getAttribute('aria-current')).toBe('page');
    await user.click(nav().getByRole('button', { name: 'History' }));
    expect(p.onSelectTab).toHaveBeenCalledWith('history');
    await user.click(nav().getByRole('button', { name: 'Project' }));
    expect(p.onSelectRoleMode).toHaveBeenCalledWith('creator');
    expect(p.onSelectTab).toHaveBeenCalledWith('dashboard');
    await user.click(nav().getByRole('button', { name: 'Shared with me' }));
    expect(p.onSelectRoleMode).toHaveBeenCalledWith('developer');
    expect(p.onSelectTab).toHaveBeenCalledWith('workspace');
  });

  it('keeps the tab bar on small screens: always shown, on its own row, scrolling sideways rather than widening the page', () => {
    render(<Header {...props()} />);
    const classes = screen.getByRole('navigation', { name: 'Main' }).className.split(/\s+/);
    expect(classes).not.toContain('hidden'); // it used to be hidden below the md breakpoint, so phones had no tabs at all
    expect(classes).toEqual(expect.arrayContaining(['w-full', 'overflow-x-auto', 'min-w-0']));
  });

  it('offers a project picker only when there is more than one project, and switching calls back', async () => {
    const user = userEvent.setup();
    const onSelectProject = vi.fn();
    const projects = [{ id: 'p1', name: 'Site' }, { id: 'p2', name: 'Blog' }];
    const { rerender } = render(<Header {...props({ projects: [projects[0]], activeProjectId: 'p1', onSelectProject })} />);
    expect(screen.queryByRole('combobox', { name: 'Project' })).toBeNull();
    rerender(<Header {...props({ projects, activeProjectId: 'p1', onSelectProject })} />);
    const picker = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
    expect(picker.value).toBe('p1');
    await user.selectOptions(picker, 'p2');
    expect(onSelectProject).toHaveBeenCalledWith('p2');
  });

  it('shows a viewer that they can only look, and offers them no Share button', () => {
    render(<Header {...props({ role: 'viewer', onShare: vi.fn() })} />);
    expect(screen.getByText('View only')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
  });

  it('has the Share button when there is a project, and not otherwise', async () => {
    const user = userEvent.setup();
    const onShare = vi.fn();
    const { rerender } = render(<Header {...props()} />);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    rerender(<Header {...props({ onShare })} />);
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(onShare).toHaveBeenCalledOnce();
  });
});
