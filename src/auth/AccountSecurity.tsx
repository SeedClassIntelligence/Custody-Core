import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { authFetch } from './supabase';

type Method = { id: string; kind: string; label: string; expires_at?: string; used_at?: string };
type Entry = { id: string; action: string; created_at: string; payload: { label?: string } };
const secondary = 'text-sm text-indigo-200 hover:text-white underline underline-offset-4 disabled:opacity-50';
const action = 'rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50';
const field = 'w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-zinc-100';

async function access(name: string, data: object = {}) {
  const result = await authFetch('/api/v1/mfa/access/' + name, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  });
  const body = await result.json();
  if (!result.ok) throw Error(body.error || 'Could not complete the request.');
  return body;
}
function message(e: unknown) {
  if (e instanceof DOMException) return 'The device could not finish. You can still use another method.';
  return e instanceof Error ? e.message : 'The request did not finish. Check your connection.';
}

export function OtherMethods({ done }: { done: () => void }) {
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function check(method: 'verify' | 'device' | 'backup') {
    setBusy(true);
    setError('');
    try {
      const data =
        method === 'verify'
          ? { response: await startAuthentication({ optionsJSON: (await access('verify-options')).options }) }
          : method === 'backup'
            ? { code }
            : {};
      const result = await access(method, data);
      if (result.verified !== true) throw Error('Verification incomplete.');
      done();
    } catch (e) {
      setError(message(e));
    } finally {
      setCode('');
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 border-t border-zinc-800 pt-4">
      <p className="text-xs text-zinc-400">Other ways to verify</p>
      <div className="flex flex-wrap gap-3">
        <button className={secondary} disabled={busy} onClick={() => check('verify')}>
          Use a passkey
        </button>
        <button className={secondary} disabled={busy} onClick={() => check('device')}>
          Use my trusted browser
        </button>
        <button
          className={secondary}
          disabled={busy}
          onClick={() => {
            setBackup(!backup);
            setCode('');
            setError('');
          }}
        >
          Use a recovery code
        </button>
      </div>
      {backup && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void check('backup');
          }}
        >
          <label>
            One-time recovery code
            <input
              type="password"
              autoComplete="off"
              className={field}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <p className="text-xs text-zinc-400">
            You’ll have 30 minutes of access. Add a passkey in Account security within 10 minutes if you lost your
            phone.
          </p>
          <button disabled={busy} className={action}>
            Redeem code
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

const names: Record<string, string> = {
  codes_generated: 'New recovery codes created',
  backup_used: 'Recovery code used',
  backup_rejected: 'Recovery code rejected',
  passkey_added: 'Passkey added',
  passkey_used: 'Passkey used',
  passkey_rejected: 'Passkey rejected',
  passkey_revoked: 'Passkey removed',
  device_trusted: 'Browser trusted',
  device_used: 'Trusted browser used',
  device_revoked: 'Browser trust removed',
  second_factor_enrolled: 'Authenticator set up',
  second_factor_locked: 'Verification temporarily locked',
  password_recovery_reported: 'Password reset reported by the browser'
};

export function AccountSecurity() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [methods, setMethods] = useState<Method[]>([]);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [events, setEvents] = useState<Entry[]>([]);
  const [integrity, setIntegrity] = useState<boolean | null>(null);
  const [confirm, setConfirm] = useState('');
  async function load() {
    const details = await access('list');
    setMethods(details.methods);
    setRemaining(details.remaining);
    const resp = await authFetch('/api/v1/account/events', { cache: 'no-store' });
    if (!resp.ok) throw Error('Could not load your security history.');
    const body = await resp.json();
    setEvents(body.events.slice(-30).reverse());
    setIntegrity(body.valid === true);
  }
  async function run(job: () => Promise<void>) {
    setBusy(true);
    setError('');
    setNotice('');
    setConfirm('');
    try {
      await job();
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!opened) return;
    dialog.current?.showModal();
    void run(async () => {});
  }, [opened]);
  async function addPasskey() {
    const response = await startRegistration({ optionsJSON: (await access('register-options')).options });
    await access('register', { response, label: name.trim() || 'My passkey' });
    setNotice('Passkey ready. Choose Use a passkey at the verification step.');
  }
  return (
    <>
      <button onClick={() => setOpened(true)} className="text-xs font-medium text-indigo-200 hover:text-white">
        Account security
      </button>
      {opened &&
        createPortal(
          <dialog
            aria-labelledby="account-title"
            ref={dialog}
            onClose={() => {
              setCodes([]);
              setOpened(false);
              setName('');
              setConfirm('');
              setMethods([]);
              setEvents([]);
              setRemaining(null);
              setIntegrity(null);
            }}
            onCancel={(e) => {
              if (busy) e.preventDefault();
            }}
            className="fixed m-auto w-[94vw] max-w-xl max-h-[88vh] overflow-y-auto rounded-2xl border border-zinc-700 bg-zinc-900 text-sm text-zinc-200 shadow-2xl backdrop:bg-black/70"
          >
            <div className="sticky top-0 flex items-center justify-between border-b border-zinc-700 bg-zinc-900 p-5">
              <h2 id="account-title" className="text-lg font-semibold text-white">
                Account security
              </h2>
              <button disabled={busy} className={secondary} onClick={() => dialog.current?.close()}>
                Close
              </button>
            </div>
            <div className="space-y-5 p-5">
              <p>
                Sign in with a password or an email link. Then verify with your authenticator or a method you set up
                here.
              </p>
              {notice && (
                <p role="status" className="text-emerald-300">
                  {notice}
                </p>
              )}
              {error && (
                <p role="alert" className="text-red-300">
                  {error}
                </p>
              )}
              <fieldset disabled={busy} className="space-y-3">
                <label>
                  Name this device or passkey
                  <input
                    maxLength={64}
                    className={field}
                    placeholder="My home laptop"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <p className="text-zinc-400">Use Windows Hello, your phone or a security key.</p>
                <button className={action} onClick={() => run(addPasskey)}>
                  Add a passkey
                </button>
                <p className="text-zinc-400">
                  Only trust a private browser. Anyone with this browser and your first sign-in step can skip the code
                  for 30 days, even after sign-out.
                </p>
                <button
                  className={secondary}
                  disabled={!name.trim()}
                  onClick={() =>
                    run(async () => {
                      await access('trust', { label: name });
                      setNotice('This browser is trusted for 30 days.');
                    })
                  }
                >
                  Trust this browser for 30 days
                </button>
                {methods.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-3 rounded-lg bg-zinc-950 p-3">
                    <div className="break-all">
                      {m.label}
                      <div className="text-xs text-zinc-400">
                        {m.expires_at ? 'Browser until ' + new Date(m.expires_at).toLocaleDateString() : 'Passkey'}
                      </div>
                    </div>
                    <button
                      className={secondary}
                      onClick={() =>
                        confirm !== m.id
                          ? setConfirm(m.id)
                          : run(async () => {
                              await access('revoke', { id: m.id });
                              setNotice('Removed. Sessions relying on this method must verify again.');
                            })
                      }
                    >
                      {confirm === m.id ? 'Confirm removal' : 'Remove'}
                    </button>
                  </div>
                ))}
              </fieldset>
              <section className="space-y-3 border-t border-zinc-700 pt-4">
                <h3 className="font-semibold text-white">
                  Recovery codes {remaining !== null && '· ' + remaining + ' left'}
                </h3>
                {codes.length ? (
                  <>
                    <p>
                      Save these in a password manager or on paper away from this device. You can see them only once.
                      Each works once after the first sign-in step.
                    </p>
                    <div className="select-all overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-xs">
                      {codes.map((c) => (
                        <div key={c}>{c}</div>
                      ))}
                    </div>
                    <button className={action} onClick={() => setCodes([])}>
                      I saved my codes
                    </button>
                  </>
                ) : (
                  <>
                    <p className="text-zinc-400">New codes replace all unused codes. Keep them private.</p>
                    <button
                      className={secondary}
                      disabled={busy || remaining === null}
                      onClick={() =>
                        remaining && confirm !== 'codes'
                          ? setConfirm('codes')
                          : run(async () => {
                              setCodes((await access('codes')).codes);
                            })
                      }
                    >
                      {confirm === 'codes' ? 'Confirm replacement' : 'Create 8 recovery codes'}
                    </button>
                  </>
                )}
              </section>
              <section className="space-y-2 border-t border-zinc-700 pt-4">
                <h3 className="font-semibold text-white">Recovery history</h3>
                {integrity === false && (
                  <p role="alert" className="text-red-300">
                    The security record failed verification.
                  </p>
                )}
                {integrity && <p className="text-xs text-emerald-300">Record verified · latest 30 events</p>}
                {events.map((e) => (
                  <div key={e.id} className="flex justify-between gap-3 border-b border-zinc-800 py-2 text-xs">
                    <span className="break-words">
                      {names[e.action.replace(/^account\./, '')] ?? e.action}
                      {e.payload.label ? ' · ' + e.payload.label : ''}
                    </span>
                    <time className="text-zinc-400">{new Date(e.created_at).toLocaleString()}</time>
                  </div>
                ))}
              </section>
            </div>
          </dialog>,
          document.body
        )}
    </>
  );
}
