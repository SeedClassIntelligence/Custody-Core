// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/** The Publishing card, driven the way a person drives it, against a small in-memory server (the real routes are tested in sites.test.ts). */
const calls: Array<{ method: string; path: string; body: any }> = [];
let connected = false;
let site: any = null;
let failWith: string | null = null;
const PRESETS = [
  { id: 'vite', label: 'Vite or React (npm run build, folder dist)', build_command: 'npm run build', output_dir: 'dist' },
  { id: 'custom', label: 'Something else (you say the command and the folder)', build_command: '', output_dir: '' }
];
const view = () => ({ connected, connection: connected ? { account_id: 'a'.repeat(32), token_hint: 'wxyz' } : null, presets: PRESETS, site });

vi.mock('../src/auth/supabase', () => ({
  authFetch: async (input: string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: input, body });
    if (failWith) {
      const error = failWith;
      failWith = null;
      return new Response(JSON.stringify({ error }), { status: 422 });
    }
    if (input === '/api/v1/cloudflare' && method === 'POST') {
      connected = true;
      return new Response(JSON.stringify({ connection: {} }), { status: 200 });
    }
    if (input === '/api/v1/cloudflare/disconnect') {
      connected = false;
      return new Response(JSON.stringify({ connection: null }), { status: 200 });
    }
    if (input.endsWith('/site') && method === 'POST') {
      site = { repository: 'acme/shop', pages_project: 'shop-abc', production_branch: 'main', preset: body.preset, build_command: '', output_dir: '', root_dir: '', live: { address: 'https://shop-abc.pages.dev', latest: null }, live_error: null, domains: [] };
      return new Response(JSON.stringify(view()), { status: 201 });
    }
    if (input.endsWith('/site/domains') && method === 'POST') {
      site.domains.push({ name: body.hostname, status: 'pending', validation: 'CNAME record not set' });
      return new Response(JSON.stringify(view()), { status: 201 });
    }
    if (input.endsWith('/site/deploy')) {
      site.live.latest = { id: 'd1', url: null, environment: 'production', stage: 'queued', status: 'active', createdOn: null };
      return new Response(JSON.stringify(view()), { status: 200 });
    }
    return new Response(JSON.stringify(view()), { status: 200 });
  }
}));

import { SiteCard } from '../src/components/SiteCard';

const project = { id: 'p1', creator_id: 'c', name: 'Shop', purpose: 'x', status: 'active', created_at: '2026-01-01T00:00:00Z', repositories: [{ id: 'r1', full_name: 'acme/shop', locked_at: null }] } as any;
beforeEach(() => {
  calls.length = 0;
  connected = false;
  site = null;
  failWith = null;
});
afterEach(cleanup);

describe('Publishing card', () => {
  it('explains what it does, and asks for the two things needed from Cloudflare', async () => {
    render(<SiteCard project={project} canChange />);
    expect(await screen.findByLabelText('Account ID')).toBeTruthy();
    expect(screen.getByText(/only changes when you approve work/)).toBeTruthy();
    expect(screen.getByText(/Cloudflare Pages, Edit/)).toBeTruthy();
  });

  it('connects Cloudflare, sends the token once, and never shows it again', async () => {
    const user = userEvent.setup();
    render(<SiteCard project={project} canChange />);
    await user.type(await screen.findByLabelText('Account ID'), 'a'.repeat(32));
    await user.type(screen.getByLabelText('API token'), 'secret-token-0123456789abcd');
    await user.click(screen.getByRole('button', { name: 'Connect Cloudflare' }));
    expect(await screen.findByText(/token ending wxyz/)).toBeTruthy();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/v1/cloudflare', body: { account_id: 'a'.repeat(32), api_token: 'secret-token-0123456789abcd' } });
    expect(document.body.textContent).not.toContain('secret-token-0123456789abcd');
  });

  it('sets up the site for a chosen repository and kind, then shows the live address and starts a build', async () => {
    connected = true;
    const user = userEvent.setup();
    render(<SiteCard project={project} canChange />);
    await user.selectOptions(await screen.findByLabelText('What kind of site is it?'), 'vite');
    await user.click(screen.getByRole('button', { name: 'Set up the site' }));
    const link = await screen.findByRole('link', { name: 'https://shop-abc.pages.dev' });
    expect(link.getAttribute('href')).toBe('https://shop-abc.pages.dev');
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/site'))!.body).toEqual({ repository_id: 'r1', preset: 'vite' });
    await user.click(screen.getByRole('button', { name: 'Build and publish now' }));
    expect(await screen.findByText(/Latest build: queued, active/)).toBeTruthy();
  });

  it('attaches an address and says what Cloudflare still needs', async () => {
    connected = true;
    site = { repository: 'acme/shop', pages_project: 'shop-abc', production_branch: 'main', preset: 'vite', build_command: '', output_dir: '', root_dir: '', live: { address: 'https://shop-abc.pages.dev', latest: null }, live_error: null, domains: [] };
    const user = userEvent.setup();
    render(<SiteCard project={project} canChange />);
    await user.type(await screen.findByLabelText('Address'), 'www.example.com');
    await user.click(screen.getByRole('button', { name: 'Add address' }));
    expect(await screen.findByText(/www\.example\.com/)).toBeTruthy();
    expect(screen.getByText(/CNAME record not set/)).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/domains'))!.body).toEqual({ hostname: 'www.example.com' });
  });

  it('shows Cloudflare\'s own message when it refuses', async () => {
    connected = true;
    const user = userEvent.setup();
    render(<SiteCard project={project} canChange />);
    await screen.findByRole('button', { name: 'Set up the site' });
    expect(screen.queryByRole('alert')).toBeNull();
    failWith = 'The GitHub app is not installed on this repository. If Cloudflare cannot see it: Connect to Git.';
    await user.click(screen.getByRole('button', { name: 'Set up the site' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/GitHub app is not installed/);
  });

  it('is read-only for anyone who may not change it', async () => {
    connected = true;
    site = { repository: 'acme/shop', pages_project: 'shop-abc', production_branch: 'main', preset: 'vite', build_command: '', output_dir: '', root_dir: '', live: { address: 'https://shop-abc.pages.dev', latest: null }, live_error: null, domains: [{ name: 'www.example.com', status: 'active', validation: null }] };
    render(<SiteCard project={project} canChange={false} />);
    expect(await screen.findByRole('link', { name: 'https://shop-abc.pages.dev' })).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(within(screen.getByLabelText('Publishing')).queryByLabelText('Address')).toBeNull();
  });
});
