// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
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

const member = (over: Record<string, unknown>) => ({ id: 'm', email: 'x@example.com', display_name: null, role: 'viewer', status: 'active', joined_at: '2026-01-01T00:00:00Z', ...over });
let members: any[];
let myRole: string;
beforeEach(() => {
  calls.length = 0;
  myRole = 'owner';
  members = [member({ id: 'o', email: 'owner@example.com', display_name: 'Olivia Owner', role: 'owner', status: 'owner' }), member({ id: 'a1', email: 'ann@example.com', display_name: 'Ann', role: 'admin' }), member({ id: 'v1', email: 'vic@example.com', role: 'viewer' }), member({ id: 'i1', email: 'new@example.com', role: 'viewer', status: 'invited', joined_at: null })];
  handler = (method, path, body) => {
    if (method === 'GET' && path === '/api/v1/team') return { status: 200, body: { me: { role: myRole, email: 'me@example.com', display_name: 'Me' }, mode: 'single', members } };
    if (method === 'POST' && path === '/api/v1/team/invitations') return { status: 201, body: { member: member({ id: 'n', email: body.email.toLowerCase(), role: body.role, status: 'invited', joined_at: null }) } };
    if (method === 'POST' && /\/role$/.test(path)) return { status: 200, body: { member: member({ role: body.role }) } };
    if (method === 'POST' && /\/remove$/.test(path)) return { status: 200, body: { member: member({}) } };
    throw new Error(`unhandled ${method} ${path}`);
  };
});
afterEach(cleanup);

describe('Team', () => {
  it('lists the owner and the people, with who is invited but has not signed in', async () => {
    render(<TeamView />);
    expect(await screen.findByText('Olivia Owner')).toBeTruthy();
    expect(screen.getByText('Owner')).toBeTruthy();
    expect(screen.getByText('Ann')).toBeTruthy();
    expect(screen.getByText(/invited, has not signed in yet/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(3); // the admin, the viewer and the invited one: never the owner
  });

  it('the owner invites a viewer by default or an admin, and is told what to pass on', async () => {
    const user = userEvent.setup();
    render(<TeamView />);
    await user.type(await screen.findByLabelText(/Their email address/), 'Pat@Example.com');
    await user.click(screen.getByLabelText(/Admin/));
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/pat@example.com is invited.*sign in at .* with that exact email address/);
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'Pat@Example.com', role: 'admin' });
  });

  it('an admin can invite and manage viewers, but is not offered admins', async () => {
    const user = userEvent.setup();
    myRole = 'admin';
    render(<TeamView />);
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
    render(<TeamView />);
    await user.selectOptions(await screen.findByLabelText('Role of vic@example.com'), 'admin');
    await waitFor(() => expect(calls.find((c) => c.path === '/api/v1/team/members/v1/role')?.body).toEqual({ role: 'admin' }));
  });

  it('a viewer sees the team and nothing to change', async () => {
    myRole = 'viewer';
    render(<TeamView />);
    expect(await screen.findByText('Ann')).toBeTruthy();
    expect(screen.getByText(/You can see the team but not change it/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Invite' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('shows the server\'s reason when an invitation is refused', async () => {
    const user = userEvent.setup();
    const inner = handler;
    handler = (m, p, b) => (m === 'POST' && p.endsWith('/invitations') ? { status: 409, body: { error: 'That person has already been invited.' } } : inner(m, p, b));
    render(<TeamView />);
    await user.type(await screen.findByLabelText(/Their email address/), 'dup@example.com');
    await user.click(screen.getByRole('button', { name: 'Invite' }));
    expect(await screen.findByText('That person has already been invited.')).toBeTruthy();
  });
});
