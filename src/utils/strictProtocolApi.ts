import { authFetch } from '../auth/supabase';

/** The strict-protocol switch of a project (server/strictProtocol.ts, docs/STRICT_PROTOCOL.md). Owner and workspace admins may change it. */

export interface StrictProtocol {
  enabled: boolean;
  protocol_paths: string[];
  effects: string[];
}

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${what} failed (server returned ${res.status}).`);
  return body;
}

const url = (projectId: string) => `/api/v1/projects/${projectId}/strict-protocol`;

export async function fetchStrictProtocol(projectId: string): Promise<StrictProtocol> {
  return jsonOrThrow(await authFetch(url(projectId)), 'Loading the strict protocol');
}

export async function setStrictProtocol(projectId: string, enabled: boolean): Promise<StrictProtocol> {
  return jsonOrThrow(
    await authFetch(url(projectId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) }),
    'Changing the strict protocol'
  );
}
