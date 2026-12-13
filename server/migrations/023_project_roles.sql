-- ---------------------------------------------------------------------------------------------------------
-- Roles per project (docs/WORKSPACE.md).
--
-- A member's workspace role is the default for every project: admin (everything), viewer (look only). A third workspace role, "projects",
-- means no default access: only the projects they are added to, each with its own role. For a viewer, an entry can raise them to admin on
-- one project. A workspace admin needs no entries (they are admin everywhere), and the database refuses them.
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE workspace_member DROP CONSTRAINT workspace_member_role_check;
ALTER TABLE workspace_member ADD CONSTRAINT workspace_member_role_check CHECK (role IN ('admin', 'viewer', 'projects'));

CREATE TABLE project_member (
  project_id UUID NOT NULL REFERENCES project (id) ON DELETE CASCADE,
  member_id UUID NOT NULL REFERENCES workspace_member (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id)
);
CREATE INDEX idx_project_member_member ON project_member (member_id);

-- The project and the member belong to the same workspace, and the member is not a workspace admin (who has every project already).
CREATE FUNCTION project_member_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM project p, workspace_member m
     WHERE p.id = NEW.project_id AND m.id = NEW.member_id AND p.creator_id = m.tenant_id AND m.role <> 'admin'
  ) THEN
    RAISE EXCEPTION 'project_member: the project and the person must be in the same workspace, and the person must not already be an admin of all of it'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER trg_project_member_guard BEFORE INSERT OR UPDATE ON project_member FOR EACH ROW EXECUTE FUNCTION project_member_guard();
