# The front door: landing page, search and AI visibility

The main address of a Custody Core server is now a public landing page. The signed-in app lives at **`/app/`**.

## What is served

| Address | What | Notes |
| --- | --- | --- |
| `/` | The landing page | Plain HTML with inline styles and no scripts (the only script tag is structured data). Light and dark. Works on a phone. |
| `/app/` | The app (sign in, projects, everything else) | Marked `noindex`: it is behind a login. |
| `/robots.txt` | Search and AI crawler rules | Welcomes the page and its summary (including GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Google-Extended and others); keeps `/app/`, `/api/` and `/git/` out. |
| `/sitemap.xml` | The page's address | Valid sitemap with the page's own address. |
| `/llms.txt` | A plain-language summary for AI assistants | What it does, what it does not do, who it is for, links. |
| `/og.png` | The image shown when the link is shared | 1200 by 630. |
| `/?invite=...`, `/?github=...` | Links made before the app moved | Sent on to `/app/` with the same query, so earlier invitations and GitHub returns keep working. |
| anything else | A small "not found" page | Previously every unknown address returned the app. |

## Search (SEO)

One `h1`, a title and description of the right length, a canonical link, Open Graph and Twitter tags, `lang`, a skip link, a mobile viewport, semantic sections, and structured data (`Organization`, `WebSite`, `SoftwareApplication`, `FAQPage`). The FAQ in the structured data is word for word the FAQ on the page (a test checks this: search engines ignore markup that does not match the page). No third-party scripts, fonts or images, so it loads fast.

## AI answer engines (AIO)

Answer engines quote pages that say plainly what something is and is not. The page opens with what it is, answers the questions people ask as full sentences, says what it does not do (it does not make an AI assistant obey; it cannot follow data an assistant is allowed to read), and `llms.txt` repeats the same facts in a form meant for assistants. Crawlers are allowed in `robots.txt`; if you would rather keep some out, remove their block.

There are **no** invented numbers, customer names, logos, testimonials or ratings, and the structured data carries no price or rating. A test fails if the page gains any of the usual placeholders.

## You must set one thing: the address

The address is **`https://custodycore.site`**: `render.yaml` sets `PUBLIC_URL` to it. The domain itself still has to point at the server (in Render: Settings, Custom Domains; then the DNS record Render shows you at your domain registrar). I cannot do either from here. Also set `APP_URL` to the same address once it works, so invitation and git addresses use it too.

The page writes its own address into the canonical link, the sharing tags and the sitemap. **Set `PUBLIC_URL`** (for example `https://www.yourdomain.com`) in the server's environment. Without it the server uses `APP_URL`, then the address Render gives the service, then the address of the request. Only plain addresses are accepted: a hostile `Host` header cannot be written into the page. Do the same on every deployment, and search engines will then see one consistent address.

After setting it: submit `https://your-address/sitemap.xml` in Google Search Console and Bing Webmaster Tools (that needs your accounts; I cannot do it), and check the sharing image with a link preview.

## Changing the page

`server/landing/index.html` (placeholder `{{SITE_URL}}` for the address) and `server/landing/og.png`. If you change a question in the structured data, change the same one in the visible FAQ (the test says which differs). The page is read when the server starts.

## Limits

- The text is mine, written from what the product does today. Read it as your own words before you point traffic at it, especially the headline and the "what it does not do" section.
- The sharing image uses the server's default fonts, so it may look plainer than the page.
- One page only. Pricing, privacy and terms pages do not exist yet and are not linked.
- Nothing here measures rankings or whether any answer engine quotes it; that takes weeks of real traffic.

Tests: `tests/front_door.test.ts`.
