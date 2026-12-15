# Rate limits

What one address, one signed-in person or one machine credential may ask of the server. They exist so that one misbehaving client (a guessing script, a runaway agent, a stuck loop) cannot use up the server or probe it for credentials, and so that opening sign-up to more people is safe.

A refused request gets **429** with a `Retry-After` header (seconds) and, for the API, `{ "error": "Too many requests. Try again in N seconds.", "code": "rate_limited", "retry_after_seconds": N }`. The git gateway answers in plain text, which `git` shows to the person running it. Waiting and trying again is always the right response.

## What is limited (defaults per minute unless stated)

| Limit | Counted per | Default | What it protects |
| --- | --- | --- | --- |
| Any request | address | 600 | A flood guard in front of everything. |
| Authenticator-code endpoints | address | 30 | Guessing codes (the code check also locks an account after 5 wrong codes, in the database). |
| Failed sign-ins on the web API | address | 20 | Guessing or replaying session tokens. Only a 401 counts, not "code step still needed" (403). |
| Web app requests | signed-in person | 300 | A runaway screen or script. |
| Costly operations (history from GitHub, restore, backups, verifying the record) | signed-in person | 20 | They do real work on the server and on GitHub each time. |
| Machine API requests (`/api/v2`) | credential | 600 | A runaway agent. |
| Failed machine sign-ins | address | 20 | Guessing keys or tokens. |
| New work sessions | credential | 60 **per hour** | An agent that asks for sessions in a loop. |
| Git gateway requests | address | 300 | Door and session credentials. |
| Git pushes | address | 30 | A push replays commits and scans them; the costliest git call. |
| Failed gateway sign-ins | address | 20 | Guessing door or session credentials. |

**Failed sign-ins** are counted only when the answer is a failure. When an address has used up its failures, *everything* from that address is refused for a short while, a correct credential included: someone guessing cannot be told apart from the owner until it calms down. Successful requests never count against it.

## Changing them

Each number has an environment variable (`RATE_LIMIT_IP_PER_MIN`, `RATE_LIMIT_MFA_PER_MIN`, `RATE_LIMIT_AUTH_FAIL_PER_MIN`, `RATE_LIMIT_API_PER_MIN`, `RATE_LIMIT_HEAVY_PER_MIN`, `RATE_LIMIT_MACHINE_PER_MIN`, `RATE_LIMIT_SESSIONS_PER_HOUR`, `RATE_LIMIT_GIT_PER_MIN`, `RATE_LIMIT_GIT_PUSH_PER_MIN`, `RATE_LIMIT_GIT_FAIL_PER_MIN`, `RATE_LIMIT_MAX_KEYS`). A value must be a positive whole number: **the server refuses to start** with one that is not, rather than quietly running without the limit. `RATE_LIMIT_DISABLED=1` turns everything off (the tests do, apart from `tests/rate_limit.test.ts`).

## Behind a proxy (Render)

Behind a proxy every visitor reaches the server from the proxy's address unless the server reads the forwarded one, and then everyone would share a single allowance. `TRUST_PROXY` is the number of proxies in front of the server (the Render blueprint sets it to 1; on Render it is also assumed when `RENDER` is set). Anywhere else it is 0, so a client **cannot** choose its own address with an `X-Forwarded-For` header. If you put another proxy or CDN in front, raise it to match; a wrong number either shares one allowance among everybody or lets a client pick its own.

## Limits of this

- The counts are **in memory** and **per server instance**. A restart forgets them (that only ever lets people in), and several instances each count their own. For one instance (a single-organization deployment) that is exact; for several, the limit is per instance. A database-backed version is possible if it is ever needed.
- Addresses are not identities: people behind one office address share an address allowance (the defaults are generous for that), and an attacker with many addresses is not slowed by per-address limits. The per-person and per-credential limits are the ones that follow an identity.
- Supabase's own sign-in (password) is not limited here: the browser talks to Supabase directly for that. Use Supabase's own rate-limit settings for it.
- Quotas (how many projects, repositories or doors one workspace may have) are separate: `docs/QUOTAS.md`. Storage is not limited.

Tests: `tests/rate_limit.test.ts` (the counting, the settings, the limiters on a small app, and the real server: guessed credentials, a valid credential, new sessions, the gateway for doors and sessions, the authenticator endpoints).
