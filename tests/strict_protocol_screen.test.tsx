// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

/** The strict-protocol card, driven the way a person drives it, against a small in-memory server (the real route is tested in strict_protocol.test.ts). */
const calls: Array<{ method: string; path: string; body: any }> = [];
let enabled = false;
let failNext: string | null = null;
let gateConnected = false;
const WORKFLOW = 'name: custody-gate\n';

vi.mock('../src/auth/supabase', () => ({
  authFetch: async (input: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: input, body });
    if (input.endsWith('/gate')) {
      if (method === 'POST') {
        gateConnected = true;
        return new Response(JSON.stringify({ principal_id: 'p1', key_id: 'k1', algorithm: 'ES256', key_fingerprint: 'ab' }), { status: 201 });
      }
      return new Response(JSON.stringify({ connected: gateConnected, ci: gateConnected ? { principal_id: 'p1', status: 'active', key_fingerprint: 'ab12' } : null, provable: gateConnected && enabled, evidence_type: 'forge.gate', max_age_seconds: 86400, workflow: WORKFLOW }), { status: 200 });
    }
    if (input.endsWith('/gate/disconnect')) {
      gateConnected = false;
      return new Response(JSON.stringify({ connected: false, ci: null, provable: false, evidence_type: 'forge.gate', max_age_seconds: 86400, workflow: WORKFLOW }), { status: 200 });
    }
    if (failNext) {
      const error = failNext;
      failNext = null;
      return new Response(JSON.stringify({ error }), { status: 403 });
    }
    if (method === 'POST') enabled = body.enabled;
    return new Response(JSON.stringify({ enabled, protocol_paths: ['CLAUDE.md', '.github/workflows/**'], effects: ['Sessions cannot touch them.', 'Doors cannot change them.'] }), { status: 200 });
  }
}));

import { StrictProtocolCard } from '../src/components/StrictProtocolCard';

const ID = '11111111-1111-4111-8111-111111111111';
beforeEach(() => {
  calls.length = 0;
  enabled = false;
  failNext = null;
  gateConnected = false;
});
afterEach(cleanup);

describe('Strict protocol card', () => {
  it('shows it off, what it does and which files, and changes nothing until confirmed', async () => {
    const user = userEvent.setup();
    render(<StrictProtocolCard projectId={ID} canChange />);
    expect(await screen.findByText('Off')).toBeTruthy();
    expect(screen.getByText('Doors cannot change them.')).toBeTruthy();
    expect(screen.getByText(/CLAUDE\.md/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0); // asked first
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    await user.click(screen.getByRole('button', { name: 'Turn on the strict protocol' }));
    expect(await screen.findByText('On')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: `/api/v1/projects/${ID}/strict-protocol`, body: { enabled: true } });
  });

  it('turns off in one click and says earlier sessions keep the stricter rule', async () => {
    enabled = true;
    const user = userEvent.setup();
    render(<StrictProtocolCard projectId={ID} canChange />);
    expect(await screen.findByText('On')).toBeTruthy();
    expect(screen.getByText(/keep the stricter rule/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(await screen.findByText('Off')).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ enabled: false });
  });

  it('is read-only for anyone who may not change it, and says who can', async () => {
    render(<StrictProtocolCard projectId={ID} canChange={false} />);
    expect(await screen.findByText('Off')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/Only the owner or an admin of the workspace can turn this on/)).toBeTruthy();
    cleanup();
    enabled = true;
    render(<StrictProtocolCard projectId={ID} canChange={false} />);
    expect(await screen.findByText(/can turn this off/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the server\'s refusal and leaves the state as it was', async () => {
    const user = userEvent.setup();
    render(<StrictProtocolCard projectId={ID} canChange />);
    await screen.findByText('Off');
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    failNext = 'Only the owner or an admin of the workspace can change the strict protocol.';
    await user.click(screen.getByRole('button', { name: 'Turn on the strict protocol' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Only the owner or an admin');
    expect(screen.getByText('Off')).toBeTruthy();
  });

  describe('the independent check (your CI)', () => {
    it('is not offered while the protocol is off, and says nothing independent checks the work when it is on without a CI', async () => {
      render(<StrictProtocolCard projectId={ID} canChange />);
      await screen.findByText('Off');
      expect(screen.queryByText(/Independent check/)).toBeNull();
      cleanup();
      enabled = true;
      render(<StrictProtocolCard projectId={ID} canChange />);
      expect(await screen.findByText(/nothing independent checks the work/)).toBeTruthy();
    });

    it('makes the key in the browser, sends only the public half, and hands over the key file and the workflow', async () => {
      enabled = true;
      const user = userEvent.setup();
      render(<StrictProtocolCard projectId={ID} projectName="My Site" canChange />);
      await user.click(await screen.findByRole('button', { name: 'Set up the check' }));
      expect(await screen.findByText(/cannot be shown again/)).toBeTruthy();
      const sent = calls.find((c) => c.method === 'POST' && c.path.endsWith('/gate'))!.body;
      expect(Object.keys(sent)).toEqual(['public_key']);
      expect(sent.public_key).toMatchObject({ kty: 'EC', crv: 'P-256' });
      expect(JSON.stringify(sent)).not.toContain('"d"');
      expect(screen.getByRole('button', { name: 'Save the key file' })).toBeTruthy();
      expect(screen.getByText('CUSTODY_CI_KEY')).toBeTruthy();
      expect(screen.getByText('.github/workflows/custody-gate.yml')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'I have saved them' }));
      expect(await screen.findByText(/Connected\./)).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Disconnect' }));
      expect(await screen.findByText(/Not connected/)).toBeTruthy();
    });

    it('is read-only for anyone who may not change it', async () => {
      enabled = true;
      render(<StrictProtocolCard projectId={ID} canChange={false} />);
      expect(await screen.findByText(/Only the owner or an admin of the workspace can set this up/)).toBeTruthy();
      expect(screen.queryByRole('button')).toBeNull();
    });
  });
});
