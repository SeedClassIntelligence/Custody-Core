import type {IncomingMessage, ServerResponse} from 'node:http';
import {startRun} from './run.mjs';

type Run = Awaited<ReturnType<typeof startRun>>;
const waiting = new Map<string, {run:Run, timer:NodeJS.Timeout}>();
let starting = 0;
export async function demoAction(req:IncomingMessage, res:ServerResponse, origin:string) {
  function send(status:number, data:unknown) {
    res.writeHead(status, {'Content-Type':'application/json'});
    res.end(JSON.stringify(data));
  }
  if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-phantom-demo'] !== 'local')
    return send(403, {});
  const route = req.url;
  const id = req.headers['x-demo-id'];
  try {
    if (route === '/phantom/start') {
      if (waiting.size + starting >= 5) return send(429, {});
      starting++;
      try {
        const run = await startRun();
        const timer = setTimeout(() => {
          run.close();
          waiting.delete(run.initial.id);
        }, 5 * 60_000);
        timer.unref();
        waiting.set(run.initial.id,{run,timer});
        return send(200, run.initial);
      } finally { starting--; }
    }
    if (typeof id !== 'string' || !['/phantom/kill','/phantom/keep','/phantom/close'].includes(route ?? ''))
      return send(400, {});
    const entry = waiting.get(id);
    if (!entry) return send(410, {});
    waiting.delete(id);
    clearTimeout(entry.timer);
    if (route === '/phantom/close') { entry.run.close(); return send(200, {}); }
    const report = await entry.run.finish(route === '/phantom/kill');
    return send(200, report);
  } catch { return send(503, {}); }
}
