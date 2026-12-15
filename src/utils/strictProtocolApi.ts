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

/** Step 2: the owner's CI, which runs the gate and reports signed evidence. Nothing secret is ever returned here. */
export interface GateStatus {
  connected: boolean;
  ci: { principal_id: string; status: string; key_fingerprint: string | null } | null;
  provable: boolean;
  evidence_type: string;
  max_age_seconds: number;
  workflow: string;
}

export async function fetchGate(projectId: string): Promise<GateStatus> {
  return jsonOrThrow(await authFetch(`/api/v1/projects/${projectId}/gate`), 'Loading the check');
}

/** Only the PUBLIC half of the key is sent. */
export async function connectGate(projectId: string, publicKey: object): Promise<{ principal_id: string; key_id: string; algorithm: string; key_fingerprint: string }> {
  return jsonOrThrow(
    await authFetch(`/api/v1/projects/${projectId}/gate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ public_key: publicKey }) }),
    'Setting up the check'
  );
}

export async function disconnectGate(projectId: string): Promise<GateStatus> {
  return jsonOrThrow(await authFetch(`/api/v1/projects/${projectId}/gate/disconnect`, { method: 'POST' }), 'Disconnecting the check');
}
