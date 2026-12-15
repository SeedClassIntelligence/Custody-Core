import { authFetch } from '../auth/supabase';

/** The people of the workspace (server/workspace.ts). Owner and admins manage them; everyone in the workspace can see them. */

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${what} failed (server returned ${res.status}).`);
  return body;
}

export type TeamRole = 'owner' | 'admin' | 'viewer' | 'projects' | 'guest';
export interface ProjectEntry {
  project_id: string;
  role: 'admin' | 'viewer';
}
export interface Member {
  id: string;
  email: string;
  display_name: string | null;
  role: 'owner' | 'admin' | 'viewer' | 'projects';
  /** A viewer: the projects they are admin of. "projects": every project they can reach, with their role. */
  projects: ProjectEntry[];
  status: 'owner' | 'invited' | 'active';
  joined_at: string | null;
}
export interface Team {
  me: { role: TeamRole; email: string; display_name: string | null; projects?: ProjectEntry[] };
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
export type InviteRole = 'admin' | 'viewer' | 'projects';
export const inviteMember = (email: string, role: InviteRole, projects?: ProjectEntry[]): Promise<{ member: Member }> => post('/api/v1/team/invitations', 'Inviting', { email, role, ...(projects ? { projects } : {}) });
export const setMemberRole = (id: string, role: InviteRole): Promise<{ member: Member }> => post(`/api/v1/team/members/${id}/role`, 'Changing the role', { role });
export const setMemberProjects = (id: string, projects: ProjectEntry[]): Promise<{ member: Member }> => post(`/api/v1/team/members/${id}/projects`, 'Saving project access', { projects });
export const removeMember = (id: string): Promise<{ member: Member }> => post(`/api/v1/team/members/${id}/remove`, 'Removing');

export interface Usage {
  projects: { used: number; limit: number };
  repositories: { used: number; limit: number };
  doors: { used: number; limit: number };
}
export async function fetchUsage(): Promise<Usage> {
  return (await jsonOrThrow(await authFetch('/api/v1/usage'), 'Loading what is in use')).usage;
}
