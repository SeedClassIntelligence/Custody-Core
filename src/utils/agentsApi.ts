import { authFetch } from '../auth/supabase';

/** "Connect my agent" (server/agents.ts). Owner only, on /api/v1. The private key is made in the browser and never sent. */

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${what} failed (server returned ${res.status}).`);
  return body;
}

export type AgentAccess = 'propose' | 'look_only' | 'custom';
export interface Agent {
  id: string;
  name: string;
  kind: string;
  status: 'active' | 'suspended' | 'revoked';
  access: AgentAccess;
  project_ids: string[] | null;
  created_at: string;
  last_seen_at: string | null;
  key_fingerprint: string | null;
}

export async function fetchAgents(projectId: string): Promise<Agent[]> {
  return (await jsonOrThrow(await authFetch(`/api/v1/agents?project_id=${projectId}`), 'Loading agents')).agents;
}
export async function fetchAgent(id: string): Promise<Agent> {
  return (await jsonOrThrow(await authFetch(`/api/v1/agents/${id}`), 'Checking the agent')).agent;
}
export async function connectAgent(input: { name: string; kind: string; project_id: string; access: 'propose' | 'look_only'; public_key: Record<string, string> }): Promise<{ agent: Agent; key_id: string; algorithm: string }> {
  return jsonOrThrow(await authFetch('/api/v1/agents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }), 'Connecting the agent');
}
export async function changeAgent(id: string, action: 'pause' | 'resume' | 'disconnect'): Promise<Agent> {
  return (await jsonOrThrow(await authFetch(`/api/v1/agents/${id}/${action}`, { method: 'POST' }), 'Changing the agent')).agent;
}
