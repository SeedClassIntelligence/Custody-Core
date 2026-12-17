import type { Response } from 'express';
import type pg from 'pg';

// A stream carries only the committed project revision. The browser still has to
// pass the normal access checks to read any record. Share one indexed query per
// watched project, even across tabs. No LISTEN connection or session affinity.
interface Watch {
  clients: Set<Response>;
  revision?: string;
  timer?: ReturnType<typeof setTimeout>;
}
const watches = new Map<string, Watch>();

export function streamProjectUpdates(pool: pg.Pool, projectId: string, res: Response) {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  const existing = watches.get(projectId);
  const watch: Watch = existing ?? { clients: new Set() };
  watches.set(projectId, watch);
  watch.clients.add(res);
  const send = (client: Response) => client.write('data: ' + watch.revision + '\n\n');
  // Re-authenticate regularly, including when there are no changes.
  const expiry = setTimeout(() => res.end(), 25_000);
  res.once('close', () => {
    clearTimeout(expiry);
    watch.clients.delete(res);
    if (!watch.clients.size) {
      clearTimeout(watch.timer);
      watches.delete(projectId);
    }
  });
  if (watch.revision !== undefined) send(res);
  if (existing) return;
  async function check() {
    try {
      const result = await pool.query('SELECT seq FROM event WHERE project_id = $1 ORDER BY seq DESC LIMIT 1', [projectId]);
      const next = String(result.rows[0]?.seq ?? 0);
      if (next !== watch.revision) {
        watch.revision = next;
        for (const client of watch.clients) send(client);
      }
      if (watch.clients.size) watch.timer = setTimeout(check, 1000);
    } catch {
      console.error('[project-updates] Could not read the project revision.');
      for (const client of watch.clients) client.end();
    }
  }
  void check();
}
