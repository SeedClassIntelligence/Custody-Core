import { authFetch } from '../auth/supabase';

/** The people of the workspace (server/workspace.ts). Owner and admins manage them; everyone in the workspace can see them. */

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${what} failed (server returned ${res.status}).`);
  return body;
}

export type TeamRole = 'owner' | 'admin' | 'viewer' | 'guest';
export interface Member {
  id: string;
  email: string;
  display_name: string | null;
  role: 'owner' | 'admin' | 'viewer';
  status: 'owner' | 'invited' | 'active';
  joined_at: string | null;
}
export interface Team {
  me: { role: TeamRole; email: string; display_name: string | null };
  mode: 'single' | 'open';
  members: Member[];
}

export async function fetchTeam(): Promise<Team> {
  return jsonOrThrow(await authFetch('/api/v1/team'), 'Loading the team');
}
export async function fetchMyRole(): Promise<{ me: Team['me']; mode: Team['mode'] }> {
  return jsonOrThrow(await authFetch('/api/v1/team/me'), 'Checking your role');
}
const post = (url: string, what: string, body?: unknown) =>
  authFetch(url, { method: 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }).then((r) => jsonOrThrow(r, what));
export const inviteMember = (email: string, role: 'admin' | 'viewer'): Promise<{ member: Member }> => post('/api/v1/team/invitations', 'Inviting', { email, role });
export const setMemberRole = (id: string, role: 'admin' | 'viewer'): Promise<{ member: Member }> => post(`/api/v1/team/members/${id}/role`, 'Changing the role', { role });
export const removeMember = (id: string): Promise<{ member: Member }> => post(`/api/v1/team/members/${id}/remove`, 'Removing');
