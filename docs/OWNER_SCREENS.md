# Owner screens

Everything an owner decides is in the web app. Nothing here needs `curl`.

| Where | What you can do |
| --- | --- |
| **Share** (button, top right) and **History** | Share a project with one person in three choices, and bring back an earlier version of a project without losing anything. See `docs/OWNER_HISTORY.md`. |
| **Library** and the project picker | Everything you have in one place: each project with its repositories and whether each is protected, with a search box once there are many. *Open* switches to that project. With more than one project, a picker next to Share switches the project at any time (doors, approvals and history all follow it). *Add a project* starts the claim flow. |
| **Team** | The people in the workspace: invite by email as *Admin* or *Can view*, change a role, remove someone. See `docs/WORKSPACE.md`. |
| **Agents** | Connect an AI assistant in three steps, then pause, resume or disconnect it. See `docs/OWNER_AGENTS.md`. |
| **Work Sessions** (navigation bar; a number shows how many wait for you) | See every automated session of the active project. Approve or reject one waiting for you (a rejection can carry a reason). Open a session to see what it may touch, the context it arrived with (shown as plain text, never as markup: it is the requester's claim), each evidence requirement and whether it is met, who wrote each commit (decided by the gateway, not by the commit), the attestations delivered, and the promotions. |
| Evidence warning | If the system that requested a session is also the issuer of a piece of its required evidence, the screen says so: the same system is checking its own work. |
| Deliver an attestation | Pick a signing authority, a claim and a commit. The screen shows the exact text to sign (the same canonical text the server verifies). Sign it with the authority's key outside the browser, paste the signature, and record it. The browser never holds a private key. |
| Promotion | Request one for the newest or a named commit; approve or reject a pending one. Approving states plainly that it moves the repository's default branch on GitHub straight away, and asks for a second click. A failed promotion says why in words. |
| **Integrations** | Webhook endpoints: create (the signing secret is shown once, with a copy button, until you confirm you stored it), rotate the secret, disable or enable, and see the deliveries and their outcomes. Signing authorities: register a public key (JSON Web Key), revoke one. |
| **Door → Backup snapshot** | *Check this backup* opens the stored copy completely on the server and compares it with its record: intact, or damaged with the reason. *Download locked file* gives the file as it is stored (encrypted with the server's vault key); the plain download decrypts it for you. |

## Simple view and All tools

The bar starts in **Simple view**: *Project*, *Library*, *Shared with me*, *Agents*, *Team*, *History* and *Approvals* (the work assistants ask permission for, with a number when something is waiting), plus the **Share** button. The technical banner (database, backup storage, phase) is hidden too; the GitHub connection stays.

**All tools** (button at the right of the bar) adds *Integrations*, the *Event Chain & Verification* record, *Mirror & Export* and the demo scenarios, with their full names. Nothing is removed in Simple view: every tab still works, links that lead to one still open it, and the tab you are on always stays visible in the bar. The choice is remembered in that browser only.

### Phones and tablets

The tab bar is its own row under the logo and the buttons, on every screen size. On a phone it scrolls sideways when the tabs do not fit (the page itself never does), the header is not pinned to the top (three rows would take a fifth of the screen), and the less important buttons (Setup Guide, your email) appear only when there is room.

`npm run layout:check` looks at the real screens in a real browser at 375, 768 and 1280 px wide, in Simple view and All tools, and fails if the page scrolls sideways, something sticks out past the right edge, the tab bar is missing, or the page throws. It uses canned data (`scripts/layout-harness`), so it needs no login or database, but it does need Chromium (CI has none, so it is run by hand; set `CHROMIUM_PATH` if Playwright's own download is not installed). Screenshots go to `layout-check-output/`.

## Not on the screens

- A named signing service (for example Seed Signature): it needs its owner's protocol. Authorities are generic: any holder of a key.
- Your own storage (bucket or drive) for backups.

## Tests

`tests/web_screens.test.tsx` drives these screens with a simulated person (jsdom, no browser needed, so it runs in CI). The network is a small in-memory server; every request a screen makes and every answer the stand-in gives is checked against `docs/openapi.json`. The backup routes are the one exception, because the description does not cover them yet.
