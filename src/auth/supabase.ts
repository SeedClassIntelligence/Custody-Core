import { createClient } from '@supabase/supabase-js';

/**
 * Browser login client. It uses only the project URL and the PUBLIC (anon) key. The service-role key is
 * a server secret and must never be given to the browser; this app does not use it anywhere.
 */
// Supabase clears the fragment during initialization. Never store the link or its tokens.
const recoveryLink =
  typeof window !== 'undefined' && new URLSearchParams(window.location.hash.slice(1)).get('type') === 'recovery';
const badLink =
  typeof window !== 'undefined' &&
  (new URLSearchParams(window.location.hash.slice(1)).has('error') ||
    new URLSearchParams(window.location.search).has('error'));
const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabase =
  url && anonKey ? createClient(url, anonKey, { auth: { persistSession: true, autoRefreshToken: true } }) : null;

/** fetch() that sends the signed-in user's session token. Identity is never sent any other way. */
export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (session?.access_token) headers.set('Authorization', `Bearer ${session.access_token}`);
  return fetch(input, { ...init, headers });
}

// Subscribe before React mounts so a fast link exchange cannot be missed.
export function initialLink() {
  return badLink ? 'expired' : recoveryLink ? 'checking' : null;
}
export const recoveryUser =
  recoveryLink && supabase
    ? new Promise<string | null>((resolve) => {
        const timer = window.setTimeout(() => {
          listener.unsubscribe();
          resolve(null);
        }, 15000);
        const listener = supabase!.auth.onAuthStateChange((event, session) => {
          if (event !== 'PASSWORD_RECOVERY') return;
          clearTimeout(timer);
          resolve(session?.user.id ?? null);
          queueMicrotask(() => listener.unsubscribe());
        }).data.subscription;
      })
    : null;
