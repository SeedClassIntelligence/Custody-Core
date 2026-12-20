// Standalone local exercise. No hosted server, device scanner or provider login.
import { createServer } from 'node:http';
import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { demoAction } from './routes.ts';

const host = '127.0.0.1:3096';
const origin = 'http://' + host;
const bundle = await build({
  configFile: false, envDir: false, publicDir: false, plugins: [react()],
  build: { write: false, rolldownOptions: { input: 'phantom.html' } }
});
if (!('output' in bundle)) throw Error('Expected one demo bundle');
const files = new Map<string, string | Uint8Array>();
for (const file of bundle.output) {
  if (file.fileName === 'phantom.html' || /^assets\/[\w-]+\.(css|js)$/.test(file.fileName))
    files.set('/' + file.fileName, file.type === 'chunk' ? file.code : file.source);
}

createServer(async (req, res) => {
  const end = (status: number) => { res.writeHead(status); res.end(); };
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) return end(403);
  const url = req.url ?? '';
  if (url.startsWith('/phantom/')) return demoAction(req, res, origin);
  if (req.method !== 'GET') return end(405);
  const path = url === '/' || url === '/phantom' ? '/phantom.html' : url;
  const data = files.get(path);
  if (!data) return end(404);
  res.setHeader('Content-Type', path.endsWith('.html') ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css');
  res.end(data);
}).listen(3096, '127.0.0.1', () => console.log('Phantom Key demo at ' + origin + '/phantom'));
