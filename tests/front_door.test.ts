import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { frontDoor, llmsTxt, robotsTxt, siteBase, sitemapXml } from '../server/frontDoor';

/** The public front door (docs/LANDING.md): the page, what search engines and AI assistants read, and the old links that still have to work. */
describe('Front door', () => {
  let server: http.Server;
  let base = '';
  const saved = { ...process.env };
  const get = (p: string, init: RequestInit = {}) => fetch(`${base}${p}`, { redirect: 'manual', ...init });

  beforeAll(async () => {
    delete process.env.PUBLIC_URL;
    delete process.env.APP_URL;
    delete process.env.RENDER_EXTERNAL_URL;
    const app = express();
    app.use(frontDoor());
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    Object.assign(process.env, saved);
    for (const k of ['PUBLIC_URL', 'APP_URL', 'RENDER_EXTERNAL_URL']) if (!(k in saved)) delete process.env[k];
  });

  describe('the page', () => {
    let html = '';
    beforeAll(async () => {
      html = await (await get('/')).text();
    });
    const one = (re: RegExp) => {
      const m = re.exec(html);
      expect(m, String(re)).toBeTruthy();
      return m![1];
    };

    it('is served at the main address, as HTML, cacheable, with no placeholder left', async () => {
      const r = await get('/');
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/text\/html/);
      expect(r.headers.get('cache-control')).toMatch(/max-age/);
      expect(html).not.toContain('{{');
      expect((await get('/', { method: 'HEAD' })).status).toBe(200);
    });

    it('has what search needs: one h1, a title and description of sensible length, a canonical link on its own address, sharing tags', () => {
      expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
      expect(html).toMatch(/<html lang="en">/);
      const title = one(/<title>([^<]+)<\/title>/);
      expect(title.length).toBeGreaterThan(20);
      expect(title.length).toBeLessThanOrEqual(65);
      const desc = one(/<meta name="description" content="([^"]+)"/);
      expect(desc.length).toBeGreaterThan(80);
      expect(desc.length).toBeLessThanOrEqual(160);
      expect(one(/<link rel="canonical" href="([^"]+)"/)).toBe(`${base}/`);
      expect(one(/<meta property="og:url" content="([^"]+)"/)).toBe(`${base}/`);
      expect(one(/<meta property="og:image" content="([^"]+)"/)).toBe(`${base}/og.png`);
      expect(html).toContain('name="twitter:card" content="summary_large_image"');
      expect(html).toContain('name="viewport"');
      expect(html).toMatch(/name="robots" content="index, follow/);
    });

    it('has structured data that parses, names the product, and whose FAQ matches the questions shown on the page', () => {
      const json = JSON.parse(one(/<script type="application\/ld\+json">\s*([\s\S]*?)\s*<\/script>/));
      const types = json['@graph'].map((n: any) => n['@type']);
      expect(types).toEqual(['Organization', 'WebSite', 'SoftwareApplication', 'FAQPage']);
      expect(JSON.stringify(json)).not.toMatch(/aggregateRating|review|offers|price/i); // nothing we cannot back up
      const faq = json['@graph'][3].mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>;
      expect(faq.length).toBeGreaterThanOrEqual(6);
      const text = html.replace(/<script[\s\S]*?<\/script>/g, '');
      for (const q of faq) {
        expect(text, q.name).toContain(`<dt>${q.name}</dt>`);
        expect(text, q.name).toContain(`<dd>${q.acceptedAnswer.text}</dd>`); // what the page says and what the markup says are the same words
      }
    });

    it('links only to places that exist: in-page anchors have targets, and the app and summary are where the server puts them', () => {
      const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
      for (const h of hrefs.filter((x) => x.startsWith('#'))) expect(html, h).toContain(`id="${h.slice(1)}"`);
      const internal = [...new Set(hrefs.filter((x) => x.startsWith('/') || x.startsWith(base)).map((x) => x.replace(base, '')))];
      expect(internal.sort()).toEqual(['/', '/app/', '/favicon.svg', '/llms.txt']);
      expect(hrefs.filter((x) => /^https?:\/\//.test(x) && !x.startsWith(base))).toEqual([]); // no third-party links or trackers
    });

    it('is fast and self-contained: no scripts but the data, no external requests, and nothing made up', () => {
      const scripts = [...html.matchAll(/<script[^>]*>/g)].map((m) => m[0]);
      expect(scripts).toEqual(['<script type="application/ld+json">']);
      expect(html).not.toMatch(/<link[^>]+rel="stylesheet"|<img |@import|url\(http/);
      expect(html).not.toMatch(/lorem|testimonial|trusted by|\d+\+? (customers|users|teams)|%\s*(faster|uptime)|★/i);
      expect(html.length).toBeLessThan(60_000);
    });

    it('does not promise what the product does not do', () => {
      const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
      expect(text).toMatch(/does not make an AI assistant obey/i);
      expect(text).toMatch(/cannot control what an assistant does with files it is allowed to read/i);
      expect(text).not.toMatch(/unhackable|100%|guarantee|impossible to|fully secure/i);
    });
  });

  describe('for search engines and AI assistants', () => {
    it('robots.txt welcomes the page and its summary, keeps the app, API and git addresses out, and points to the sitemap', async () => {
      const t = await (await get('/robots.txt')).text();
      expect(t).toBe(robotsTxt(base));
      expect(t).toContain('User-agent: *');
      for (const bot of ['GPTBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']) expect(t).toContain(`User-agent: ${bot}`);
      expect(t).toContain('Disallow: /app/');
      expect(t).toContain('Disallow: /api/');
      expect(t).toContain('Disallow: /git/');
      expect(t).not.toMatch(/^Disallow: \/$/m);
      expect(t).toContain(`Sitemap: ${base}/sitemap.xml`);
    });

    it('sitemap.xml is valid and lists the page on its own address', async () => {
      const r = await get('/sitemap.xml');
      expect(r.headers.get('content-type')).toMatch(/xml/);
      const t = await r.text();
      expect(t).toBe(sitemapXml(base, /<lastmod>([^<]+)</.exec(t)![1]));
      expect(t).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
      expect(t).toContain(`<loc>${base}/</loc>`);
      expect(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/.test(t)).toBe(true);
    });

    it('llms.txt is a plain, honest summary with the limits stated, and links that exist', async () => {
      const r = await get('/llms.txt');
      expect(r.headers.get('content-type')).toMatch(/text\/plain/);
      const t = await r.text();
      expect(t).toBe(llmsTxt(base));
      expect(t.startsWith('# Custody Core\n')).toBe(true);
      expect(t).toMatch(/^> /m);
      expect(t).toContain('## What it does not do');
      expect(t).toMatch(/cannot control what an assistant does with files it is allowed to read/);
      expect(t).toContain(`${base}/app/`);
    });

    it('serves the sharing image as a real PNG of the size the tags promise', async () => {
      const r = await get('/og.png');
      expect(r.headers.get('content-type')).toBe('image/png');
      const b = Buffer.from(await r.arrayBuffer());
      expect(b.subarray(1, 4).toString()).toBe('PNG');
      expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([1200, 630]);
    });
  });

  describe('the tab icon', () => {
    it('is served, linked from the page, and /favicon.ico points to it instead of a 404', async () => {
      const r = await get('/favicon.svg');
      expect([r.status, r.headers.get('content-type')]).toEqual([200, 'image/svg+xml']);
      expect(await r.text()).toMatch(/^<svg /);
      const ico = await get('/favicon.ico');
      expect([ico.status, ico.headers.get('location')]).toEqual([301, '/favicon.svg']);
      expect(await (await get('/')).text()).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
      expect(fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')).toContain('href="/favicon.svg"'); // the app uses the same one
    });
  });

  describe('the address the page uses', () => {
    const req = (host: string) => ({ protocol: 'https', get: () => host }) as any;
    it('never writes a hostile Host header into the page', () => {
      for (const host of ['x"><script>alert(1)</script>', 'a b', 'h.test/<', '']) expect(siteBase({ protocol: 'https', get: () => host } as any, {}), host).toBe('https://localhost');
      expect(siteBase({ protocol: 'javascript', get: () => 'h.test:8080' } as any, {})).toBe('http://h.test:8080');
    });
    it('comes from PUBLIC_URL, then APP_URL, then Render, then the request, and ignores anything that is not an address', () => {
      expect(siteBase(req('h.test'), {})).toBe('https://h.test');
      expect(siteBase(req('h.test'), { RENDER_EXTERNAL_URL: 'https://r.onrender.com/' })).toBe('https://r.onrender.com');
      expect(siteBase(req('h.test'), { RENDER_EXTERNAL_URL: 'https://r.onrender.com', APP_URL: 'https://app.example.com' })).toBe('https://app.example.com');
      expect(siteBase(req('h.test'), { APP_URL: 'https://app.example.com', PUBLIC_URL: 'https://www.example.com' })).toBe('https://www.example.com');
      for (const bad of ['javascript:alert(1)', 'example.com', 'https://a b.com', 'https://x.com"><script>', 'https://x.com/a"b', '']) expect(siteBase(req('h.test'), { PUBLIC_URL: bad }), bad).toBe('https://h.test');
    });
  });

  describe('links made before the app moved to /app/', () => {
    it('an invitation or a return from GitHub that arrives at "/" with its query is sent on to the app, unchanged', async () => {
      const a = await get('/?invite=abc_DEF-123');
      expect([a.status, a.headers.get('location')]).toEqual([302, '/app/?invite=abc_DEF-123']);
      const b = await get('/?github=connected&x=1');
      expect(b.headers.get('location')).toBe('/app/?github=connected&x=1');
      expect((await get('/')).status).toBe(200);
    });
  });

  it('the page text is not changed by anyone who tampers with the address: the host header is not trusted over PUBLIC_URL', async () => {
    process.env.PUBLIC_URL = 'https://www.example.com';
    const html = await (await get('/', { headers: { 'x-forwarded-host': 'evil.test' } })).text();
    delete process.env.PUBLIC_URL;
    expect(html).toContain('<link rel="canonical" href="https://www.example.com/">');
    expect(html).not.toContain('evil.test');
  });

  it('ships with the server image: the files live under server/', () => {
    for (const f of ['index.html', 'og.png', 'favicon.svg']) expect(fs.existsSync(path.join(__dirname, '..', 'server', 'landing', f)), f).toBe(true);
  });
});
