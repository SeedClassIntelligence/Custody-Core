import http from 'node:http';

/**
 * A stand-in for the part of the Cloudflare API that sites use (server/cloudflare.ts). It checks the token the way Cloudflare does, keeps Pages projects, deployments
 * and domains in memory, and records what it was sent, so a test can look at exactly what Custody Core asked for. It is NOT Cloudflare: what it accepts is what
 * we believe Cloudflare accepts, which is the thing a first real use will confirm.
 */
export interface CloudflareStandIn {
  base: string;
  token: string;
  accountId: string;
  projects: Map<string, any>;
  requests: Array<{ method: string; path: string; body: any; auth: string | undefined }>;
  /** Next project creation fails with this message (for example: the GitHub app is not authorized). */
  failCreateWith: string | null;
  /** How far builds have got: each read of a project moves its latest build one step. */
  stop(): Promise<void>;
}

const STAGES = [
  ['queued', 'active'],
  ['build', 'active'],
  ['deploy', 'success']
];

export async function startCloudflareStandIn(accountId = 'a'.repeat(32), token = 'cf-test-token-0123456789abcdef'): Promise<CloudflareStandIn> {
  const state: CloudflareStandIn = { base: '', token, accountId, projects: new Map(), requests: [], failCreateWith: null, stop: async () => undefined };
  const reply = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const ok = (res: http.ServerResponse, result: unknown, status = 200) => reply(res, status, { success: true, errors: [], result });
  const err = (res: http.ServerResponse, status: number, message: string) => reply(res, status, { success: false, errors: [{ code: status, message }], result: null });

  const present = (p: any) => {
    const d = p.deployments.at(-1);
    if (d && d.step < STAGES.length - 1) d.step += 1;
    return {
      name: p.name,
      subdomain: `${p.name}.pages.dev`,
      production_branch: p.production_branch,
      latest_deployment: d ? { id: d.id, url: `https://${d.id.slice(0, 8)}.${p.name}.pages.dev`, environment: 'production', created_on: d.created, latest_stage: { name: STAGES[d.step][0], status: STAGES[d.step][1] } } : null
    };
  };

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const type = String(req.headers['content-type'] ?? '');
    let body: any = undefined;
    if (raw) {
      if (type.includes('application/json')) body = JSON.parse(raw);
      else if (type.includes('multipart/form-data')) body = Object.fromEntries([...raw.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)].map((m) => [m[1], m[2]]));
    }
    const url = new URL(req.url ?? '/', 'http://x');
    state.requests.push({ method: req.method ?? 'GET', path: url.pathname, body, auth: req.headers.authorization });
    const m = /^\/client\/v4\/accounts\/([0-9a-f]{32})\/pages\/projects(?:\/([^/]+))?(?:\/(deployments|domains)(?:\/([^/]+))?)?$/.exec(url.pathname);
    if (!m) return err(res, 404, 'No route for the requested URL');
    if (req.headers.authorization !== `Bearer ${state.token}` || m[1] !== state.accountId) return err(res, 403, 'Authentication error');
    const [, , name, sub, host] = m;
    if (!name) {
      if (req.method === 'GET') return ok(res, [...state.projects.values()].map((p) => ({ name: p.name })));
      if (req.method === 'POST') {
        if (state.failCreateWith) return err(res, 400, state.failCreateWith);
        const b = body ?? {};
        if (!b.name || !b.source || b.source.type !== 'github' || !b.source.config?.owner || !b.source.config?.repo_name) return err(res, 400, 'Invalid project source');
        if (state.projects.has(b.name)) return err(res, 409, 'A project with this name already exists');
        const p = { ...b, deployments: [], domains: [] as any[] };
        state.projects.set(b.name, p);
        return ok(res, present(p));
      }
    }
    const p = state.projects.get(String(name));
    if (!p) return err(res, 404, 'Project not found');
    if (!sub && req.method === 'GET') return ok(res, present(p));
    if (sub === 'deployments' && req.method === 'POST') {
      if (!body?.branch) return err(res, 400, 'branch is required');
      const d = { id: `${(p.deployments.length + 1).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`, step: 0, created: new Date().toISOString(), branch: body.branch };
      p.deployments.push(d);
      return ok(res, { id: d.id, url: `https://${d.id.slice(0, 8)}.${p.name}.pages.dev`, environment: 'production', created_on: d.created, latest_stage: { name: 'queued', status: 'active' } });
    }
    if (sub === 'domains') {
      if (req.method === 'GET') return ok(res, p.domains);
      if (req.method === 'POST') {
        if (!body?.name) return err(res, 400, 'name is required');
        const d = { name: body.name, status: 'pending', validation_data: { error_message: 'CNAME record not set' } };
        p.domains.push(d);
        return ok(res, d);
      }
      if (req.method === 'DELETE' && host) {
        const before = p.domains.length;
        p.domains = p.domains.filter((d: any) => d.name !== decodeURIComponent(host));
        return before === p.domains.length ? err(res, 404, 'Domain not found') : ok(res, null);
      }
    }
    return err(res, 404, 'No route for the requested URL');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  state.base = `http://127.0.0.1:${(server.address() as any).port}/client/v4`;
  state.stop = () => new Promise((r) => server.close(() => r()));
  return state;
}
