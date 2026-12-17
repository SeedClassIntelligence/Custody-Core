-- Exact-session read-only evidence delegation. Existing principals are never widened.
ALTER TABLE service_principal DROP CONSTRAINT chk_principal_known_scopes;
ALTER TABLE service_principal ADD CONSTRAINT chk_principal_known_scopes CHECK (
  allowed_scopes <@ ARRAY['work-sessions:request','work-sessions:read','work-sessions:observe',
    'work-sessions:close-own','evidence:submit','repositories:push-session','attestations:submit','holds:raise',
    'work-sessions:approve','repositories:promote','principals:manage','webhooks:manage']::text[]
);

ALTER TABLE service_principal ADD CONSTRAINT chk_observer_read_only CHECK (
  NOT ('work-sessions:observe' = ANY(allowed_scopes))
  OR allowed_scopes <@ ARRAY['work-sessions:read','work-sessions:observe']::text[]
);

CREATE TABLE session_observation_grant (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id UUID NOT NULL REFERENCES creator(id),
  principal_id UUID NOT NULL REFERENCES service_principal(id),
  work_session_id UUID NOT NULL REFERENCES work_session(id),
  project_id UUID NOT NULL REFERENCES project(id),
  repository_id UUID NOT NULL REFERENCES repository(id),
  requester_id UUID NOT NULL REFERENCES service_principal(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL,
  include_evidence BOOLEAN NOT NULL DEFAULT FALSE,
  source_path TEXT CHECK (length(source_path) BETWEEN 1 AND 4096),
  revoked_at TIMESTAMPTZ,
  CHECK (principal_id <> requester_id),
  CHECK (expires_at > created_at)
);
CREATE UNIQUE INDEX idx_session_observation_live ON session_observation_grant(principal_id,work_session_id) WHERE revoked_at IS NULL;

CREATE INDEX idx_session_observation_history ON session_observation_grant(creator_id,work_session_id,created_at DESC);

CREATE FUNCTION session_observation_grant_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Observation grants can only be revoked' USING ERRCODE='check_violation';
  ELSIF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at')
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
      RAISE EXCEPTION 'Only irreversible revocation may change' USING ERRCODE='check_violation';
    END IF;
  ELSE
    IF NEW.expires_at <= statement_timestamp() OR NEW.revoked_at IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM service_principal sp, work_session s, project p, repository r, service_principal requester
      WHERE sp.id=NEW.principal_id AND sp.creator_id=NEW.creator_id AND sp.status='active'
        AND (sp.expires_at IS NULL OR sp.expires_at > statement_timestamp())
        AND sp.allowed_scopes @> ARRAY['work-sessions:read','work-sessions:observe']::text[]
        AND (sp.allowed_project_ids IS NULL OR NEW.project_id=ANY(sp.allowed_project_ids))
        AND s.id=NEW.work_session_id AND s.session_type='automated_work_session'
        AND s.project_id=NEW.project_id AND s.repository_id=NEW.repository_id
        AND s.requested_by_principal_id=NEW.requester_id AND s.sponsor_id=NEW.creator_id
        AND p.id=NEW.project_id AND p.creator_id=NEW.creator_id
        AND r.id=NEW.repository_id AND r.project_id=NEW.project_id
        AND requester.id=NEW.requester_id AND requester.creator_id=NEW.creator_id
    ) THEN
      RAISE EXCEPTION 'Observation requires matching owner, session, repository, requester and active scoped observer' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_session_observation_guard BEFORE INSERT OR UPDATE OR DELETE ON session_observation_grant
  FOR EACH ROW EXECUTE FUNCTION session_observation_grant_guard();
