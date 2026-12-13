import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { freePort } from '../tests/support/dbProcess';

/**
 * Looks at the real screens in a real browser at phone, tablet and desktop widths, in Simple view and in All tools, and fails if
 *   - the page scrolls sideways,
 *   - something sticks out past the right edge (outside a deliberately scrollable strip),
 *   - the tab bar is missing, or
 *   - the page throws.
 * It mounts the screens from scripts/layout-harness with canned data (no login, no database). Screenshots go to layout-check-output/.
 * Needs a browser (Chromium); CI has none, so this is run by hand: npm run layout:check (CHROMIUM_PATH=/path/to/chromium if Playwright's own download is not installed).
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'layout-check-output');
const VIEWS: Array<[string, string]> = [['dashboard', ''], ['library', ''], ['team', ''], ['history', ''], ['agents', ''], ['sessions', ''], ['integrations', ''], ['share', '&share=1']];
const SIZES: Array<[number, number]> = [[375, 667], [768, 1024], [1280, 800]];

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const port = await freePort();
  const vite = spawn('npx', ['vite', '--config', 'scripts/layout-harness/vite.config.ts'], { cwd: root, env: { ...process.env, LAYOUT_PORT: String(port) }, stdio: 'ignore' });
  const stop = () => vite.kill('SIGTERM');
  process.on('exit', stop);
  try {
    for (let i = 0; i < 60; i++) {
      if (await fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 500));
      if (i === 59) throw new Error('The layout harness did not start.');
    }
    const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
    let problems = 0;
    for (const mode of ['simple', 'all']) {
      for (const [w, h] of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h } });
        await ctx.addInitScript((m) => localStorage.setItem('custody-core.view', m), mode);
        for (const [view, extra] of VIEWS) {
          const page = await ctx.newPage();
          const errors: string[] = [];
          page.on('pageerror', (e) => errors.push(String(e)));
          await page.goto(`http://localhost:${port}/?view=${view === 'share' ? 'dashboard' : view}${extra}`);
          await page.waitForTimeout(600);
          const r = await page.evaluate(() => {
            const vw = document.documentElement.clientWidth;
            const nav = document.querySelector('nav[aria-label="Main"]');
            const navVisible = !!nav && getComputedStyle(nav).display !== 'none' && nav.getBoundingClientRect().width > 0;
            const wide: string[] = [];
            for (const el of Array.from(document.querySelectorAll('body *'))) {
              const b = el.getBoundingClientRect();
              if (b.width === 0 || b.height === 0) continue;
              let p = el.parentElement;
              let scroller = false;
              while (p && p !== document.body) {
                const o = getComputedStyle(p).overflowX;
                if (o === 'auto' || o === 'scroll') { scroller = true; break; }
                p = p.parentElement;
              }
              if (!scroller && b.right > vw + 1) wide.push(`${el.tagName.toLowerCase()} "${(el.textContent || '').trim().slice(0, 30)}" reaches ${Math.round(b.right)}px`);
            }
            return { vw, sw: document.documentElement.scrollWidth, navVisible, wide: wide.slice(0, 5) };
          });
          const bad = r.sw > r.vw + 1 || r.wide.length > 0 || !r.navVisible || errors.length > 0;
          if (bad) {
            problems++;
            console.log(`PROBLEM ${mode} ${w}x${h} ${view}: scrollWidth ${r.sw} of ${r.vw}${r.navVisible ? '' : ', tab bar missing'}${errors.length ? `, errors: ${errors.join(' | ')}` : ''}`);
            for (const x of r.wide) console.log(`   ${x}`);
          }
          await page.screenshot({ path: path.join(out, `${mode}-${w}-${view}.png`) });
          await page.close();
        }
        await ctx.close();
      }
    }
    await browser.close();
    console.log(problems ? `${problems} layout problem(s). Screenshots: layout-check-output/` : `Layout is fine at ${SIZES.map((s) => s[0]).join(', ')}px wide, in Simple view and All tools. Screenshots: layout-check-output/`);
    process.exitCode = problems ? 1 : 0;
  } finally {
    stop();
  }
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
