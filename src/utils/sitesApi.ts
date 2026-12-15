import { authFetch } from '../auth/supabase';

/** Publishing a project to Cloudflare Pages (server/sites.ts, docs/SITES.md). The Cloudflare token is sent once and never comes back. */

async function jsonOrThrow(res: Response, what: string): Promise<any> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${what} failed (server returned ${res.status}).`);
  return body;
}
const post = (url: string, what: string, body?: unknown) =>
  authFetch(url, { method: 'POST', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }).then((r) => jsonOrThrow(r, what));

export interface Preset {
  id: string;
  label: string;
  build_command: string;
  output_dir: string;
}
export interface LiveBuild {
  id: string;
  url: string | null;
  environment: string | null;
  stage: string | null;
  status: string | null;
  createdOn: string | null;
}
export interface SiteInfo {
  repository: string;
  pages_project: string;
  production_branch: string;
  preset: string;
  build_command: string;
  output_dir: string;
  root_dir: string;
  live: { address: string | null; latest: LiveBuild | null } | null;
  live_error: string | null;
  domains: Array<{ name: string; status: string; validation: string | null }>;
}
export interface SiteState {
  connected: boolean;
  connection: { account_id: string; token_hint: string } | null;
  presets: Preset[];
  site: SiteInfo | null;
}

const base = (id: string) => `/api/v1/projects/${id}/site`;
export const fetchSite = async (projectId: string): Promise<SiteState> => jsonOrThrow(await authFetch(base(projectId)), 'Loading the site');
export const connectCloudflare = (accountId: string, apiToken: string) => post('/api/v1/cloudflare', 'Connecting Cloudflare', { account_id: accountId, api_token: apiToken });
export const disconnectCloudflare = () => post('/api/v1/cloudflare/disconnect', 'Disconnecting Cloudflare');
export const createSite = (projectId: string, body: { repository_id: string; preset: string; build_command?: string; output_dir?: string; root_dir?: string }): Promise<SiteState> => post(base(projectId), 'Setting up the site', body);
export const deploySite = (projectId: string): Promise<SiteState> => post(`${base(projectId)}/deploy`, 'Starting the build');
export const checkSite = (projectId: string): Promise<SiteState> => post(`${base(projectId)}/check`, 'Checking the site');
export const addDomain = (projectId: string, hostname: string): Promise<SiteState> => post(`${base(projectId)}/domains`, 'Adding the address', { hostname });
export const removeDomain = (projectId: string, hostname: string): Promise<SiteState> => post(`${base(projectId)}/domains/remove`, 'Removing the address', { hostname });
