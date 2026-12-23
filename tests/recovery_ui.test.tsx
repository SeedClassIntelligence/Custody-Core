// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthGate } from '../src/auth/AuthGate';
const mock = vi.hoisted(() => ({
  link: vi.fn(),
  reset: vi.fn(),
  otp: vi.fn(),
  change: vi.fn(),
  getUser: vi.fn(),
  fetch: vi.fn()
}));
vi.mock('../src/auth/supabase', () => ({
  initialLink: mock.link,
  recoveryUser: Promise.resolve('owner'),
  authFetch: mock.fetch,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: null } }),
      getUser: mock.getUser,
      resetPasswordForEmail: mock.reset,
      signInWithOtp: mock.otp,
      updateUser: mock.change,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    }
  }
}));
const open = () => render(<AuthGate>{() => <div>Private workspace</div>}</AuthGate>);
beforeEach(() => {
  mock.link.mockReturnValue(null);
  mock.reset.mockResolvedValue({ error: null });
  mock.otp.mockResolvedValue({ error: null });
  mock.getUser.mockResolvedValue({
    data: { user: { id: 'owner', email: 'owner@example.test', email_confirmed_at: 'verified' } }
  });
  mock.change.mockResolvedValue({ data: { user: { id: 'owner' } } });
  mock.fetch.mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it('requests a reset on this origin and never creates an account for passwordless sign-in', async () => {
  open();
  fireEvent.click(await screen.findByText('Forgot password?'));
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.test' } });
  fireEvent.click(screen.getByText('Send password reset'));
  await screen.findByText(/If this address/);
  expect(mock.reset).toHaveBeenCalledWith('owner@example.test', { redirectTo: location.origin + '/app/' });
  fireEvent.click(screen.getByText('Back to sign in'));
  fireEvent.click(screen.getByText('Email me a sign-in link'));
  fireEvent.click(screen.getByText('Send sign-in link'));
  await screen.findByText(/If this address/);
  expect(mock.otp).toHaveBeenCalledWith({
    email: 'owner@example.test',
    options: { shouldCreateUser: false, emailRedirectTo: location.origin + '/app/' }
  });
});
it('checks the recipient and both new passwords before continuing to verification', async () => {
  mock.link.mockReturnValue('checking');
  open();
  await screen.findByText('owner@example.test');
  const enter = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), { target: { value } });
  enter('New password', 'test-fixture-one');
  enter('Confirm password', 'test-fixture-two');
  fireEvent.click(screen.getByText('Save new password'));
  await screen.findByText(/do not match/);
  expect(mock.change).not.toHaveBeenCalled();
  enter('Confirm password', 'test-fixture-one');
  fireEvent.click(screen.getByText('Save new password'));
  await screen.findByText('Password saved');
  expect(mock.change).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Private workspace')).toBeNull();
  expect(JSON.stringify(mock.fetch.mock.calls)).not.toContain('test-fixture');
  await waitFor(() => expect(mock.fetch).toHaveBeenCalledTimes(1));
});
it('does not present a password form for an expired link', async () => {
  mock.link.mockReturnValue('expired');
  open();
  await screen.findByText('Link unavailable');
  expect(screen.queryByLabelText('New password')).toBeNull();
});
