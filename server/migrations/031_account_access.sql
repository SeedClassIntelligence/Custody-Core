-- The existing verified authenticator is the root of every additional method.
-- Retiring that factor invalidates dependent proofs, challenges and sign-ins.
CREATE TABLE account_access_method (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  factor_id uuid NOT NULL REFERENCES mfa_factor(id),
  kind text NOT NULL CHECK(kind IN ('passkey','device','backup')),
  label text NOT NULL CHECK(length(label) BETWEEN 1 AND 64),
  identifier text NOT NULL UNIQUE,
  public_key bytea,
  counter bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  used_at timestamptz,
  revoked_at timestamptz,
  CHECK ((kind='passkey')=(public_key IS NOT NULL)),
  CHECK ((kind='device')=(expires_at IS NOT NULL))
);
CREATE INDEX account_access_factor ON account_access_method(factor_id,kind);
CREATE TABLE account_challenge (
  session_id text PRIMARY KEY,
  factor_id uuid NOT NULL REFERENCES mfa_factor(id),
  purpose text NOT NULL CHECK(purpose IN ('register','verify')),
  challenge text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE account_access_proof (
  session_id text NOT NULL,
  method_id uuid NOT NULL REFERENCES account_access_method(id),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(session_id, method_id)
);
CREATE TABLE account_recovery_report (session_id text PRIMARY KEY);
ALTER TABLE account_recovery_report ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_recovery_report FROM PUBLIC;
ALTER TABLE account_access_method ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_challenge ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_access_proof ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON account_access_method, account_challenge, account_access_proof FROM PUBLIC;
