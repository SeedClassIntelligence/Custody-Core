// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** The "Connect my agent" screen, driven like a person, with a small in-memory server. The real server side is tested in agents.test.ts. */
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

import { AgentsView } from '../src/components/AgentsView';
import { agentBrief, agentFile, makeAgentKey } from '../src/utils/agentKey';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const project = { id: PROJECT_ID, creator_id: 'c', name: 'My Site', purpose: 'x', status: 'active', created_at: '2026-01-01T00:00:00Z', repositories: [] } as any;
const AID = '44444444-4444-4444-8444-444444444444';
const KID = '55555555-5555-4555-8555-555555555555';
const agent = (over: Record<string, unknown> = {}) => ({ id: AID, name: 'Cursor for My Site', kind: 'cursor', status: 'active', access: 'look_only', project_ids: [PROJECT_ID], created_at: new Date().toISOString(), last_seen_at: null, key_fingerprint: 'f'.repeat(64), ...over });

let recordBody: any;
let existing: any[];
let seenAfter = Infinity; // how many polls before the agent "connects"
let polls = 0;
let blobs: Blob[];

beforeEach(() => {
  calls.length = 0;
  recordBody = { sessions: { total: 0, by_status: {} }, pushes: { accepted: 0, refused: 0, refused_by_reason: {} }, holds: { raised_by_agent: 0, raised_by_server: 0, open: 0, cleared: 0 }, promotions: { completed: 0, pending: 0, rejected: 0, failed: 0 }, independent_check: { sessions_checked: 0, passed: 0, failed: 0, no_result: 0, nothing_pushed: 0 }, note: 'A record, not a score.' };
  existing = [];
  polls = 0;
  seenAfter = Infinity;
  blobs = [];
  (URL as any).createObjectURL = (b: Blob) => (blobs.push(b), 'blob:x');
  (URL as any).revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = () => {};
  handler = (method, path, body) => {
    if (method === 'GET' && path === `/api/v1/agents?project_id=${PROJECT_ID}`) return { status: 200, body: { agents: existing } };
    if (method === 'POST' && path === '/api/v1/agents') return { status: 201, body: { agent: agent({ name: body.name, kind: body.kind, access: body.access }), key_id: KID, algorithm: 'ES256' } };
    if (method === 'GET' && path === `/api/v1/agents/${AID}`) return { status: 200, body: { agent: agent({ last_seen_at: ++polls >= seenAfter ? new Date().toISOString() : null }) } };
    if (method === 'GET' && path === `/api/v1/agents/${AID}/record`) return { status: 200, body: { agent: { id: AID, name: 'Cursor for My Site' }, record: recordBody } };
    const m = /^\/api\/v1\/agents\/([^/]+)\/(pause|resume|disconnect)$/.exec(path);
    if (method === 'POST' && m) return { status: 200, body: { agent: agent({ status: m[2] === 'pause' ? 'suspended' : m[2] === 'resume' ? 'active' : 'revoked' }) } };
    throw new Error(`unhandled ${method} ${path}`);
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const blobText = (b: Blob) =>
  new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.readAsText(b);
  });

describe('Connect my agent', () => {
  it('makes the key in the browser, sends only the public half, and hands over a file with the private half', async () => {
    const user = userEvent.setup();
    render(<AgentsView project={project} />);
    await user.click(await screen.findByRole('button', { name: 'Connect my agent' }));
    await user.click(screen.getByRole('button', { name: 'Cursor' }));
    expect((screen.getByDisplayValue('Cursor for My Site') as HTMLInputElement).value).toBe('Cursor for My Site');
    await user.click(screen.getByLabelText(/Look only/));
    await user.click(screen.getByRole('button', { name: 'Create access' }));
    const brief = await screen.findByTestId('brief');

    const sent = calls.find((c) => c.method === 'POST')!.body;
    expect(sent).toMatchObject({ name: 'Cursor for My Site', kind: 'cursor', project_id: PROJECT_ID, access: 'look_only' });
    expect(Object.keys(sent.public_key).sort()).toEqual(['crv', 'kty', 'x', 'y']); // no private member, no browser extras
    expect(JSON.stringify(calls)).not.toContain('"d"');

    await user.click(screen.getByRole('button', { name: /Download custody-agent-cursor.json/ }));
    const file = JSON.parse(await blobText(blobs[0]));
    expect(file).toMatchObject({ principal_id: AID, key_id: KID, algorithm: 'ES256', project_id: PROJECT_ID, custody_core_url: window.location.origin });
    expect(file.private_key_jwk).toMatchObject({ kty: 'EC', crv: 'P-256', x: sent.public_key.x, y: sent.public_key.y }); // the file's key is the registered one
    expect(typeof file.private_key_jwk.d).toBe('string');

    // The instructions contain nothing secret, and say what this agent can and cannot do.
    expect(brief.textContent).toContain('/api/v2/openapi.json');
    expect(brief.textContent).toContain('cannot push');
    expect(brief.textContent).not.toContain(file.private_key_jwk.d);
    expect(screen.getByText(/cannot be shown again/)).toBeTruthy();
  });

  it('waits for the agent and shows when it has connected', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    seenAfter = 2;
    render(<AgentsView project={project} />);
    await user.click(await screen.findByRole('button', { name: 'Connect my agent' }));
    await user.click(screen.getByRole('button', { name: 'Create access' }));
    await screen.findByTestId('brief');
    expect(screen.getByText(/Waiting for .* to connect/)).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(screen.queryByText(/has connected/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(await screen.findByText(/has connected/)).toBeTruthy();
  });

  it('describes "work on my code" as needing approval, and gives a fresh name when one is taken', async () => {
    const user = userEvent.setup();
    existing = [agent({ name: 'Claude Code for My Site', kind: 'claude-code', access: 'propose' })];
    render(<AgentsView project={project} />);
    await user.click(await screen.findByRole('button', { name: 'Connect my agent' }));
    expect(screen.getByText(/Every piece of work waits for your approval/)).toBeTruthy();
    expect((screen.getByDisplayValue(/Claude Code for My Site 2/) as HTMLInputElement).value).toBe('Claude Code for My Site 2');
    await user.click(screen.getByRole('button', { name: 'Create access' }));
    await screen.findByTestId('brief');
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ name: 'Claude Code for My Site 2', access: 'propose' });
    expect(screen.getByTestId('brief').textContent).toContain('push your changes to your own branch');
  });

  it('shows the server\'s reason when it fails, and creates no file', async () => {
    const user = userEvent.setup();
    const inner = handler;
    handler = (m, p, b) => (m === 'POST' && p === '/api/v1/agents' ? { status: 409, body: { error: 'This creator already has a principal named "x".' } } : inner(m, p, b));
    render(<AgentsView project={project} />);
    await user.click(await screen.findByRole('button', { name: 'Connect my agent' }));
    await user.click(screen.getByRole('button', { name: 'Create access' }));
    expect(await screen.findByText(/already has a principal named/)).toBeTruthy();
    expect(screen.queryByTestId('brief')).toBeNull();
    expect(blobs).toHaveLength(0);
  });
});

describe('Connected agents', () => {
  it('lists them in plain words, and pauses, resumes and disconnects (with a warning)', async () => {
    const user = userEvent.setup();
    existing = [agent({ last_seen_at: new Date(Date.now() - 3 * 3600_000).toISOString() })];
    render(<AgentsView project={project} />);
    expect(await screen.findByText('Cursor for My Site')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.getByText(/Can look only · last seen 3 hours ago/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(calls.find((c) => c.path.endsWith('/pause'))).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(screen.getByText(/lose access straight away, for good/)).toBeTruthy();
    expect(calls.some((c) => c.path.endsWith('/disconnect'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Disconnect it' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/disconnect'))).toBe(true));
  });

  it('shows a paused and a disconnected agent differently, with Resume only for the paused one', async () => {
    existing = [agent({ id: 'a1', name: 'Paused one', status: 'suspended' }), agent({ id: 'a2', name: 'Gone one', status: 'revoked' })];
    render(<AgentsView project={project} />);
    expect(await screen.findByText('Paused')).toBeTruthy();
    expect(screen.getByText('Disconnected')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Resume' })).toHaveLength(1);
    expect(screen.getByText(/has not connected yet/)).toBeTruthy(); // the paused one
    expect(screen.getByText(/never connected/)).toBeTruthy(); // the disconnected one
  });
});

describe('the key and the instructions', () => {
  it('makes a P-256 key whose public half is bare, and a file and brief that carry the right things', async () => {
    const k = await makeAgentKey();
    expect(Object.keys(k.publicJwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    expect(k.privateJwk.d).toBeTruthy();
    expect(k.publicJwk.x).toBe(k.privateJwk.x);
    const file = JSON.parse(agentFile({ origin: 'https://c.example', projectId: 'p', projectName: 'P', principalId: 'i', keyId: 'k', privateJwk: k.privateJwk }));
    expect(file).toMatchObject({ custody_core_url: 'https://c.example', api_description: 'https://c.example/api/v2/openapi.json', principal_id: 'i', key_id: 'k', algorithm: 'ES256' });
    const brief = agentBrief({ origin: 'https://c.example', projectName: 'P', fileName: 'f.json', canPush: true });
    expect(brief).not.toContain(k.privateJwk.d);
    expect(brief).toContain('f.json');
  });
});

describe('Track record', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    existing = [agent()];
    render(<AgentsView project={project} />);
    await user.click(await screen.findByRole('button', { name: 'Track record' }));
  };
  it('says plainly that there is nothing yet', async () => {
    const user = userEvent.setup();
    await open(user);
    expect(await screen.findByText(/No sessions yet/)).toBeTruthy();
  });
  it('states what happened in words and numbers, with the independent check, and says it is not a score', async () => {
    recordBody = {
      sessions: { total: 4, by_status: { closed: 1, active: 3 } }, pushes: { accepted: 2, refused: 1, refused_by_reason: { path_not_allowed: 1 } },
      holds: { raised_by_agent: 1, raised_by_server: 2, open: 3, cleared: 0 }, promotions: { completed: 1, pending: 1, rejected: 0, failed: 0 },
      independent_check: { sessions_checked: 4, passed: 1, failed: 1, no_result: 0, nothing_pushed: 2 }, note: 'A record, not a score. Counts come from this project\'s own records.'
    };
    const user = userEvent.setup();
    await open(user);
    const panel = await screen.findByLabelText('Track record');
    expect(within(panel).getByText(/4 sessions so far: 1 closed, 3 active\./)).toBeTruthy();
    expect(within(panel).getByText('Pushes: 2 accepted, 1 refused (1 path not allowed).')).toBeTruthy();
    expect(within(panel).getByText(/1 raised by the agent, 2 raised by the server, 3 still open/)).toBeTruthy();
    expect(within(panel).getByText(/1 passed, 1 failed, 0 with no result yet, 2 where nothing was pushed/)).toBeTruthy();
    expect(within(panel).getByText(/A record, not a score/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Hide track record' }));
    expect(screen.queryByLabelText('Track record')).toBeNull();
  });
});
