# Sites: publish a project to the web from Custody Core

## What it is designed to do

A project's code is on GitHub. To put it on the web you would normally go to another website, create a hosting project, connect it to GitHub, set the build, copy the address, then go to a third place to attach your domain. **Sites does that from the project page**, with Cloudflare Pages (free to start).

The one rule that makes it Custody Core's and not just a deploy button: **what is live is always code you approved.** The site is set up to publish only the project's default branch. That branch only changes when you approve a promotion of an AI session's work (or when you push there yourself). AI session branches are never published: no preview links are created for them.

What Custody Core does, and what it does not:

| Custody Core | Cloudflare |
| --- | --- |
| Creates the Cloudflare Pages project, linked to your GitHub repository, set to publish only the default branch | Builds the code (Custody Core runs no builds) |
| Keeps your Cloudflare token sealed, and uses it only for this | Publishes it at a free `*.pages.dev` address and rebuilds whenever the default branch changes |
| Starts a build on request; shows the live address and the latest build | Serves your own domain, once you attach it (the domain has to use Cloudflare's DNS) |
| Records every step in the project's tamper-evident record | |

Because Cloudflare rebuilds on every change to the default branch, **an approved promotion publishes itself**: there is no separate "deploy" step to forget.

## What you do (once)

1. On Cloudflare (free account): **Workers & Pages**, copy your **Account ID** (right side).
2. **Profile, API Tokens, Create Token**, with the permission **Account, Cloudflare Pages, Edit** for your account. Copy the token.
3. In Custody Core, on a project page, **Publishing**: paste both under *Connect Cloudflare*. The token is sent once and stored sealed; only its last four characters are ever shown again. (One connection serves every project in the workspace.)
4. Pick the repository and the kind of site, then **Set up the site**.
5. The first time, Cloudflare may refuse because it has not been allowed to read the repository. The page then tells you the one thing to do: on Cloudflare, *Workers & Pages, Create, Pages, Connect to Git*, and allow its GitHub app on that repository. Then press **Set up the site** again.
6. Optional: type your own address under *Your own address*. Cloudflare shows what it still needs (usually a DNS record) next to it.

Only the owner or an admin of the workspace can connect Cloudflare, set up a site, start a build or change addresses. Everyone else on the project sees the state.

## Kinds of site

A plain website with no build step; Vite or React; Create React App; Astro; Next.js static export; or *something else* where you give the build command and the folder it makes. Anything that needs a server (not a static site) is not covered.

## The record

`site.created`, `site.deploy_requested`, `site.deploy_status` (when Cloudflare's latest build changes, written when someone presses *Check again* or *Build and publish now*), `site.domain_added`, `site.domain_removed` in the project's record; `account.cloudflare_connected` / `account.cloudflare_disconnected` (with the account id and the token's last four characters, never the token) in the workspace owner's account record.

## API

`GET/POST /api/v1/cloudflare`, `POST /api/v1/cloudflare/disconnect`; `GET/POST /api/v1/projects/:id/site`, `POST .../site/deploy`, `.../site/check`, `.../site/domains`, `.../site/domains/remove`. Owner routes (full login); not part of `docs/openapi.json`, which describes the machine API.

## What is verified, and what is not

- **Verified:** everything on Custody Core's side, with tests against a stand-in for the Cloudflare API: the token stored sealed and never returned or recorded; who may do what; exactly what is sent to Cloudflare (a GitHub-linked project, only the default branch, `preview_deployment_setting: none`, previews of pull requests off); builds and their progress; addresses; the screens (`tests/sites.test.ts`, `tests/site_card.test.tsx`).
- **Not verified:** the real Cloudflare API. I could not reach it from where this was built, so the exact request and response shapes are written from Cloudflare's documentation, not observed. Expect the first real use to need a small correction (a field name, or a message). The page shows Cloudflare's own error text, so a mismatch will say what it is.
- **Not covered:** Cloudflare's GitHub app is authorized by you on Cloudflare (step 5); Custody Core cannot do that for you. If you push to the default branch yourself, that is published too (it is your own approved code). Deleting a Cloudflare project is not offered here.
- A site is one repository per project. Rebuilds run on Cloudflare's side and can fail there; the page shows the latest stage and status.
