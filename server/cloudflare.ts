/**
 * A small client for the parts of the Cloudflare API that publishing a site needs (Pages projects, deployments, custom domains).
 * docs/SITES.md. Nothing here is a general Cloudflare client: only these calls, only against the account and token it is given.
 *
 * The token is only ever put in the Authorization header. Errors say what Cloudflare said, never the token. The API address can be changed
 * only by the server's environment (CLOUDFLARE_API_BASE, for tests), never by a request.
 */

export class CloudflareError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: 'unauthorized' | 'not_found' | 'rejected' | 'unreachable' | 'bad_response'
  ) {
    super(message);
  }
}

export interface Creds {
  accountId: string;
  token: string;
}

export interface PagesSpec {
  name: string;
  owner: string;
  repo: string;
  productionBranch: string;
  buildCommand: string;
  outputDir: string;
  rootDir: string;
}

export interface Deployment {
  id: string;
  url: string | null;
  environment: string | null;
  stage: string | null;
  status: string | null;
  createdOn: string | null;
}
export interface PagesProject {
  name: string;
  subdomain: string | null;
  productionBranch: string | null;
  latest: Deployment | null;
}
export interface DomainState {
  name: string;
  status: string;
  validation: string | null;
}

const base = () => (process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');

async function call(c: Creds, method: string, path: string, body?: unknown): Promise<any> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`${base()}/accounts/${c.accountId}${path}`, {
      method,
      headers: { Authorization: `Bearer ${c.token}`, ...(body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      signal: AbortSignal.timeout(25_000)
    });
  } catch {
    throw new CloudflareError('Cloudflare could not be reached. Try again in a moment.', 502, 'unreachable');
  }
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (!res.ok || json?.success === false) {
    const msg = String(json?.errors?.[0]?.message ?? `Cloudflare answered ${res.status}.`).slice(0, 300);
    const code = res.status === 401 || res.status === 403 ? 'unauthorized' : res.status === 404 ? 'not_found' : 'rejected';
    throw new CloudflareError(code === 'unauthorized' ? `Cloudflare did not accept the token for this account (${msg}). It needs the "Cloudflare Pages: Edit" permission for this account.` : msg, res.status === 404 ? 404 : res.status >= 500 ? 502 : 422, code);
  }
  if (!json || typeof json !== 'object') throw new CloudflareError('Cloudflare sent an answer that could not be understood.', 502, 'bad_response');
  return json.result;
}

const deployment = (d: any): Deployment | null =>
  d && typeof d === 'object'
    ? { id: String(d.id), url: typeof d.url === 'string' ? d.url : null, environment: d.environment ?? null, stage: d.latest_stage?.name ?? null, status: d.latest_stage?.status ?? null, createdOn: d.created_on ?? null }
    : null;

const project = (p: any): PagesProject => ({
  name: String(p?.name ?? ''),
  subdomain: typeof p?.subdomain === 'string' ? p.subdomain : null,
  productionBranch: p?.production_branch ?? null,
  latest: deployment(p?.latest_deployment)
});

export const cloudflare = {
  /** Proves the token works for this account and can read Pages. */
  async verify(c: Creds): Promise<void> {
    await call(c, 'GET', '/pages/projects?per_page=1');
  },

  /** A Pages project that builds from the GitHub repository and publishes only its production branch (no previews of other branches). */
  async createProject(c: Creds, s: PagesSpec): Promise<PagesProject> {
    return project(
      await call(c, 'POST', '/pages/projects', {
        name: s.name,
        production_branch: s.productionBranch,
        build_config: { build_command: s.buildCommand, destination_dir: s.outputDir, root_dir: s.rootDir },
        source: {
          type: 'github',
          config: {
            owner: s.owner,
            repo_name: s.repo,
            production_branch: s.productionBranch,
            pr_comments_enabled: false,
            deployments_enabled: true,
            production_deployments_enabled: true,
            preview_deployment_setting: 'none'
          }
        }
      })
    );
  },

  async getProject(c: Creds, name: string): Promise<PagesProject> {
    return project(await call(c, 'GET', `/pages/projects/${encodeURIComponent(name)}`));
  },

  /** Starts a build of the branch now (Cloudflare also builds by itself whenever the production branch changes). */
  async deploy(c: Creds, name: string, branch: string): Promise<Deployment> {
    const form = new FormData();
    form.set('branch', branch);
    const d = deployment(await call(c, 'POST', `/pages/projects/${encodeURIComponent(name)}/deployments`, form));
    if (!d) throw new CloudflareError('Cloudflare sent an answer that could not be understood.', 502, 'bad_response');
    return d;
  },

  async addDomain(c: Creds, name: string, hostname: string): Promise<DomainState> {
    const d = await call(c, 'POST', `/pages/projects/${encodeURIComponent(name)}/domains`, { name: hostname });
    return { name: String(d?.name ?? hostname), status: String(d?.status ?? 'pending'), validation: d?.validation_data?.error_message ?? d?.verification_data?.error_message ?? null };
  },

  async domains(c: Creds, name: string): Promise<DomainState[]> {
    const list = await call(c, 'GET', `/pages/projects/${encodeURIComponent(name)}/domains`);
    return (Array.isArray(list) ? list : []).map((d: any) => ({ name: String(d.name), status: String(d.status ?? 'pending'), validation: d?.validation_data?.error_message ?? d?.verification_data?.error_message ?? null }));
  },

  async removeDomain(c: Creds, name: string, hostname: string): Promise<void> {
    await call(c, 'DELETE', `/pages/projects/${encodeURIComponent(name)}/domains/${encodeURIComponent(hostname)}`);
  }
};
