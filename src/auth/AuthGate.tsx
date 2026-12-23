import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Shield, Loader2, AlertCircle, KeyRound, LogIn } from 'lucide-react';
import QRCode from 'qrcode';
import { supabase, authFetch, initialLink, recoveryUser } from './supabase';
import { OtherMethods } from './AccountSecurity';

export interface AuthInfo {
  email: string;
  signOut: () => Promise<void>;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'not_configured' }
  | { kind: 'signed_out'; notice?: string }
  | { kind: 'enroll'; otpauthUri: string; secret: string }
  | { kind: 'challenge'; lockedUntil: string | null }
  | { kind: 'ready'; email: string }
  | { kind: 'error'; message: string };

async function readJson(res: Response): Promise<any> {
  return res.json().catch(() => ({}));
}

const card = 'bg-zinc-900 border border-zinc-700/80 rounded-2xl max-w-md w-full shadow-2xl overflow-hidden';
const input =
  'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500';
const button =
  'w-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-medium px-4 py-2.5 rounded-lg text-sm flex items-center justify-center gap-2 transition-colors';

function Shell({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex items-center justify-center p-4 font-sans">
      <div className={card}>
        <div className="px-6 py-5 border-b border-zinc-800 bg-zinc-950 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
            <Shield className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold">{title}</h1>
            <p className="text-xs text-zinc-400">{subtitle}</p>
          </div>
        </div>
        <div className="p-6 space-y-4 text-sm text-zinc-300">{children}</div>
      </div>
    </div>
  );
}

function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="bg-rose-950/50 border border-rose-800 p-3 rounded-lg text-xs text-rose-200 flex items-start gap-2"
    >
      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
      <span>{message}</span>
    </div>
  );
}

/**
 * Nothing behind this gate is shown until the person has signed in (Supabase: email and password) AND
 * entered a code from an authenticator app, checked by OUR server (/api/v1/mfa), which limits wrong codes.
 * The server enforces the same rule on every request; this is only the way in.
 */
export function AuthGate({ children }: { children: (auth: AuthInfo) => React.ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [link, setLink] = useState<string | null>(initialLink);
  useEffect(() => {
    if (link !== 'checking') return;
    let active = true;
    void recoveryUser?.then((id) => {
      if (active) setLink(id ?? 'expired');
    });
    return () => {
      active = false;
    };
  }, [link]);
  const recheck = useRef<(manual?: boolean) => void>(() => {});
  const resolve = useCallback(() => recheck.current(true), []);
  const signOut = useCallback(async () => {
    await supabase?.auth.signOut();
  }, []);

  useEffect(() => {
    if (link) return;
    if (!supabase) return setPhase({ kind: 'not_configured' });
    const client = supabase;
    let timer: number | undefined;
    let disposed = false;
    let generation = 0;
    let busy = false;
    let queued = false;
    let manual = false;
    let userId: string | undefined;
    let enrolling = false;

    // Defer Supabase calls until the auth callback returns. Keep one pending
    // check so a change during an older request cannot be lost.
    function schedule(requested = false) {
      if (disposed) return;
      manual ||= requested;
      if (busy) {
        queued = true;
        return;
      }
      if (timer === undefined) timer = window.setTimeout(check, 0);
    }
    async function check() {
      timer = undefined;
      const ticket = generation;
      const current = () => !disposed && ticket === generation;
      const show = (next: Phase) => {
        if (!current()) return;
        enrolling = next.kind === 'enroll';
        setPhase(next);
      };
      const requested = manual;
      manual = false;
      busy = true;
      try {
        const { data, error } = await client.auth.getSession();
        if (!current()) return;
        if (error) throw error;
        const session = data.session;
        if (!session) {
          userId = undefined;
          return show({
            kind: 'signed_out',
            notice: requested
              ? 'This browser has no saved sign-in for this site. Use the browser profile where you signed in.'
              : undefined
          });
        }
        if (userId !== session.user.id) {
          userId = session.user.id;
          enrolling = false;
          show({ kind: 'loading' });
        }
        const statusRes = await authFetch('/api/v1/mfa/status', {
          cache: 'no-store',
          signal: AbortSignal.timeout(12000)
        });
        const status = await readJson(statusRes);
        if (!current()) return;
        if (statusRes.status === 401)
          return show({ kind: 'signed_out', notice: 'Your saved sign-in is no longer valid.' });
        if (!statusRes.ok && enrolling && statusRes.status >= 500) return;
        if (!statusRes.ok)
          return show({ kind: 'error', message: status.error ?? `The server answered ${statusRes.status}.` });
        if (status.verified === true) {
          return show({ kind: 'ready', email: session.user.email ?? '' });
        }
        if (status.enrolled === true) {
          return show({ kind: 'challenge', lockedUntil: status.locked_until ?? null });
        }
        if (status.needs_reset) {
          return show({
            kind: 'error',
            message:
              'This account has an authenticator from the previous sign-in system. For your safety it must be reset by the operator before you set up a new one.'
          });
        }
        if (status.verified !== false || status.enrolled !== false || status.needs_reset !== false) throw Error();
        // Returning from the authenticator app must not replace a displayed QR code.
        if (enrolling) return;
        const enrollRes = await authFetch('/api/v1/mfa/enroll', { method: 'POST', signal: AbortSignal.timeout(12000) });
        const enrolled = await readJson(enrollRes);
        if (!current()) return;
        if (enrollRes.status === 409 && enrolled.required === 'operator_reset')
          return show({ kind: 'error', message: enrolled.error });
        if (enrollRes.status === 409) return show({ kind: 'challenge', lockedUntil: null });
        if (!enrollRes.ok)
          return show({ kind: 'error', message: enrolled.error ?? `The server answered ${enrollRes.status}.` });
        show({ kind: 'enroll', otpauthUri: enrolled.otpauth_uri, secret: enrolled.secret });
      } catch {
        if (current() && !enrolling)
          show({ kind: 'error', message: 'Could not check your saved sign-in. Check your connection and try again.' });
      } finally {
        busy = false;
        if (queued) {
          queued = false;
          schedule();
        }
      }
    }
    recheck.current = schedule;
    const resume = () => {
      if (!document.hidden) schedule();
    };
    const { data } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        generation++;
        window.clearTimeout(timer);
        timer = undefined;
        userId = undefined;
        queued = manual = enrolling = false;
        setPhase({ kind: 'signed_out' });
        return;
      }
      if (session && userId && userId !== session.user.id) {
        generation++;
        enrolling = false;
        setPhase({ kind: 'loading' });
      }
      schedule();
    });
    schedule();
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      data.subscription.unsubscribe();
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [link]);

  const finishLink = () => {
    window.history.replaceState(null, '', window.location.pathname);
    setLink(null);
  };
  if (link === 'checking')
    return (
      <Shell title="Checking your link" subtitle="Please wait">
        <p>Verifying this request…</p>
      </Shell>
    );
  if (link === 'expired')
    return (
      <Shell title="Link unavailable" subtitle="This link expired or has already been used.">
        <button className={button} onClick={finishLink}>
          Return to sign in
        </button>
      </Shell>
    );
  if (link) return <ChangePassword userId={link} finish={finishLink} />;
  if (phase.kind === 'loading') {
    return (
      <div className="min-h-screen bg-zinc-950 flex items-center justify-center text-zinc-400 font-mono text-xs">
        Loading...
      </div>
    );
  }

  if (phase.kind === 'not_configured') {
    return (
      <Shell title="Login is not set up" subtitle="Not connected yet">
        <p>This app was built without a Supabase project, so nobody can sign in.</p>
        <p className="text-xs text-zinc-400">
          Set <code className="text-zinc-200">VITE_SUPABASE_URL</code> and{' '}
          <code className="text-zinc-200">VITE_SUPABASE_ANON_KEY</code> (the public key) and rebuild.
        </p>
      </Shell>
    );
  }

  if (phase.kind === 'error') {
    return (
      <Shell title="Something went wrong" subtitle="Sign-in could not continue">
        <ErrorLine message={phase.message} />
        <button className={button} onClick={() => void resolve()}>
          Try again
        </button>
      </Shell>
    );
  }

  if (phase.kind === 'signed_out') return <SignInForm notice={phase.notice} onDone={() => void resolve()} />;
  if (phase.kind === 'enroll') {
    return (
      <CodeForm
        mode="enroll"
        otpauthUri={phase.otpauthUri}
        secret={phase.secret}
        onVerified={() => void resolve()}
        onSignOut={signOut}
      />
    );
  }
  if (phase.kind === 'challenge') {
    return (
      <CodeForm
        mode="challenge"
        lockedUntil={phase.lockedUntil}
        onVerified={() => void resolve()}
        onSignOut={signOut}
      />
    );
  }
  return <>{children({ email: phase.email, signOut })}</>;
}

function ChangePassword({ userId, finish }: { userId: string; finish: () => void }) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [email, setEmail] = useState('');
  useEffect(() => {
    let cancelled = false;
    void supabase?.auth
      .getUser()
      .then(({ data }) => {
        if (cancelled) return;
        if (data.user?.id !== userId || !data.user.email_confirmed_at)
          setError('This link is no longer valid. Request a new reset.');
        else setEmail(data.user.email ?? '');
      })
      .catch(() => {
        if (!cancelled) setError('Unable to verify this link. Request a new reset.');
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (first !== second) return setError('The two passwords do not match.');
    if (!supabase || !email || busy) return;
    setBusy(true);
    setError('');
    try {
      const current = await supabase.auth.getUser();
      if (current.data.user?.id !== userId || current.data.user.email !== email)
        return setError('Your login changed. Request a new reset.');
      const result = await supabase.auth.updateUser({ password: first });
      if (result.error || result.data.user?.id !== userId) {
        setError(
          result.error?.code === 'same_password'
            ? 'Choose a different password.'
            : 'Could not save the password. Check the link or choose a stronger password.'
        );
        return;
      }
      setSaved(true);
      try {
        const audit = await authFetch('/api/v1/mfa/access/password-report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        if (!audit.ok) throw Error();
      } catch {
        setError('Your password was saved, but the history entry could not be confirmed.');
      }
    } catch {
      setError('Could not confirm the change. Check your connection before trying again.');
    } finally {
      setFirst('');
      setSecond('');
      setBusy(false);
    }
  }
  return (
    <Shell title={saved ? 'Password saved' : 'Choose a new password'} subtitle={email || 'Checking your reset link…'}>
      {saved ? (
        <>
          <p>Your authenticator is still active. Continue to verify your account.</p>
          <button className={button} disabled={busy} onClick={finish}>
            Continue to verification
          </button>
        </>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p>Use at least 12 characters. Save this password in your password manager.</p>
          <label className="block">
            New password
            <input
              type="password"
              required
              minLength={12}
              className={input}
              autoComplete="new-password"
              value={first}
              onChange={(e) => setFirst(e.target.value)}
            />
          </label>
          <label className="block">
            Confirm password
            <input
              type="password"
              required
              minLength={12}
              className={input}
              autoComplete="new-password"
              value={second}
              onChange={(e) => setSecond(e.target.value)}
            />
          </label>
          <button className={button} disabled={busy || !email}>
            Save new password
          </button>
        </form>
      )}
      <ErrorLine message={error || null} />
      {!saved && (
        <button disabled={busy} onClick={finish}>
          Cancel
        </button>
      )}
    </Shell>
  );
}

function SignInForm({ notice, onDone }: { notice?: string; onDone: () => void }) {
  const [emailAction, setEmailAction] = useState<'reset' | 'link' | null>(null);
  const [mode, setMode] = useState<'sign_in' | 'sign_up'>('sign_in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      if (emailAction) {
        const redirectTo = new URL('/app/', window.location.origin).href;
        const result =
          emailAction === 'reset'
            ? await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo })
            : await supabase.auth.signInWithOtp({
                email: email.trim(),
                options: { shouldCreateUser: false, emailRedirectTo: redirectTo }
              });
        if (result.error)
          return setError(
            result.error.status === 429
              ? 'Wait a minute before requesting another email.'
              : 'Could not send the email. Check the address or try later.'
          );
        return setInfo(
          'If this address has an account, open the newest email on this device. Check spam too. You still need to verify your identity.'
        );
      }
      if (mode === 'sign_up') {
        const { data, error: err } = await supabase.auth.signUp({ email, password });
        if (err) return setError(err.message);
        if (!data.session) return setInfo('Account created. Check your email to confirm it, then sign in.');
      } else {
        const { error: err } = await supabase.auth.signInWithPassword({ email, password });
        if (err)
          return setError(
            err.code === 'invalid_credentials'
              ? 'The email and password didn’t match. Check your email address or use an email link.'
              : err.message
          );
      }
      onDone();
    } catch {
      setError('Could not reach the sign-in service. Check your connection.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell
      title={
        emailAction === 'reset'
          ? 'Reset your password'
          : emailAction === 'link'
            ? 'Sign in by email'
            : mode === 'sign_in'
              ? 'Sign in'
              : 'Create your account'
      }
      subtitle={
        emailAction ? 'Enter the email for your existing account.' : 'You’ll verify your identity after signing in.'
      }
    >
      <form onSubmit={submit} className="space-y-4">
        <label className="block text-xs font-medium text-zinc-300">
          Email
          <input
            className={`${input} mt-1`}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        {!emailAction && (
          <label className="block text-xs font-medium text-zinc-300">
            Password
            <input
              className={`${input} mt-1`}
              type="password"
              autoComplete={mode === 'sign_in' ? 'current-password' : 'new-password'}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        )}
        <ErrorLine message={error} />
        {(info || notice) && (
          <div
            role="status"
            className="bg-indigo-950/40 border border-indigo-800 p-3 rounded-lg text-xs text-indigo-200"
          >
            {info || notice}
          </div>
        )}
        <button className={button} disabled={busy} type="submit">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />}
          {emailAction === 'reset'
            ? 'Send password reset'
            : emailAction === 'link'
              ? 'Send sign-in link'
              : mode === 'sign_in'
                ? 'Sign in'
                : 'Create account'}
        </button>
      </form>
      {emailAction ? (
        <button
          disabled={busy}
          onClick={() => {
            setEmailAction(null);
            setError(null);
            setInfo(null);
          }}
        >
          Back to sign in
        </button>
      ) : (
        <>
          {mode === 'sign_in' && (
            <div className="flex flex-wrap justify-between gap-2 text-sm text-indigo-300">
              <button
                disabled={busy}
                onClick={() => {
                  setEmailAction('reset');
                  setPassword('');
                  setError(null);
                  setInfo(null);
                }}
              >
                Forgot password?
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setEmailAction('link');
                  setPassword('');
                  setError(null);
                  setInfo(null);
                }}
              >
                Email me a sign-in link
              </button>
            </div>
          )}
          {mode === 'sign_in' && (
            <button
              type="button"
              className="block text-xs text-indigo-300 hover:text-indigo-200"
              disabled={busy}
              onClick={onDone}
            >
              Check for a saved sign-in
            </button>
          )}
          <button
            type="button"
            className="text-xs text-indigo-400 hover:text-indigo-300"
            onClick={() => {
              setMode(mode === 'sign_in' ? 'sign_up' : 'sign_in');
              setError(null);
            }}
          >
            {mode === 'sign_in' ? 'New here? Create an account' : 'Already have an account? Sign in'}
          </button>
        </>
      )}
    </Shell>
  );
}

function lockMessage(until: string): string {
  return `Too many wrong codes. For your safety, code entry is paused until ${new Date(until).toLocaleTimeString()}. Try again then.`;
}

function CodeForm(props: {
  mode: 'enroll' | 'challenge';
  otpauthUri?: string;
  secret?: string;
  lockedUntil?: string | null;
  onVerified: () => void;
  onSignOut: () => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(props.lockedUntil ? lockMessage(props.lockedUntil) : null);
  const [qr, setQr] = useState<string | null>(null);

  // The QR code is drawn here in the browser; the key is never sent to any other service.
  useEffect(() => {
    if (!props.otpauthUri) return;
    QRCode.toDataURL(props.otpauthUri, { margin: 1, width: 176 }).then(setQr, () => setQr(null));
  }, [props.otpauthUri]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch('/api/v1/mfa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.trim() })
      });
      const body = await readJson(res);
      if (res.ok) return props.onVerified();
      setCode('');
      if (res.status === 429 && body.locked_until) return setError(lockMessage(body.locked_until));
      if (res.status === 422 && typeof body.attempts_left === 'number') {
        return setError(
          `${body.error} ${body.attempts_left} ${body.attempts_left === 1 ? 'try' : 'tries'} left before code entry is paused.`
        );
      }
      setError(body.error ?? `The server answered ${res.status}.`);
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell
      title={props.mode === 'enroll' ? 'Set up your authenticator app' : 'Enter your authenticator code'}
      subtitle={
        props.mode === 'enroll'
          ? 'Required before you can see any project.'
          : 'Open your authenticator app and type the 6-digit code.'
      }
    >
      {props.mode === 'enroll' && (
        <div className="space-y-3">
          <p className="text-xs text-zinc-400">
            Scan this with an authenticator app (such as Google Authenticator, 1Password or Authy), then type the code
            it shows.
          </p>
          {qr && (
            <img src={qr} alt="Authenticator setup QR code" className="mx-auto w-44 h-44 bg-white rounded-lg p-2" />
          )}
          <div className="text-xs">
            <span className="text-zinc-400">Can't scan? Enter this key by hand:</span>
            <code
              data-testid="totp-secret"
              className="block mt-1 break-all bg-zinc-950 border border-zinc-800 rounded-lg p-2 text-zinc-200 select-all"
            >
              {props.secret}
            </code>
          </div>
        </div>
      )}
      <form onSubmit={submit} className="space-y-4">
        <label className="block text-xs font-medium text-zinc-300">
          6-digit code
          <input
            className={`${input} mt-1 tracking-widest text-center font-mono`}
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={6}
            required
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        <ErrorLine message={error} />
        <button className={button} disabled={busy || code.length !== 6} type="submit">
          {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
          {props.mode === 'enroll' ? 'Confirm and continue' : 'Verify'}
        </button>
      </form>
      {props.mode === 'challenge' && <OtherMethods done={props.onVerified} />}
      <button
        type="button"
        className="text-xs text-zinc-400 hover:text-zinc-200"
        onClick={() => void props.onSignOut()}
      >
        Sign out
      </button>
    </Shell>
  );
}
