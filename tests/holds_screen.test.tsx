// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** Questions waiting for the owner, on the work sessions screen, driven the way a person drives it (the server side is in strict_protocol.test.ts). */
const calls: Array<{ method: string; path: string; body: any }> = [];
let holds: any[];
const PID = '11111111-1111-4111-8111-111111111111';
const SID = '22222222-2222-4222-8222-222222222222';
const session = { id: SID, project_id: PID, session_type: 'automated_work_session', status: 'active', objective: 'Improve the library', executor: { display_name: 'Engine' }, created_at: '2026-01-01T00:00:00Z', access: { repository: 'read_and_push' }, evidence_requirements: [] };

vi.mock('../src/auth/supabase', () => ({
  authFetch: async (input: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const url = new URL(input, 'http://x');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.pathname === `/api/v1/projects/${PID}/work-sessions` && method === 'GET') return ok({ work_sessions: [session] });
    if (url.pathname === `/api/v1/projects/${PID}/holds`) {
      const status = url.searchParams.get('status');
      const sid = url.searchParams.get('session_id');
      return ok({ holds: holds.filter((h) => (!status || h.status === status) && (!sid || h.work_session_id === sid)) });
    }
    const m = /\/holds\/([^/]+)\/clear$/.exec(url.pathname);
    if (m && method === 'POST') {
      const h = holds.find((x) => x.id === m[1]);
      Object.assign(h, { status: 'cleared', clear_note: body.note, cleared_by: { creator_id: 'c', member: null } });
      return ok({ hold: h });
    }
    if (/\/evidence$/.test(url.pathname)) return ok({ evaluation: { ready: true, commit: null, requirements: [] }, submissions: [] });
    if (/\/(attribution|attestations)$/.test(url.pathname)) return ok({ contributions: [], attestations: [] });
    if (/\/promotions$/.test(url.pathname)) return ok({ promotions: [] });
    if (url.pathname === '/api/v1/attestation-authorities') return ok({ authorities: [] });
    return ok({});
  }
}));

import { SessionsView } from '../src/components/SessionsView';

const hold = (over: Record<string, unknown> = {}) => ({
  id: '33333333-3333-4333-8333-333333333333', work_session_id: SID, source: 'agent', raised_by: { kind: 'agent', principal_id: 'p' }, reason: 'This touches the login code. Should I go ahead?',
  subject_commit: null, status: 'open', created_at: '2026-01-02T00:00:00Z', cleared_at: null, clear_note: null, cleared_by: null, ...over
});
beforeEach(() => {
  calls.length = 0;
  holds = [];
});
afterEach(cleanup);

describe('Questions waiting for you', () => {
  it('flags a session with an open question and shows it with who raised it', async () => {
    holds = [hold(), hold({ id: '44444444-4444-4444-8444-444444444444', source: 'gate_failed', raised_by: { kind: 'server' }, reason: 'The independent check reported a failure for commit 5329b9d129fc.' })];
    const user = userEvent.setup();
    render(<SessionsView projectId={PID} />);
    expect(await screen.findByText('2 open questions')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Improve the library/ }));
    const panel = await screen.findByLabelText('Holds');
    expect(within(panel).getByText(/cannot be promoted until each open question/)).toBeTruthy();
    expect(within(panel).getByText('Raised by the assistant · ' + new Date('2026-01-02T00:00:00Z').toLocaleString())).toBeTruthy();
    expect(within(panel).getByText(/your independent check reported a failure/)).toBeTruthy();
    expect(within(panel).getByText(/This touches the login code/)).toBeTruthy();
  });

  it('needs an answer before it can be cleared, sends it, and shows it answered', async () => {
    holds = [hold()];
    const user = userEvent.setup();
    render(<SessionsView projectId={PID} />);
    await user.click(await screen.findByRole('button', { name: /Improve the library/ }));
    const panel = await screen.findByLabelText('Holds');
    const clear = within(panel).getByRole('button', { name: 'Answer and clear' }) as HTMLButtonElement;
    expect(clear.disabled).toBe(true);
    await user.type(within(panel).getByLabelText('Your answer'), 'Yes, go ahead, but keep the old routes.');
    expect(clear.disabled).toBe(false);
    await user.click(clear);
    expect(await within(panel).findByText(/Answered: Yes, go ahead, but keep the old routes\./)).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: `/api/v1/projects/${PID}/work-sessions/${SID}/holds/${holds[0].id}/clear`, body: { note: 'Yes, go ahead, but keep the old routes.' } });
    expect(screen.queryByText(/open question/)).toBeNull();
  });

  it('shows nothing extra for a session with no questions', async () => {
    const user = userEvent.setup();
    render(<SessionsView projectId={PID} />);
    await user.click(await screen.findByRole('button', { name: /Improve the library/ }));
    await screen.findByText(/What it may touch/);
    expect(screen.queryByLabelText('Holds')).toBeNull();
    expect(screen.queryByText(/open question/)).toBeNull();
  });
});
