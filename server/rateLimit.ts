import type { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Rate limits (docs/RATE_LIMITS.md): what one address, one signed-in person or one machine credential may ask of the server in a minute.
 *
 * Token buckets held in memory: each key has a bucket that holds up to `max` requests and refills evenly over `windowMs`. Nothing is
 * stored in the database, so a restart forgets the counts (which only ever lets people in) and several server instances each count their own
 * (a limit is then per instance; see the document). Memory is bounded: when there are too many keys the least recently used are dropped.
 *
 * Every number can be set by an environment variable (see `rateConfig`); RATE_LIMIT_DISABLED=1 turns all of it off.
 */

export interface Rule {
  /** Requests a bucket holds, and the most that can be made at once. */
  max: number;
  /** Time over which an empty bucket refills completely. */
  windowMs: number;
}

interface Bucket {
  tokens: number;
  at: number;
}

export class TokenBuckets {
  private buckets = new Map<string, Bucket>();
  constructor(private maxKeys = 200_000) {}

  private current(key: string, rule: Rule, now: number): Bucket {
    const known = this.buckets.get(key);
    const b = known ?? { tokens: rule.max, at: now };
    b.tokens = Math.min(rule.max, b.tokens + ((now - b.at) * rule.max) / rule.windowMs);
    b.at = now;
    // Most recently used last, so the oldest key is the first to go when the map is full.
    this.buckets.delete(key);
    this.buckets.set(key, b);
    if (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value as string);
    return b;
  }

  /** Takes one token. `ok` is false (and nothing is taken) when the bucket is empty; `retryAfterMs` says when one token will be back. */
  consume(key: string, rule: Rule, now = Date.now()): { ok: boolean; retryAfterMs: number } {
    const b = this.current(key, rule, now);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true, retryAfterMs: 0 };
    }
    return { ok: false, retryAfterMs: Math.ceil(((1 - b.tokens) * rule.windowMs) / rule.max) };
  }

  /** Looks without taking. */
  peek(key: string, rule: Rule, now = Date.now()): { ok: boolean; retryAfterMs: number } {
    const b = this.current(key, rule, now);
    return b.tokens >= 1 ? { ok: true, retryAfterMs: 0 } : { ok: false, retryAfterMs: Math.ceil(((1 - b.tokens) * rule.windowMs) / rule.max) };
  }

  get size() {
    return this.buckets.size;
  }
  clear() {
    this.buckets.clear();
  }
}

// --- settings -----------------------------------------------------------------------------------------------------------------

export interface RateConfig {
  disabled: boolean;
  /** Any request from one address (a flood guard in front of everything). */
  ipPerMin: number;
  /** The authenticator-code endpoints, per address (the code check also has its own lockout in the database). */
  mfaPerMin: number;
  /** Requests that fail to sign in (a wrong token, key or credential), per address: a guessing guard. */
  authFailPerMin: number;
  /** Signed-in people (the web app), each. */
  apiPerMin: number;
  /** Operations that are costly for the server (history from GitHub, restore, backups, verifying the record), per person. */
  heavyPerMin: number;
  /** Machine credentials (/api/v2), each. */
  machinePerMin: number;
  /** New work sessions asked for by one machine credential. */
  sessionsPerHour: number;
  /** The git gateway, per address, and the pushes among them. */
  gitPerMin: number;
  gitPushPerMin: number;
  /** Wrong gateway credentials, per address. */
  gitFailPerMin: number;
  maxKeys: number;
}

export const RATE_DEFAULTS: Omit<RateConfig, 'disabled'> = {
  ipPerMin: 600,
  mfaPerMin: 30,
  authFailPerMin: 20,
  apiPerMin: 300,
  heavyPerMin: 20,
  machinePerMin: 600,
  sessionsPerHour: 60,
  gitPerMin: 300,
  gitPushPerMin: 30,
  gitFailPerMin: 20,
  maxKeys: 200_000
};

const ENV_NAMES: Record<keyof Omit<RateConfig, 'disabled'>, string> = {
  ipPerMin: 'RATE_LIMIT_IP_PER_MIN',
  mfaPerMin: 'RATE_LIMIT_MFA_PER_MIN',
  authFailPerMin: 'RATE_LIMIT_AUTH_FAIL_PER_MIN',
  apiPerMin: 'RATE_LIMIT_API_PER_MIN',
  heavyPerMin: 'RATE_LIMIT_HEAVY_PER_MIN',
  machinePerMin: 'RATE_LIMIT_MACHINE_PER_MIN',
  sessionsPerHour: 'RATE_LIMIT_SESSIONS_PER_HOUR',
  gitPerMin: 'RATE_LIMIT_GIT_PER_MIN',
  gitPushPerMin: 'RATE_LIMIT_GIT_PUSH_PER_MIN',
  gitFailPerMin: 'RATE_LIMIT_GIT_FAIL_PER_MIN',
  maxKeys: 'RATE_LIMIT_MAX_KEYS'
};

/** A setting that is not a positive whole number: its name and what was given. Used to refuse to start rather than to run without a limit. */
export function rateConfigProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  for (const name of Object.values(ENV_NAMES)) {
    const raw = env[name];
    if (raw === undefined || raw === '') continue;
    if (!/^[0-9]+$/.test(raw.trim()) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) out.push(`${name} must be a positive whole number (got "${raw.slice(0, 20)}")`);
  }
  return out;
}

/** Read at every request, so a test (or an operator restarting with new values) sees the change; a bad value falls back to the default. */
export function rateConfig(env: NodeJS.ProcessEnv = process.env): RateConfig {
  const read = (key: keyof typeof ENV_NAMES) => {
    const raw = env[ENV_NAMES[key]];
    return raw !== undefined && /^[0-9]+$/.test(raw.trim()) && Number(raw) >= 1 && Number.isSafeInteger(Number(raw)) ? Number(raw) : RATE_DEFAULTS[key];
  };
  const flag = (env.RATE_LIMIT_DISABLED ?? '').trim().toLowerCase();
  return {
    disabled: flag === '1' || flag === 'true' || flag === 'yes',
    ipPerMin: read('ipPerMin'),
    mfaPerMin: read('mfaPerMin'),
    authFailPerMin: read('authFailPerMin'),
    apiPerMin: read('apiPerMin'),
    heavyPerMin: read('heavyPerMin'),
    machinePerMin: read('machinePerMin'),
    sessionsPerHour: read('sessionsPerHour'),
    gitPerMin: read('gitPerMin'),
    gitPushPerMin: read('gitPushPerMin'),
    gitFailPerMin: read('gitFailPerMin'),
    maxKeys: read('maxKeys')
  };
}

/**
 * How many proxies sit in front of the server, for `app.set('trust proxy', ...)`. Behind one (Render, for example) every visitor arrives from the
 * proxy's address unless the server is told to read the forwarded one, and then everybody would share one bucket. TRUST_PROXY sets the number
 * of hops; on Render (the RENDER variable is set there) it is 1. Anything else: 0, so a client cannot choose its own address with a header.
 */
export function trustProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TRUST_PROXY;
  if (raw !== undefined && raw !== '') return /^[0-9]+$/.test(raw.trim()) ? Number(raw) : 0;
  return env.RENDER ? 1 : 0;
}

// --- middleware ---------------------------------------------------------------------------------------------------------------

const buckets = new TokenBuckets(rateConfig().maxKeys);
let lastLog = 0;

/** For tests: forget every count. */
export function resetRateLimits() {
  buckets.clear();
}

type Format = 'json' | 'text';

function refuse(req: Request, res: Response, what: string, retryAfterMs: number, format: Format) {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  const now = Date.now();
  if (now - lastLog > 10_000) {
    lastLog = now; // a flood must not also flood the log
    console.warn(`[rate-limit] ${what}: ${req.method} ${req.path} from ${req.ip}`);
  }
  res.setHeader('Retry-After', String(seconds));
  if (format === 'text') return res.status(429).type('text/plain').send(`Too many requests. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.\n`);
  return res.status(429).json({ error: `Too many requests. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`, code: 'rate_limited', retry_after_seconds: seconds });
}

const perMinute = (max: number): Rule => ({ max, windowMs: 60_000 });
const perHour = (max: number): Rule => ({ max, windowMs: 3_600_000 });

export interface LimitOptions {
  /** A short name, part of the bucket key and shown in the log. */
  name: string;
  /** Whose bucket: null means "do not limit this request". */
  key: (req: Request, res: Response) => string | null;
  rule: (c: RateConfig) => Rule;
  format?: Format;
  /** Only requests for which this is true count (default: all). */
  when?: (req: Request) => boolean;
}

/** Each matching request takes a token from its key's bucket; when the bucket is empty it is refused with 429 and Retry-After. */
export function limit(opts: LimitOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const c = rateConfig();
    if (c.disabled || (opts.when && !opts.when(req))) return next();
    const who = opts.key(req, res);
    if (!who) return next();
    const r = buckets.consume(`${opts.name}:${who}`, opts.rule(c), Date.now());
    if (!r.ok) return refuse(req, res, `${opts.name} limit`, r.retryAfterMs, opts.format ?? 'json');
    next();
  };
}

/**
 * Counts only requests that fail to sign in. While the failure bucket is empty, everything from that key is refused (a correct credential too:
 * someone guessing from an address cannot be told apart from the owner until it calms down). Failures are counted when the answer is sent.
 */
export function limitFailures(opts: { name: string; key: (req: Request, res: Response) => string | null; rule: (c: RateConfig) => Rule; statuses?: number[]; format?: Format }): RequestHandler {
  const statuses = opts.statuses ?? [401];
  return (req: Request, res: Response, next: NextFunction) => {
    const c = rateConfig();
    if (c.disabled) return next();
    const who = opts.key(req, res);
    if (!who) return next();
    const key = `${opts.name}:${who}`;
    const rule = opts.rule(c);
    const state = buckets.peek(key, rule, Date.now());
    if (!state.ok) return refuse(req, res, `${opts.name} (too many failed sign-ins)`, state.retryAfterMs, opts.format ?? 'json');
    res.on('finish', () => {
      if (statuses.includes(res.statusCode)) buckets.consume(key, rule, Date.now());
    });
    next();
  };
}

// --- keys ---------------------------------------------------------------------------------------------------------------------

/** The address the request really came from (the forwarded one only when the server is told to trust the proxy in front of it). */
export const byAddress = (req: Request): string => req.ip || req.socket.remoteAddress || 'unknown';

/** A signed-in person: the workspace member or the owner. Set by the login step. */
export const byPerson = (_req: Request, res: Response): string | null => {
  const c = res.locals.creator as { userId?: string } | undefined;
  return c?.userId ?? null;
};

/** A machine credential, once it has signed in. */
export const byPrincipal = (_req: Request, res: Response): string | null => {
  const p = res.locals.principal as { id?: string } | undefined;
  return p?.id ?? null;
};

// --- the rules the server applies ----------------------------------------------------------------------------------------------

export const ipFlood = limit({ name: 'ip', key: byAddress, rule: (c) => perMinute(c.ipPerMin) });

export const mfaPerAddress = limit({ name: 'mfa', key: byAddress, rule: (c) => perMinute(c.mfaPerMin) });

/** The signed-in web app: 401 (no valid session) counts against the address. */
export const apiSignInFailures = limitFailures({ name: 'api-auth', key: byAddress, rule: (c) => perMinute(c.authFailPerMin) });
export const apiPerPerson = limit({ name: 'api', key: byPerson, rule: (c) => perMinute(c.apiPerMin) });

const HEAVY = /^\/projects\/[^/]+\/(repositories\/[^/]+\/(history|restore)|snapshots(\/|$)|events\/verify)/i;
export const heavyPerPerson = limit({ name: 'heavy', key: byPerson, rule: (c) => perMinute(c.heavyPerMin), when: (req) => HEAVY.test(req.path) });

/** Machine callers: a wrong token counts against the address; a valid credential has its own allowance, and its own for new sessions. */
export const machineSignInFailures = limitFailures({ name: 'machine-auth', key: byAddress, rule: (c) => perMinute(c.authFailPerMin) });
export const machinePerCredential = limit({ name: 'machine', key: byPrincipal, rule: (c) => perMinute(c.machinePerMin) });
export const sessionsPerCredential = limit({ name: 'sessions', key: byPrincipal, rule: (c) => perHour(c.sessionsPerHour), when: (req) => req.method === 'POST' && req.path === '/work-sessions' });

/** The git gateway answers git, which shows the text of a refusal to the person running it. */
export const gitPerAddress = limit({ name: 'git', key: byAddress, rule: (c) => perMinute(c.gitPerMin), format: 'text' });
export const gitPushesPerAddress = limit({ name: 'git-push', key: byAddress, rule: (c) => perMinute(c.gitPushPerMin), format: 'text', when: (req) => req.path.endsWith('/git-receive-pack') });
export const gitSignInFailures = limitFailures({ name: 'git-auth', key: byAddress, rule: (c) => perMinute(c.gitFailPerMin), format: 'text' });
