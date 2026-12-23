import { Router, type Response } from 'express';
import type { PoolClient } from 'pg';
import { createHash, randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse
} from '@simplewebauthn/server';
import { getDbPool } from './db';
import { sessionOf } from './auth';
import { validProof } from './accountProof';

export const accessRouter = Router();
const cookie = '__Host-cc-trust';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const origin = process.env.CUSTODY_PASSKEY_ORIGIN || 'https://custodycore.site';
const rpID = new URL(origin).hostname;

class Denied extends Error {
  constructor(
    message: string,
    readonly status = 403
  ) {
    super(message);
  }
}

async function event(db: PoolClient, res: Response, name: string, label = '') {
  const { userId } = sessionOf(res);
  await db.query("SELECT * FROM append_account_event($1,'creator',$1,$2,$3::jsonb)", [
    userId,
    'account.' + name,
    JSON.stringify({ label })
  ]);
}

accessRouter.post('/:action', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!req.is('application/json')) return res.status(400).json({ error: 'JSON required.' });
  const pool = getDbPool();
  if (!pool) return res.status(503).json({ error: 'Database unavailable.' });
  const { userId, sessionId, email } = sessionOf(res);
  const action = req.params.action;
  const input = req.body ?? {};
  const label = typeof input.label === 'string' ? input.label.trim().slice(0, 64) : '';
  const value = req.headers.cookie
    ?.split(/;\s*/)
    .find((x) => x.startsWith(cookie + '='))
    ?.slice(cookie.length + 1);
  let db: PoolClient | undefined;
  try {
    db = await pool.connect();
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['mfa_enroll:' + userId]);
    if (action === 'password-report') {
      // A browser report is not proof of a provider-side change and never grants access.
      const report = await db.query(
        `INSERT INTO account_recovery_report(session_id) VALUES($1)
        ON CONFLICT DO NOTHING RETURNING session_id`,
        [sessionId]
      );
      if (report.rowCount) await event(db, res, 'password_recovery_reported');
      await db.query('COMMIT');
      return res.json({ recorded: true });
    }
    const f = (
      await db.query(
        `SELECT id,locked_until>clock_timestamp() AS locked FROM mfa_factor
      WHERE identity_id=$1 AND status='verified' FOR UPDATE`,
        [userId]
      )
    ).rows[0];
    if (!f) throw new Denied('Set up your authenticator first.');
    const passed = !!(await db.query(validProof, [sessionId, userId])).rowCount;
    const finish = async (payload: object, secret?: string) => {
      await db!.query('COMMIT');
      if (secret)
        res.cookie(cookie, secret, {
          httpOnly: true,
          secure: true,
          sameSite: 'strict',
          path: '/',
          maxAge: 30 * 86400000
        });
      return res.json(payload);
    };
    const active = 'factor_id=$1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())';
    const proving = ['backup', 'device', 'verify-options', 'verify'].includes(action);
    if (proving && f.locked) throw new Denied('Verification is temporarily locked. Wait and try again.', 429);
    if (!proving && !passed) throw new Denied('Complete verification first.');
    if (action === 'list') {
      const methods = await db.query(
        `SELECT id,kind,label,created_at,used_at,expires_at FROM account_access_method
        WHERE ${active} AND kind<>'backup' ORDER BY created_at DESC`,
        [f.id]
      );
      const remaining = await db.query(
        `SELECT count(*) AS n FROM account_access_method WHERE ${active}
        AND kind='backup' AND used_at IS NULL`,
        [f.id]
      );
      return await finish({ methods: methods.rows, remaining: Number(remaining.rows[0].n) });
    }
    if (action === 'revoke') {
      const result = await db.query(
        `UPDATE account_access_method SET revoked_at=clock_timestamp()
        WHERE ${active} AND id::text=$2 AND kind IN ('device','passkey') RETURNING kind,label`,
        [f.id, input.id]
      );
      if (!result.rowCount) throw new Denied('Method unavailable.', 404);
      await event(db, res, result.rows[0].kind + '_revoked', result.rows[0].label);
      return await finish({ removed: true });
    }
    if (['codes', 'trust', 'register-options', 'register'].includes(action)) {
      const recent = await db.query(
        `SELECT 1 FROM mfa_session WHERE session_id=$1 AND identity_id=$2
        AND factor_id=$3 AND verified_at>now()-interval '10 minutes'
        UNION ALL SELECT 1 FROM account_access_proof p JOIN account_access_method m ON p.method_id=m.id
        WHERE p.session_id=$1 AND m.factor_id=$3 AND m.kind IN ('passkey','backup') AND m.revoked_at IS NULL
          AND p.verified_at>now()-interval '10 minutes'`,
        [sessionId, userId, f.id]
      );
      if (!recent.rowCount || f.locked)
        throw new Denied(
          'Sign out and verify again with a passkey, authenticator or recovery code before adding another method.'
        );
    }
    if (action === 'codes') {
      const codes = Array.from({ length: 8 }, () => randomBytes(16).toString('hex').match(/.{8}/g)!.join('-'));
      // Preserve the current short recovery session while replacing unused codes.
      await db.query(
        `UPDATE account_access_method SET revoked_at=now() WHERE ${active}
        AND kind='backup' AND used_at IS NULL`,
        [f.id]
      );
      await db.query(
        `INSERT INTO account_access_method(factor_id,kind,label,identifier)
        SELECT $1,'backup','Emergency code',unnest($2::text[])`,
        [f.id, codes.map((c) => digest(c.replaceAll('-', '')))]
      );
      await event(db, res, 'codes_generated');
      return await finish({ codes });
    }
    if (action === 'trust') {
      if (!label) throw new Denied('Name this device.', 400);
      const secret = randomBytes(32).toString('hex');
      if (value)
        await db.query(
          `UPDATE account_access_method SET revoked_at=now() WHERE ${active}
        AND kind='device' AND identifier=$2`,
          [f.id, digest(value)]
        );
      await db.query(
        `INSERT INTO account_access_method(factor_id,kind,label,identifier,expires_at)
        VALUES($1,'device',$2,$3,now()+interval '30 days')`,
        [f.id, label, digest(secret)]
      );
      await event(db, res, 'device_trusted', label);
      return await finish({ trusted: true }, secret);
    }

    const accept = async (method: { id: string; kind: string; label: string }) => {
      await db!.query(`INSERT INTO account_access_proof(session_id,method_id) VALUES($1,$2) ON CONFLICT DO NOTHING`, [
        sessionId,
        method.id
      ]);
      await event(db!, res, method.kind + '_used', method.label);
      return finish({ verified: true });
    };
    if (action === 'backup' || action === 'device') {
      const backup = action === 'backup';
      if (backup) {
        const recentFailures = await db.query(
          `SELECT 1 FROM account_event WHERE account_id=$1
          AND action='account.backup_rejected' AND created_at>now()-interval '15 minutes' LIMIT 5`,
          [userId]
        );
        if (recentFailures.rowCount === 5) throw new Denied('Wait 15 minutes or use another method.', 429);
      }
      const secret = backup
        ? String(input.code ?? '')
            .toLowerCase()
            .replace(/[-\s]/g, '')
        : value;
      const valid = secret && (backup ? /^[0-9a-f]{32}$/ : /^[0-9a-f]{64}$/).test(secret);
      const method =
        valid &&
        (
          await db.query(
            `UPDATE account_access_method SET used_at=clock_timestamp()
        WHERE ${active} AND identifier=$2 AND kind=$3 AND (kind='device' OR used_at IS NULL)
        RETURNING id,kind,label`,
            [f.id, digest(secret), action]
          )
        ).rows[0];
      if (!method) {
        if (backup) {
          await event(db, res, 'backup_rejected');
          await db.query('COMMIT');
          return res.status(403).json({ error: 'That recovery code is invalid or already used.' });
        }
        throw new Denied('This browser is not trusted. Use another method.');
      }
      return await accept(method);
    }

    const registering = action.startsWith('register');
    const purpose = registering ? 'register' : 'verify';
    if (req.headers.origin !== origin || !origin.startsWith('https://'))
      throw new Denied('Use the secure Custody Core website for passkeys.');
    if (action === purpose + '-options') {
      const keys = (
        await db.query(
          `SELECT identifier AS id FROM account_access_method
        WHERE ${active} AND kind='passkey'`,
          [f.id]
        )
      ).rows;
      if (!registering && !keys.length) throw new Denied('No passkey is set up yet. Use your authenticator.');
      const options = registering
        ? await generateRegistrationOptions({
            rpID,
            rpName: 'Custody Core',
            userID: new TextEncoder().encode(userId),
            userName: email,
            excludeCredentials: keys,
            attestationType: 'none',
            authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' }
          })
        : await generateAuthenticationOptions({ rpID, allowCredentials: keys, userVerification: 'required' });
      await db.query(
        `INSERT INTO account_challenge(session_id,factor_id,purpose,challenge,expires_at)
        VALUES($1,$2,$3,$4,now()+interval '3 minutes') ON CONFLICT(session_id)
        DO UPDATE SET challenge=excluded.challenge, factor_id=excluded.factor_id, purpose=excluded.purpose, expires_at=excluded.expires_at`,
        [sessionId, f.id, purpose, options.challenge]
      );
      return await finish({ options });
    }
    if (action !== purpose) throw new Denied('Unknown operation.', 404);
    const row = (
      await db.query(
        `UPDATE account_challenge SET expires_at=now()
      WHERE session_id=$1 AND factor_id=$2 AND purpose=$3 AND expires_at>now() RETURNING challenge`,
        [sessionId, f.id, purpose]
      )
    ).rows[0];
    if (!row) throw new Denied('Passkey request expired. Start again.');
    // Consume the challenge even when the assertion fails.
    await db.query('SAVEPOINT verify_key');
    const common = {
      expectedOrigin: origin,
      expectedRPID: rpID,
      expectedChallenge: row.challenge,
      requireUserVerification: true
    };
    try {
      if (registering) {
        const result = await verifyRegistrationResponse({ ...common, response: input.response });
        if (!result.verified || !result.registrationInfo) throw new Denied('Invalid passkey.');
        const key = result.registrationInfo.credential;
        await db.query(
          `INSERT INTO account_access_method(factor_id,kind,label,identifier,public_key,counter)
          VALUES($1,'passkey',$2,$3,$4,$5)`,
          [f.id, label || 'My passkey', key.id, Buffer.from(key.publicKey), key.counter]
        );
        await event(db, res, 'passkey_added', label || 'My passkey');
        return await finish({ registered: true });
      }
      const key = (
        await db.query(
          `SELECT * FROM account_access_method WHERE ${active}
        AND kind='passkey' AND identifier=$2 FOR UPDATE`,
          [f.id, input.response?.id]
        )
      ).rows[0];
      if (!key) throw new Denied('Unknown passkey.');
      const result = await verifyAuthenticationResponse({
        ...common,
        response: input.response,
        credential: { id: key.identifier, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter) }
      });
      if (!result.verified) throw new Denied('Invalid proof.');
      await db.query('UPDATE account_access_method SET used_at=now(),counter=$2 WHERE id=$1', [
        key.id,
        result.authenticationInfo.newCounter
      ]);
      return await accept(key);
    } catch {
      await db.query('ROLLBACK TO SAVEPOINT verify_key');
      await event(db, res, 'passkey_rejected');
      await db.query('COMMIT');
      return res.status(403).json({ error: 'Could not verify this passkey. Please try again.' });
    }
  } catch (error) {
    await db?.query('ROLLBACK').catch(() => undefined);
    if (error instanceof Denied) return res.status(error.status).json({ error: error.message });
    return res
      .status(503)
      .json({ error: 'Could not confirm the account change. Check your security history before trying again.' });
  } finally {
    db?.release();
  }
});
