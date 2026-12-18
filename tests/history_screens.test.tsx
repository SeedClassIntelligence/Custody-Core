// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The Share dialog and the History screen, driven the way a person drives them. The network is replaced by a small in-memory server.
 * (These owner routes are not in docs/openapi.json, which describes the integration API; the server side is tested in history.test.ts.)
 */
const calls: Array<{ method: string; path: string; body: any }> = [];
let handler: (method: string, path: string, body: any) => { status: number; body: any };

vi.mock('../src/auth/supabase', () => ({
  authFetch: async (input: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const url = new URL(input, 'http://x');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const out = handler(method, url.pathname + url.search, body);
    return new Response(JSON.stringify(out.body), { status: out.status, headers: { 'Content-Type': 'application/json' } });
  }
}));

import { ShareModal } from '../src/components/ShareModal';
import { MirrorBackupView } from '../src/components/MirrorBackupView';
import { HistoryView, ago } from '../src/components/HistoryView';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const R1 = '22222222-2222-4222-8222-222222222222';
const R2 = '33333333-3333-4333-8333-333333333333';
const project = (repos = [R1]) =>
  ({ id: PROJECT_ID, creator_id: 'c', name: 'My Site', purpose: 'x', status: 'active', created_at: '2026-01-01T00:00:00Z', repositories: repos.map((id, i) => ({ id, full_name: `acme/repo${i + 1}`, locked_at: null })) }) as any;

beforeEach(() => {
  calls.length = 0;
});
afterEach(cleanup);

describe('Share', () => {
  const door = { id: 'door-1', developer_email: 'pat@example.com', status: 'awaiting_signature' };
  beforeEach(() => {
    handler = (method, path, body) => {
      if (method === 'POST' && path === `/api/v1/projects/${PROJECT_ID}/doors`) return { status: 201, body: { door } };
      if (method === 'POST' && path === `/api/v1/projects/${PROJECT_ID}/doors/door-1/invite`) return { status: 200, body: { door, invite: { url: 'https://app.example/invite/abc', expires_at: '2026-12-31T00:00:00Z' } } };
      throw new Error(`unhandled ${method} ${path}`);
    };
  });
  const open = (p = project(), connected = true, onShared = vi.fn()) => render(<ShareModal isOpen onClose={() => {}} project={p} githubConnected={connected} onShared={onShared} />);

  it('needs only an email: shares with edit access for a month, then shows the link once', async () => {
    const user = userEvent.setup();
    const onShared = vi.fn();
    open(project(), true, onShared);
    await user.type(screen.getByLabelText(/Their email address/), 'pat@example.com');
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('https://app.example/invite/abc')).toBeTruthy();
    const made = calls.find((c) => c.path.endsWith('/doors'))!.body;
    expect(made).toMatchObject({ developer_email: 'pat@example.com', job_description: 'Helping with My Site', rights_type: 'contribute', repositories: [{ repository_id: R1, access: 'write' }] });
    const days = (Date.parse(made.expires_at) - Date.now()) / 86400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect(screen.getByText(/only once/)).toBeTruthy();
    expect(onShared).toHaveBeenCalledOnce();
  });

  it('can be view-only, for a chosen time, for chosen repositories, with a note', async () => {
    const user = userEvent.setup();
    open(project([R1, R2]));
    await user.type(screen.getByLabelText(/Their email address/), 'pat@example.com');
    await user.click(screen.getByLabelText(/Can view/));
    await user.selectOptions(screen.getByLabelText(/For how long/), '7');
    await user.click(screen.getByLabelText('acme/repo2'));
    await user.type(screen.getByLabelText(/helping with/), 'Fix the contact form');
    await user.click(screen.getByRole('button', { name: 'Share' }));
    await screen.findByText('https://app.example/invite/abc');
    const made = calls.find((c) => c.path.endsWith('/doors'))!.body;
    expect(made).toMatchObject({ job_description: 'Fix the contact form', repositories: [{ repository_id: R1, access: 'read' }] });
    expect(Math.round((Date.parse(made.expires_at) - Date.now()) / 86400_000)).toBe(7);
  });

  it('shows the server\'s reason when it fails, and does not show a link', async () => {
    const user = userEvent.setup();
    handler = () => ({ status: 400, body: { error: 'developer_email must be an email address.' } });
    open();
    await user.type(screen.getByLabelText(/Their email address/), 'pat@example.com');
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('developer_email must be an email address.')).toBeTruthy();
    expect(screen.queryByText(/invite/)).toBeNull();
  });

  it('says what to do first when GitHub is not connected or nothing is added', () => {
    open(project(), false);
    expect(screen.getByText(/Connect GitHub first/)).toBeTruthy();
    cleanup();
    open(project([]), true);
    expect(screen.getByText(/Add something to this project first/)).toBeTruthy();
  });
});

describe('History', () => {
  const C = (n: number) => String(n).repeat(40).slice(0, 40);
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const v = (n: number, over: Record<string, unknown> = {}) => ({ commit: C(n), short: C(n).slice(0, 7), summary: `Change ${n}`, author: 'Alice', at: hoursAgo(n), is_current: false, restored_from: null, session_id: null, ...over });
  let head = C(1);
  let versions: any[];
  let inFlight = { sessions: 0, doors: 0 };
  let restoreAnswer: { status: number; body: any } | null = null;
  const url = (q = '') => `/api/v1/projects/${PROJECT_ID}/repositories/${R1}/history${q}`;

  beforeEach(() => {
    head = C(1);
    versions = [v(1, { is_current: true, restored_from: C(3) }), v(2, { session_id: 's1' }), v(3)];
    inFlight = { sessions: 0, doors: 0 };
    restoreAnswer = null;
    handler = (method, path, body) => {
      if (method === 'GET' && path.startsWith(url()) && !/history\/[0-9a-f]{40}/.test(path)) return { status: 200, body: { repository: { id: R1, full_name: 'acme/repo1' }, branch: 'main', head, versions, has_more: false, in_flight: inFlight } };
      if (method === 'GET' && /history\/[0-9a-f]{40}$/.test(path)) return { status: 200, body: { commit: path.slice(-40), message: 'm', files: [{ change: 'removed', path: 'about.html' }, { change: 'changed', path: 'index.html' }], total_files: 2 } };
      if (method === 'POST' && path === `/api/v1/projects/${PROJECT_ID}/repositories/${R1}/restore`) return restoreAnswer ?? { status: 200, body: { restored: { commit: body.commit, summary: 'x' }, previous_head: head, head: C(9) } };
      throw new Error(`unhandled ${method} ${path}`);
    };
  });

  it('restores one selected file without accidentally restoring the version',async()=>{
    const user=userEvent.setup();
    render(<HistoryView project={project()}/>);
    await user.click(await screen.findByText('Change 2'));
    await user.click(await screen.findByText('Restore only this file'));
    expect((screen.getByLabelText('File path') as HTMLInputElement).value).toBe('index.html');
    await user.click(screen.getByText('Restore this file'));
    await screen.findByText(/Restored index.html/);
    expect(calls.find(x=>x.method==='POST')?.body).toEqual({commit:C(2),expected_head:C(1),path:'index.html'});
  });

  it('separates server and owner copy health and checks the selected recovery point',async()=>{
    const user=userEvent.setup();
    handler=method=>({status:200,body:method==='POST'?{ok:true}:{snapshots:[{id:R1,trigger:'before_restore',created_at:hoursAgo(1),full_name:'org/site',size_bytes:100,primary_state:'verified',owner_state:'unavailable'}]}});
    render(<MirrorBackupView project={project()}/>);
    await screen.findByText('Your drive · Storage unavailable');
    expect(screen.getByText('Server · Verified')).toBeTruthy();
    await user.click(screen.getByText('Check now'));
    await screen.findByText(/server copy opened/);
    expect(calls.find(x=>x.method==='POST')?.path).toBe('/api/v1/projects/'+PROJECT_ID+'/snapshots/'+R1+'/verify');
  });

  it('lists versions in plain words, newest first, with the current one marked and restores explained', async () => {
    render(<HistoryView project={project()} />);
    expect(await screen.findByText('Change 1')).toBeTruthy();
    expect(screen.getByText('Current')).toBeTruthy();
    expect(screen.getByText(/Brought back the files from "Change 3"/)).toBeTruthy();
    expect(screen.getByText(/made by an automated assistant/)).toBeTruthy();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items[0]).toContain('Change 1');
    expect(items[2]).toContain('Change 3');
    expect(screen.getAllByRole('button', { name: /Restore this version/ })).toHaveLength(2); // not on the current one
  });

  it('shows what a version changed when it is opened', async () => {
    const user = userEvent.setup();
    render(<HistoryView project={project()} />);
    await user.click(await screen.findByText('Change 2'));
    expect(await screen.findByText('about.html')).toBeTruthy();
    expect(screen.getByText('Removed')).toBeTruthy();
  });

  it('asks first, says nothing is deleted, and only then restores, naming the version it was looking at', async () => {
    const user = userEvent.setup();
    render(<HistoryView project={project()} />);
    await screen.findByText('Change 2');
    await user.click(screen.getAllByRole('button', { name: /Restore this version/ })[0]);
    expect(screen.getByText(/nothing is deleted/)).toBeTruthy();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Yes, restore it' }));
    expect(await screen.findByText(/Restored: the project now has the files/)).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ commit: C(2), expected_head: C(1) });
    expect(calls.filter((c) => c.method === 'GET' && c.path.startsWith(url())).length).toBeGreaterThanOrEqual(2); // reloaded afterwards
  });

  it('can be cancelled without sending anything', async () => {
    const user = userEvent.setup();
    render(<HistoryView project={project()} />);
    await screen.findByText('Change 2');
    await user.click(screen.getAllByRole('button', { name: /Restore this version/ })[1]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/nothing is deleted/)).toBeNull();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('warns when work is in progress', async () => {
    const user = userEvent.setup();
    inFlight = { sessions: 1, doors: 2 };
    render(<HistoryView project={project()} />);
    await screen.findByText('Change 2');
    await user.click(screen.getAllByRole('button', { name: /Restore this version/ })[0]);
    expect(screen.getByText(/Work is in progress on this project \(1 automated session, 2 shared accesses\)/)).toBeTruthy();
  });

  it('shows the reason, and keeps the list, when the project moved on or the host refused', async () => {
    const user = userEvent.setup();
    restoreAnswer = { status: 409, body: { error: 'The project has changed since you opened this page. Reload to see the latest versions, then choose again.', code: 'head_moved', head: C(7) } };
    render(<HistoryView project={project()} />);
    await screen.findByText('Change 2');
    await user.click(screen.getAllByRole('button', { name: /Restore this version/ })[0]);
    await user.click(screen.getByRole('button', { name: 'Yes, restore it' }));
    expect(await screen.findByText(/The project has changed since you opened this page/)).toBeTruthy();
    expect(screen.queryByText(/Restored: the project now has/)).toBeNull();
    expect(screen.getByText('Change 3')).toBeTruthy();
  });

  it('loads older versions on request and picks the repository when there are several', async () => {
    const user = userEvent.setup();
    const more = handler;
    handler = (m, p, b) => {
      if (m === 'GET' && p === url('?limit=30')) return { status: 200, body: { repository: { id: R1, full_name: 'acme/repo1' }, branch: 'main', head, versions: [v(1, { is_current: true })], has_more: true, in_flight: inFlight } };
      if (m === 'GET' && p === url('?limit=30&skip=1')) return { status: 200, body: { repository: { id: R1, full_name: 'acme/repo1' }, branch: 'main', head, versions: [v(2)], has_more: false, in_flight: inFlight } };
      return more(m, p, b);
    };
    render(<HistoryView project={project([R1, R2])} />);
    await screen.findByText('Change 1');
    expect(screen.getByRole('combobox')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show older versions' }));
    expect(await screen.findByText('Change 2')).toBeTruthy();
    expect(screen.getByText('Change 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show older versions' })).toBeNull();
  });

  it('describes times the way a person would', () => {
    const now = Date.parse('2026-06-10T12:00:00Z');
    expect(ago('2026-06-10T11:59:40Z', now)).toBe('just now');
    expect(ago('2026-06-10T11:58:00Z', now)).toBe('2 minutes ago');
    expect(ago('2026-06-10T09:00:00Z', now)).toBe('3 hours ago');
    expect(ago('2026-06-08T12:00:00Z', now)).toBe('2 days ago');
    expect(ago('2026-01-02T12:00:00Z', now)).toBe(new Date('2026-01-02T12:00:00Z').toLocaleDateString());
  });
});
