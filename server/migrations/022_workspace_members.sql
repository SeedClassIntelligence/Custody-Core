-- ---------------------------------------------------------------------------------------------------------
-- One organization, several people (docs/WORKSPACE.md).
--
-- The workspace is the owner's creator record: every project, repository, agent and door already belongs to it. A member is another person
-- (a login identity) who acts inside it with a role:
--   admin   everything the owner can do, except changing the owner and (unless the owner) changing other admins
--   viewer  can look at everything, can change nothing, cannot download full-source backups
-- A person is invited by email before they have signed up; the first confirmed login with that address joins them. Nobody is ever deleted:
-- removing a member marks them removed, so the record of who they were stays.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE workspace_member (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES creator (id) ON DELETE CASCADE,
  email TEXT NOT NULL CHECK (email = lower(email) AND char_length(email) BETWEEN 3 AND 320),
  role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
  status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'removed')),
  identity_id TEXT UNIQUE,
  display_name TEXT,
  invited_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  joined_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ,
  CONSTRAINT uq_workspace_member_email UNIQUE (email),
  CONSTRAINT chk_workspace_member_active_has_identity CHECK (status <> 'active' OR identity_id IS NOT NULL),
  CONSTRAINT chk_workspace_member_removed_at CHECK ((status = 'removed') = (removed_at IS NOT NULL))
);
CREATE INDEX idx_workspace_member_tenant ON workspace_member (tenant_id);
