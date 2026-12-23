import pg from 'pg';
import { withActing } from './actingMember';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
dotenv.config();

import { applyMigrations } from './migrationRunner';
import { verifyHashChain, VerificationResult } from '../shared/crypto';

const { Pool } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let appPool: pg.Pool | null = null;
let adminPool: pg.Pool | null = null;
let isMigrated = false;

export function getResolvedDatabaseUrl(): string | null {
  const host = process.env.PGHOST || process.env.DB_HOST;
  const user = process.env.PGUSER || process.env.DB_USER || 'postgres';
  const password = process.env.PGPASSWORD || process.env.DB_PASSWORD || process.env.SUPABASE_DB_PASSWORD;
  const database = process.env.PGDATABASE || process.env.DB_NAME || 'postgres';
  const port = process.env.PGPORT || process.env.DB_PORT || '5432';

  let databaseUrl = process.env.DATABASE_URL;

  // Handle bracketed password in URL e.g. postgresql://user:[pass]@host...
  if (databaseUrl) {
    const bracketMatch = databaseUrl.match(/^(postgresql:\/\/[^:]+:)(?:\[([^\]]+)\])(@.+)$/);
    if (bracketMatch) {
      const rawPw = bracketMatch[2];
      if (rawPw !== 'YOUR-PASSWORD') {
        databaseUrl = `${bracketMatch[1]}${encodeURIComponent(rawPw)}${bracketMatch[3]}`;
      }
    }
  }

  // If databaseUrl has [YOUR-PASSWORD] and password is provided separately
  if (databaseUrl && databaseUrl.includes('[YOUR-PASSWORD]') && password) {
    databaseUrl = databaseUrl.replace('[YOUR-PASSWORD]', encodeURIComponent(password));
  }

  // If databaseUrl is missing but host and password are provided
  if ((!databaseUrl || databaseUrl.includes('[YOUR-PASSWORD]')) && host && password) {
    databaseUrl = `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${database}`;
  }

  if (!databaseUrl || databaseUrl.includes('[YOUR-PASSWORD]') || databaseUrl === 'MY_DATABASE_URL') {
    return null;
  }

  return databaseUrl;
}

export function getAdminDatabaseUrl(): string | null {
  return process.env.ADMIN_DATABASE_URL || getResolvedDatabaseUrl();
}

export function getAppDatabaseUrl(): string | null {
  if (process.env.APP_DATABASE_URL) {
    return process.env.APP_DATABASE_URL;
  }
  const baseResolved = getResolvedDatabaseUrl();
  if (!baseResolved) return null;

  // The application must connect as the restricted custody_app role, never as postgres superuser.
  // Its password comes only from APP_DB_PASSWORD: there is no built-in default, because anything written
  // in this (public) repository is known to everyone. Without it the app does not connect at all.
  try {
    const parsed = new URL(baseResolved);
    // Supabase's connection pooler names the account "<role>.<project ref>" (postgres.abcd -> custody_app.abcd).
    const admin = /^postgres(\.[A-Za-z0-9]+)?$/.exec(decodeURIComponent(parsed.username));
    if (admin) {
      const password = getAppDbPassword();
      if (!password) return null;
      parsed.username = `custody_app${admin[1] ?? ''}`;
      parsed.password = password;
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return baseResolved;
  }
}

/** The custody_app password from APP_DB_PASSWORD, or null when it is missing or too short to be a real secret. */
export function getAppDbPassword(): string | null {
  const password = process.env.APP_DB_PASSWORD;
  if (!password || password.length < 16) return null;
  return password;
}

/**
 * Why the app cannot connect to a configured database, or null if it can. The server refuses to start
 * with a reason instead of running "not connected" by accident.
 */
export function appDatabaseConfigProblem(): string | null {
  if (!getResolvedDatabaseUrl() || process.env.APP_DATABASE_URL) return null;
  if (getAppDbPassword()) return null;
  return process.env.APP_DB_PASSWORD
    ? 'APP_DB_PASSWORD is shorter than 16 characters. Generate one with: openssl rand -base64 24'
    : 'APP_DB_PASSWORD is not set. The app connects to the database as custody_app with this password. Generate one with: openssl rand -base64 24';
}

/**
 * The SCRAM-SHA-256 verifier PostgreSQL stores for a password (RFC 5802 / RFC 7677, the same format as
 * pg_authid.rolpassword). PostgreSQL accepts it in ALTER ROLE ... PASSWORD and keeps it as given.
 */
export function scramVerifier(password: string, salt: Buffer = crypto.randomBytes(16), iterations = 4096): string {
  const salted = crypto.pbkdf2Sync(password.normalize('NFKC'), salt, iterations, 32, 'sha256');
  const clientKey = crypto.createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = crypto.createHash('sha256').update(clientKey).digest();
  const serverKey = crypto.createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

let sslWarned = false;

/**
 * TLS settings for a connection. A local database gets none. DATABASE_SSL_CA (a PEM certificate, or a path to
 * one, such as Supabase's "SSL certificate" from Project Settings > Database) makes the server check the
 * database's certificate. Without it the connection is still encrypted but the certificate is not checked,
 * and the server says so once in its log.
 */
export function sslFor(url: string): pg.PoolConfig['ssl'] {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // not a URL; treat as remote
  }
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') return false;
  const ca = process.env.DATABASE_SSL_CA;
  if (ca) {
    return { ca: ca.includes('-----BEGIN') ? ca : fs.readFileSync(ca, 'utf8'), rejectUnauthorized: true };
  }
  if (!sslWarned) {
    sslWarned = true;
    console.warn('[DB] DATABASE_SSL_CA is not set: the connection is encrypted, but the database certificate is not checked.');
  }
  return { rejectUnauthorized: false };
}

export function getDbPool(): pg.Pool | null {
  const databaseUrl = getAppDatabaseUrl();
  if (!databaseUrl) {
    return null;
  }
  if (!appPool) {
    appPool = new Pool({
      connectionString: databaseUrl,
      ssl: sslFor(databaseUrl)
    });
  }
  return appPool;
}

export function getAdminPool(): pg.Pool | null {
  const adminUrl = getAdminDatabaseUrl();
  if (!adminUrl) return null;
  if (!adminPool) {
    adminPool = new Pool({
      connectionString: adminUrl,
      ssl: sslFor(adminUrl)
    });
  }
  return adminPool;
}

export async function runMigrations(): Promise<{ success: boolean; message: string }> {
  const adminDb = getAdminPool();
  if (!adminDb) {
    return {
      success: false,
      message: 'DATABASE_URL is not configured in the environment.'
    };
  }

  if (isMigrated) {
    return { success: true, message: 'Migrations already applied.' };
  }

  // Closes Supabase's built-in REST API to our tables and functions (see the file). Runs inside every
  // migration, and again after the roles below.
  const lockdown = fs.readFileSync(path.join(__dirname, 'lockdown.sql'), 'utf8');
  try {
    await applyMigrations(adminDb, path.join(__dirname, 'migrations'), lockdown);
  } catch (err: any) {
    return { success: false, message: err.message };
  }

  const rolesFile = path.join(__dirname, 'roles.sql');
  if (fs.existsSync(rolesFile)) {
    const client = await adminDb.connect();
    try {
      await client.query(fs.readFileSync(rolesFile, 'utf8'));
      await client.query(lockdown);
      // roles.sql creates custody_app without a password; the one in APP_DB_PASSWORD is set (or rotated) here,
      // so it never has to be written into a file.
      const appPassword = getAppDbPassword();
      if (appPassword && !process.env.APP_DATABASE_URL && process.env.CUSTODY_DB_ROLE_PROVISIONED === '1') {
        // On managed deployments, validate the existing role. Changing its verifier on every
        // cold start can break other instances using the same connection pool.
        const test = await getDbPool()!.query("SELECT current_user = 'custody_app' AS restricted");
        if (!test.rows[0]?.restricted) throw new Error('Wrong database role');
      } else if (appPassword && !process.env.APP_DATABASE_URL) {
        // Sent as a SCRAM verifier, not the password itself, so a database that logs DDL never logs the secret.
        await client.query(`ALTER ROLE custody_app WITH LOGIN PASSWORD ${client.escapeLiteral(scramVerifier(appPassword))}`);
      }
    } catch (roleErr: any) {
      return { success: false, message: `Migrations applied, but configuring the custody_app role failed: ${roleErr.message}` };
    } finally {
      client.release();
    }
  }

  isMigrated = true;
  return { success: true, message: 'PostgreSQL schema is up to date (versioned migrations applied, custody_app role configured).' };
}

export interface InsertEventParams {
  project_id: string;
  actor_type: 'creator' | 'developer' | 'system' | 'gateway';
  actor_id: string;
  action: string;
  subject_type: string;
  subject_id: string;
  payload: Record<string, any>;
}

export interface DbEventRow {
  id: string;
  seq: number;
  project_id: string;
  actor_type: string;
  actor_id: string;
  action: string;
  subject_type: string;
  subject_id: string;
  payload: Record<string, any>;
  prev_hash: string;
  hash: string;
  seed_signature_id: string;
  hashed_timestamp: string;
  hash_version: number;
  canonical_payload: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Records an event. The database assigns the sequence number, previous hash, timestamp and hash
 * (the append_event() function); this code can only say what happened.
 */
export async function insertEvent(params: InsertEventParams, client?: pg.PoolClient): Promise<DbEventRow> {
  // Pass `client` to record the event inside a transaction the caller controls.
  const runner = client ?? getDbPool();
  if (!runner) {
    throw new Error('Database is not connected. Set DATABASE_URL to record events.');
  }

  const res = await runner.query(
    'SELECT * FROM append_event($1, $2, $3, $4, $5, $6, $7::jsonb)',
    [
      params.project_id,
      params.actor_type,
      params.actor_id,
      params.action,
      params.subject_type,
      params.subject_id,
      JSON.stringify(params.actor_type === 'creator' ? withActing(params.payload) : params.payload)
    ]
  );
  const row = res.rows[0];
  return { ...row, seq: Number(row.seq) };
}

export async function getProjectEvents(projectId: string): Promise<DbEventRow[]> {
  const db = getDbPool();
  if (!db) {
    return [];
  }

  const res = await db.query(
    `SELECT * FROM event WHERE project_id = $1 ORDER BY seq ASC`,
    [projectId]
  );

  return res.rows.map(r => ({
    ...r,
    seq: Number(r.seq)
  }));
}

export async function verifyServerProjectEvents(projectId: string): Promise<VerificationResult> {
  const events = await getProjectEvents(projectId);
  return await verifyHashChain(
    events.map(e => ({
      seq: e.seq,
      project_id: e.project_id,
      actor_type: e.actor_type,
      actor_id: e.actor_id,
      action: e.action,
      subject_type: e.subject_type,
      subject_id: e.subject_id,
      payload: typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload,
      prev_hash: e.prev_hash,
      hash: e.hash,
      timestamp: e.hashed_timestamp || (typeof e.created_at === 'string' ? e.created_at : new Date(e.created_at).toISOString()),
      seed_signature_id: e.seed_signature_id,
      hash_version: e.hash_version,
      canonical_payload: e.canonical_payload
    }))
  );
}
