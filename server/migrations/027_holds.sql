-- ---------------------------------------------------------------------------------------------------------
-- Holds (docs/HOLDS.md; design: docs/design/FORGE_STRICT_PROTOCOL.md, section 4).
--
-- A hold is a question an automated session may not answer for itself. It is raised by the agent (scope holds:raise) or by the server (a push refused for
-- touching a protocol file, a gate evidence that arrived failing), and while any hold on a session is open that session cannot be promoted.
-- Only the project's owner or an admin clears one, with a note; a machine principal has no route that clears.
-- The scope is on the "work-producing" side of the separation rule: a principal that approves, promotes or manages cannot also raise holds.
-- The scope list must match ALL_SCOPES in server/servicePrincipals.ts (tests/scopes.test.ts compares them).
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE service_principal DROP CONSTRAINT chk_principal_known_scopes;
ALTER TABLE service_principal DROP CONSTRAINT chk_principal_scope_separation;
ALTER TABLE service_principal ADD CONSTRAINT chk_principal_known_scopes CHECK (
  allowed_scopes <@ ARRAY[
    'work-sessions:request', 'work-sessions:read', 'work-sessions:close-own', 'evidence:submit', 'repositories:push-session', 'attestations:submit', 'holds:raise',
    'work-sessions:approve', 'repositories:promote', 'principals:manage', 'webhooks:manage'
  ]::text[]
);
ALTER TABLE service_principal ADD CONSTRAINT chk_principal_scope_separation CHECK (
  NOT (
    allowed_scopes && ARRAY['work-sessions:approve', 'repositories:promote', 'principals:manage', 'webhooks:manage']::text[]
    AND allowed_scopes && ARRAY['work-sessions:request', 'evidence:submit', 'repositories:push-session', 'attestations:submit', 'holds:raise']::text[]
  )
);

CREATE TABLE session_hold (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  work_session_id UUID NOT NULL REFERENCES work_session (id),
  project_id UUID NOT NULL REFERENCES project (id),
  source TEXT NOT NULL CHECK (source IN ('agent', 'protocol_path_refused', 'gate_failed')),
  raised_by_principal_id UUID REFERENCES service_principal (id),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  subject_commit TEXT CHECK (subject_commit IS NULL OR subject_commit ~ '^[0-9a-f]{40}$'),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cleared_at TIMESTAMPTZ,
  cleared_by_creator_id UUID REFERENCES creator (id),
  cleared_by_member TEXT,
  clear_note TEXT,
  CHECK ((source = 'agent') = (raised_by_principal_id IS NOT NULL)),
  CHECK (
    (status = 'open' AND cleared_at IS NULL AND clear_note IS NULL AND cleared_by_creator_id IS NULL)
    OR (status = 'cleared' AND cleared_at IS NOT NULL AND cleared_by_creator_id IS NOT NULL AND clear_note IS NOT NULL AND length(clear_note) BETWEEN 1 AND 1000)
  )
);
CREATE INDEX idx_session_hold_session ON session_hold (work_session_id, status);
CREATE INDEX idx_session_hold_project_open ON session_hold (project_id) WHERE status = 'open';
-- The server raises each kind of hold once per commit while it is open (a repeated refused push does not pile up holds).
CREATE UNIQUE INDEX uq_session_hold_server_open ON session_hold (work_session_id, source, coalesce(subject_commit, '')) WHERE status = 'open' AND source <> 'agent';

-- A hold only ever goes from open to cleared, once, and only the clearing columns change. A cleared hold is never edited or reopened.
CREATE FUNCTION session_hold_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'cleared' THEN
    RAISE EXCEPTION 'session_hold %: a cleared hold cannot be changed', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.id <> OLD.id OR NEW.work_session_id <> OLD.work_session_id OR NEW.project_id <> OLD.project_id OR NEW.source <> OLD.source
     OR NEW.raised_by_principal_id IS DISTINCT FROM OLD.raised_by_principal_id OR NEW.reason <> OLD.reason
     OR NEW.subject_commit IS DISTINCT FROM OLD.subject_commit OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'session_hold %: only clearing it may change it', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_session_hold_guard BEFORE UPDATE ON session_hold FOR EACH ROW EXECUTE FUNCTION session_hold_guard();
