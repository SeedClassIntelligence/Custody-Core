import { authFetch } from '../auth/supabase';

/** Versions of a repository and restoring one (server/history.ts). Owner only, on /api/v1. */

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err: Error & { code?: string; head?: string } = new Error(body.error || `${what} failed (server returned ${res.status}).`);
    err.code = body.code;
    err.head = body.head;
    throw err;
  }
  return body;
}

export interface Version {
  commit: string;
  short: string;
  summary: string;
  author: string;
  at: string;
  is_current: boolean;
  restored_from: string | null;
  session_id: string | null;
}
export interface History {
  repository: { id: string; full_name: string };
  branch: string;
  head: string;
  versions: Version[];
  has_more: boolean;
  in_flight: { sessions: number; doors: number };
}
export interface VersionDetail {
  commit: string;
  message: string;
  files: Array<{ change: 'added' | 'changed' | 'removed' | 'renamed' | 'copied'; path: string; from?: string }>;
  total_files: number;
}

const base = (projectId: string, repositoryId: string) => `/api/v1/projects/${projectId}/repositories/${repositoryId}`;

export async function fetchHistory(projectId: string, repositoryId: string, opts: { limit?: number; skip?: number } = {}): Promise<History> {
  const q = new URLSearchParams();
  if (opts.limit) q.set('limit', String(opts.limit));
  if (opts.skip) q.set('skip', String(opts.skip));
  return jsonOrThrow(await authFetch(`${base(projectId, repositoryId)}/history${q.size ? `?${q}` : ''}`), 'Loading the history');
}

export async function fetchVersion(projectId: string, repositoryId: string, commit: string): Promise<VersionDetail> {
  return jsonOrThrow(await authFetch(`${base(projectId, repositoryId)}/history/${commit}`), 'Loading what changed');
}

/** `expectedHead` is the current version the page was showing: if the project has moved on since, the server refuses and nothing changes. */
export async function restoreVersion(projectId: string, repositoryId: string, commit: string, expectedHead: string, path?: string): Promise<{ review?: {number:number}; restored: { commit: string; summary: string } | null; previous_head: string; head: string }> {
  return jsonOrThrow(
    await authFetch(`${base(projectId, repositoryId)}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commit, expected_head: expectedHead, path }) }),
    'Restoring the version'
  );
}
