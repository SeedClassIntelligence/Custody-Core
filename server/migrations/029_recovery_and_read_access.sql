-- Scoped read credentials. Existing principals are never widened.
ALTER TABLE service_principal DROP CONSTRAINT chk_principal_known_scopes;
ALTER TABLE service_principal ADD CONSTRAINT chk_principal_known_scopes CHECK (
  allowed_scopes <@ ARRAY['work-sessions:request','work-sessions:read','work-sessions:observe',
    'work-sessions:close-own','evidence:submit','repositories:push-session','repositories:read-session','attestations:submit','holds:raise',
    'work-sessions:approve','repositories:promote','principals:manage','webhooks:manage']::text[]
);


ALTER TABLE service_principal DROP CONSTRAINT chk_principal_scope_separation;
ALTER TABLE service_principal ADD CONSTRAINT chk_principal_scope_separation CHECK (
  NOT (
    allowed_scopes && ARRAY['work-sessions:approve','repositories:promote','principals:manage','webhooks:manage']::text[]
    AND allowed_scopes && ARRAY['work-sessions:request','evidence:submit','repositories:push-session','repositories:read-session','attestations:submit','holds:raise']::text[]
  )
);

-- Verification is mutable. Snapshot receipts remain immutable.
CREATE TABLE backup_health (
  snapshot_id uuid PRIMARY KEY REFERENCES mirror_snapshot(id),
  checked_at timestamptz NOT NULL,
  primary_state text NOT NULL CHECK (primary_state IN ('verified','missing','mismatch','unreadable','repaired')),
  owner_state text NOT NULL CHECK (owner_state IN ('unconfigured','verified','unavailable','damaged')),
  next_check timestamptz NOT NULL
);
CREATE INDEX backup_health_due ON backup_health(next_check);
