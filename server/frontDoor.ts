import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

/**
 * The public front door (docs/LANDING.md): the landing page at "/", and what search engines and AI assistants look for: robots.txt, sitemap.xml, llms.txt.
 * The signed-in app lives under /app/. Nothing here needs the database or a login.
 *
 * The page's own address (canonical link, sharing cards, sitemap) comes from PUBLIC_URL, else APP_URL, else the address Render gives the service,
 * else the address of the request. Set PUBLIC_URL (or APP_URL) in production so search engines see the real one.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, 'landing');

const CONFIGURED = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/;
const HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;

/** Only ever a plain address: the result is written into the page, so nothing else (quotes, angle brackets, spaces) can get through, whoever supplied it. */
export function siteBase(req: express.Request, env: NodeJS.ProcessEnv = process.env): string {
  for (const v of [env.PUBLIC_URL, env.APP_URL, env.RENDER_EXTERNAL_URL]) {
    if (v && CONFIGURED.test(v.trim())) return v.trim().replace(/\/+$/, '');
  }
  const host = String(req.get('host') ?? '');
  return `${req.protocol === 'https' ? 'https' : 'http'}://${HOST.test(host) ? host : 'localhost'}`;
}

/** Everything a signed-in visit or a returning link needs stays in the query: old invitation and GitHub-return links used "/?...". */
const APP_QUERY = /^\?.+/;

export function robotsTxt(base: string): string {
  // The page and its summary are meant to be found and quoted, by search engines and by AI assistants alike. The app, the API and the git addresses are not pages.
  const agents = ['*', 'GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-User', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot'];
  return (
    agents.map((a) => `User-agent: ${a}\nAllow: /\nDisallow: /app/\nDisallow: /api/\nDisallow: /git/\n`).join('\n') + `\nSitemap: ${base}/sitemap.xml\n`
  );
}

export function sitemapXml(base: string, lastmod: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>${base}/</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>1.0</priority>\n  </url>\n</urlset>\n`;
}

export function llmsTxt(base: string): string {
  return `# Custody Core

> Custody Core is a web app that sits on top of GitHub. It lets people who own code share it safely with other people and with AI assistants, keep a version history they can roll back, keep a tamper-evident record of every action, and publish approved code to the web. The code itself stays in GitHub.

## What it does
- Share: give a person limited, time-boxed access by email address; close it and access ends at once.
- Versions: see a project's versions in plain language and restore an earlier one (a restore is a new version; nothing is lost).
- AI assistants: an assistant works in a limited copy containing only the files the owner allowed, pushes to its own branch, and cannot change the main version. The owner approves what is promoted.
- Record: every action is written to a chained, tamper-evident record, so later alteration is detectable.
- Strict protocol (optional, per project): the files that carry the project's rules are off limits to assistants and outside developers, and the owner's own CI must report a signed, passing check before work can be promoted.
- Publishing: connect Cloudflare once; a site publishes only the owner's approved main version, with the owner's own domain.
- Team: owner, admin and viewer roles, or access limited to particular projects; actions are recorded under the person who did them.

## What it does not do
- It does not replace GitHub; GitHub remains the store of the code.
- It does not make an AI assistant obey instructions. It moves the decisions that matter (what an assistant can see, what it can push, what must be checked, who can promote) to the server.
- It cannot control what an assistant does with files it is allowed to read, such as sending them to its model provider.

## Who it is for
People who own code but are not full-time developers: founders, small teams and creators who work with contractors and AI assistants and want to stay in control.

## Links
- Home page: ${base}/
- Sign in and get started: ${base}/app/
`;
}

function read(file: string): string {
  return fs.readFileSync(path.join(DIR, file), 'utf8');
}

export function frontDoor(): express.Router {
  const router = express.Router();
  const template = read('index.html');
  const og = fs.existsSync(path.join(DIR, 'og.png')) ? fs.readFileSync(path.join(DIR, 'og.png')) : null;
  const favicon = fs.readFileSync(path.join(DIR, 'favicon.svg'));
  const lastmod = fs.statSync(path.join(DIR, 'index.html')).mtime.toISOString().slice(0, 10);

  router.get('/', (req, res, next) => {
    // A link made before the app moved to /app/ (an invitation, a return from GitHub) carries its query: send it on, unchanged.
    const q = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    if (APP_QUERY.test(q)) return res.redirect(302, `/app/${q}`);
    const base = siteBase(req);
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' });
    res.send(template.replaceAll('{{SITE_URL}}', base));
    void next;
  });
  router.get('/robots.txt', (req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt(siteBase(req))));
  router.get('/sitemap.xml', (req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml(siteBase(req), lastmod)));
  router.get('/llms.txt', (req, res) => res.type('text/plain; charset=utf-8').set('Cache-Control', 'public, max-age=3600').send(llmsTxt(siteBase(req))));
  router.get('/favicon.svg', (_req, res) => res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(favicon));
  // Browsers ask for /favicon.ico on their own; point them at the real one instead of answering 404.
  router.get('/favicon.ico', (_req, res) => res.redirect(301, '/favicon.svg'));
  router.get('/og.png', (_req, res) => (og ? res.type('image/png').set('Cache-Control', 'public, max-age=86400').send(og) : res.status(404).end()));
  return router;
}
