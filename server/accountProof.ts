// Every proof belongs to the primary session and to a still-active authenticator.
// A revoked method stops authorizing existing sessions at the next protected request.
export const validProof = `
  SELECT 1 FROM mfa_factor f WHERE f.identity_id=$2 AND f.status='verified' AND (
    EXISTS (SELECT FROM mfa_session s WHERE s.session_id=$1 AND s.identity_id=$2 AND s.factor_id=f.id)
    OR EXISTS (
      SELECT FROM account_access_proof p JOIN account_access_method m ON m.id=p.method_id
      WHERE p.session_id=$1 AND m.factor_id=f.id AND m.revoked_at IS NULL
        AND (m.expires_at IS NULL OR m.expires_at>now())
        AND (m.kind<>'backup' OR p.verified_at>now()-interval '30 minutes')
    )
  )`;
