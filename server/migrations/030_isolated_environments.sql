-- Owner intent is durable. A stopped lease is never reused by a later environment.
CREATE TABLE isolated_environment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL REFERENCES creator(id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes',
  revoked_at timestamptz,
  claimed_at timestamptz,
  lease_hash text,
  machine text CHECK (machine ~ '^cc-phantom-[a-f0-9]{12}$'),
  phase text NOT NULL DEFAULT 'queued' CHECK (phase IN ('queued','starting','running','removing','removed','attention')),
  events jsonb NOT NULL DEFAULT '[]'::jsonb,
  CHECK ((claimed_at IS NULL) = (lease_hash IS NULL)),
  CHECK (phase NOT IN ('removed','removing','attention') OR revoked_at IS NOT NULL)
);
CREATE INDEX isolated_recent ON isolated_environment (project_id,created_at DESC);
CREATE UNIQUE INDEX isolated_one_active ON isolated_environment (project_id) WHERE revoked_at IS NULL;

CREATE FUNCTION isolated_no_reactivation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
    OR NEW.expires_at > OLD.expires_at OR NEW.project_id <> OLD.project_id OR NEW.creator_id <> OLD.creator_id
    OR (OLD.lease_hash IS NOT NULL AND NEW.lease_hash IS DISTINCT FROM OLD.lease_hash)
    OR (OLD.machine IS NOT NULL AND NEW.machine IS DISTINCT FROM OLD.machine) THEN
    RAISE EXCEPTION 'Cannot extend or reassign an isolated environment';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER isolated_irreversible BEFORE UPDATE ON isolated_environment
  FOR EACH ROW EXECUTE FUNCTION isolated_no_reactivation();
