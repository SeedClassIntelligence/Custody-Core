// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const calls: Array<{ method: string; path: string; body: any }> = [];
let handler: (method: string, path: string, body: any) => { status: number; body: any };
vi.mock('../src/auth/supabase', () => ({
  authFetch: async (input: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: input, body });
    const out = handler(method, input, body);
    return new Response(JSON.stringify(out.body), { status: out.status, headers: { 'Content-Type': 'application/json' } });
  }
}));
import { TeamView } from '../src/components/TeamView';

const PROJECTS = [{ id: 'pa', name: 'Marketing site' }, { id: 'pb', name: 'Mobile app' }];

const member = (over: Record<string, unknown>) => ({ id: 'm', email: 'x@example.com', display_name: null, role: 'viewer', projects: [], status: 'active', joined_at: '2026-01-01T00:00:00Z', ...over });
let members: any[];
let myRole: string;
beforeEach(() => {
  calls.length = 0;
  myRole = 'owner';
  members = [member({ id: 'o', email: 'owner@example.com', display_name: 'Olivia Owner', role: 'owner', status: 'owner' }), member({ id: 'a1', email: 'ann@example.com', display_name: 'Ann', role: 'admin' }), member({ id: 'v1', email: 'vic@example.com', role: 'viewer' }), member({ id: 'i1', email: 'new@example.com', role: 'viewer', status: 'invited', joined_at: null })];
  handler = (method, path, body) => {
    if (method === 'GET' && path === '/api/v1/team') return { status: 200, body: { me: { role: myRole, email: 'me@example.com', display_name: 'Me' }, mode: 'single', members } };
    if (method === 'GET' && path === '/api/v1/usage') return { status: 200, body: { usage: { projects: { used: 3, limit: 50 }, repositories: { used: 8, limit: 300 }, doors: { used: 1, limit: 200 } } } };
    if (method === 'POST' && path === '/api/v1/team/invitations') return { status: 201, body: { member: member({ id: 'n', email: body.email.toLowerCase(), role: body.role, status: 'invited', joined_at: null }) } };
    if (method === 'POST' && /\/projects$/.test(path)) return { status: 200, body: { member: member({ role: 'projects', projects: body.projects }) } };
    if (method === 'POST' && /\/role$/.test(path)) return { status: 200, body: { member: member({ role: body.role }) } };
    if (method === 'POST' && /\/remove$/.test(path)) return { status: 200, body: { member: member({}) } };
    throw new Error(`unhandled ${method} ${path}`);
  };
});
afterEach(cleanup);

describe('Team', () => {
  it('shows what the workspace uses against its limits', async () => {
    render(<TeamView projects={PROJECTS} />);
    expect((await screen.findByLabelText('What this workspace uses')).textContent).toBe('In use: 3 of 50 projects, 8 of 300 repositories, 1 of 200 open doors.');
  });

  it('lists the owner and the people, with who is invited but has not signed in', async () => {
    render(<TeamView projects={PROJECTS} />);
    expect(await screen.findByText('Olivia Owner')).toBeTruthy();
    expect(screen.getByText('Owner')).toBeTruthy();
    expect(screen.getByText('Ann')).toBeTruthy();
    expect(screen.getByText(/invited, has not signed in yet/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(3); // the admin, the viewer and the invited one: never the owner
  });

  it('the owner invites a viewer by default or an admin, and is told what to pass on', async () => {
    const user = userEvent.setup();
    render(<TeamView projects={PROJECTS} />);
    await user.type(await screen.findByLabelText(/Their email address/), 'Pat@Example.com');
    await user.click(screen.getByRole('radio', { name: /^Admin/ }));
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/pat@example.com is invited.*sign in at .* with that exact email address/);
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'Pat@Example.com', role: 'admin' });
  });

  it('an admin can invite and manage viewers, but is not offered admins', async () => {
    const user = userEvent.setup();
    myRole = 'admin';
    render(<TeamView projects={PROJECTS} />);
    await screen.findByText('Ann');
    expect(screen.queryByLabelText(/^Admin/)).toBeNull();
    expect(screen.getByText(/Only the owner can invite another admin/)).toBeTruthy();
    expect(screen.queryByLabelText('Role of ann@example.com')).toBeNull(); // another admin is not theirs to change
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2); // the viewer and the invited viewer
    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
    expect(screen.getByText(/lose access straight away/)).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/remove'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Remove them' }));
    await waitFor(() => expect(calls.some((c) => c.path === '/api/v1/team/members/v1/remove')).toBe(true));
  });

  it('the owner changes a role', async () => {
    const user = userEvent.setup();
    render(<TeamView projects={PROJECTS} />);
    await user.selectOptions(await screen.findByLabelText('Role of vic@example.com'), 'admin');
    await waitFor(() => expect(calls.find((c) => c.path === '/api/v1/team/members/v1/role')?.body).toEqual({ role: 'admin' }));
  });

  it('invites someone to specific projects, each as view or admin (the owner can give admin)', async () => {
    const user = userEvent.setup();
    render(<TeamView projects={PROJECTS} />);
    await user.type(await screen.findByLabelText(/Their email address/), 'sam@example.com');
    await user.click(screen.getByLabelText(/Specific projects/));
    await user.selectOptions(screen.getByLabelText('Access to Marketing site'), 'viewer');
    await user.selectOptions(screen.getByLabelText('Access to Mobile app'), 'admin');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    await screen.findByRole('status');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'sam@example.com', role: 'projects', projects: [{ project_id: 'pa', role: 'viewer' }, { project_id: 'pb', role: 'admin' }] });
  });

  it('invites a viewer who is admin of one project', async () => {
    const user = userEvent.setup();
    render(<TeamView projects={PROJECTS} />);
    await user.type(await screen.findByLabelText(/Their email address/), 'val@example.com');
    await user.selectOptions(screen.getByLabelText('Access to Mobile app'), 'admin');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    await screen.findByRole('status');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'val@example.com', role: 'viewer', projects: [{ project_id: 'pb', role: 'admin' }] });
  });

  it('an admin is not offered the admin choice for a project', async () => {
    myRole = 'admin';
    const user = userEvent.setup();
    render(<TeamView projects={PROJECTS} />);
    await user.click(await screen.findByLabelText(/Specific projects/));
    const options = Array.from((screen.getByLabelText('Access to Mobile app') as HTMLSelectElement).options).map((o) => o.textContent);
    expect(options).toEqual(['No access', 'Can view']);
  });

  it('shows what each person can reach, and edits it', async () => {
    const user = userEvent.setup();
    members.push(member({ id: 'p1', email: 'lim@example.com', role: 'projects', projects: [{ project_id: 'pa', role: 'viewer' }] }), member({ id: 'p2', email: 'adm@example.com', role: 'viewer', projects: [{ project_id: 'pb', role: 'admin' }] }));
    render(<TeamView projects={PROJECTS} />);
    expect(await screen.findByText('Marketing site (view)')).toBeTruthy();
    expect(screen.getByText('All projects; admin of Mobile app')).toBeTruthy();
    const row = screen.getByText('lim@example.com').closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'Project access' }));
    await user.selectOptions(within(row).getByLabelText('Access to Mobile app'), 'viewer');
    await user.click(screen.getByRole('button', { name: 'Save access' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/api/v1/team/members/p1/projects')?.body).toEqual({ projects: [{ project_id: 'pa', role: 'viewer' }, { project_id: 'pb', role: 'viewer' }] }));
  });

  it('an admin sees the owner\'s admin grant on a project but cannot change it', async () => {
    myRole = 'admin';
    members.push(member({ id: 'p2', email: 'adm@example.com', role: 'viewer', projects: [{ project_id: 'pb', role: 'admin' }] }));
    const user = userEvent.setup();
    render(<TeamView projects={PROJECTS} />);
    const row = (await screen.findByText('adm@example.com')).closest('li')!;
    await user.click(within(row).getByRole('button', { name: 'Project access' }));
    expect((within(row).getByLabelText('Access to Mobile app') as HTMLSelectElement).disabled).toBe(true);
  });

  it('a viewer sees the team and nothing to change', async () => {
    myRole = 'viewer';
    render(<TeamView projects={PROJECTS} />);
    expect(await screen.findByText('Ann')).toBeTruthy();
    expect(screen.getByText(/You can see the team but not change it/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('shows the server\'s reason when an invitation is refused', async () => {
    const user = userEvent.setup();
    const inner = handler;
    handler = (m, p, b) => (m === 'POST' && p.endsWith('/invitations') ? { status: 409, body: { error: 'That person has already been invited.' } } : inner(m, p, b));
    render(<TeamView projects={PROJECTS} />);
    await user.type(await screen.findByLabelText(/Their email address/), 'dup@example.com');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('That person has already been invited.')).toBeTruthy();
  });
});
