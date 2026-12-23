-- Custody Core Restricted Database Role: custody_app
-- This role has least-privilege permissions:
-- 1. Only SELECT and INSERT on the 'event' table (no UPDATE, no DELETE, no TRUNCATE, no trigger modification/ownership).
-- 2. SELECT, INSERT, UPDATE on other domain tables.
-- 3. The application runtime must connect using this role, never as the 'postgres' superuser.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'custody_app') THEN
    -- No password here: this file is public. The server sets it from APP_DB_PASSWORD after running this file;
    -- until then nobody can sign in as custody_app.
    CREATE ROLE custody_app WITH LOGIN;
  END IF;
END
$$;

-- Grant schema access
GRANT USAGE ON SCHEMA public TO custody_app;

-- Grant base table permissions
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO custody_app;

-- Strictly revoke mutation privileges on event table
-- Events are written only through append_event(), which assigns seq, prev_hash, timestamp and hash.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE event FROM custody_app;
GRANT EXECUTE ON FUNCTION append_event(uuid, text, text, text, text, text, jsonb) TO custody_app;

-- Second factor (migration 005): attempts are a record, so the app may add and read them but never change them.
-- Account events, like project events, are written only through append_account_event().
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE mfa_attempt FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE mfa_session, account_access_proof FROM custody_app;
REVOKE UPDATE ON account_access_method FROM custody_app;
GRANT UPDATE(counter,used_at,revoked_at) ON account_access_method TO custody_app;
REVOKE DELETE, TRUNCATE ON TABLE mfa_factor FROM custody_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE account_event FROM custody_app;
-- Only the operator clears a reset requirement.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE mfa_legacy_reset FROM custody_app;
GRANT EXECUTE ON FUNCTION append_account_event(text, text, text, text, jsonb) TO custody_app;

-- Service principals (migration 010). The app has no DELETE anywhere, so expired client assertions are removed
-- by one narrow SECURITY DEFINER function.
GRANT EXECUTE ON FUNCTION purge_expired_client_assertions() TO custody_app;

-- Work sessions (migration 012): the trigger that mirrors a door into its session runs as the application account and
-- calls this one function.
GRANT EXECUTE ON FUNCTION work_session_status_for_door(text, text) TO custody_app;

-- Session materialization (migration 014): what was provisioned and which real commit each pushed commit became are records.
-- The application may add them and read them, never change or delete them (a trigger refuses it too).
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE session_view FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE session_commit FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE evidence_requirement FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE evidence_submission FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE contribution_attribution FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE attestation FROM custody_app;
REVOKE DELETE, TRUNCATE ON TABLE attestation_authority FROM custody_app;
REVOKE DELETE, TRUNCATE ON TABLE attestation_submission_grant FROM custody_app;
-- People in a workspace are marked removed, never deleted (migration 022).
REVOKE DELETE, TRUNCATE ON TABLE workspace_member FROM custody_app;
-- A person's project list is replaced as a whole when it is edited (migration 023).
GRANT DELETE ON TABLE project_member TO custody_app;
REVOKE DELETE, TRUNCATE ON TABLE session_observation_grant FROM custody_app;
REVOKE DELETE, TRUNCATE ON TABLE promotion_request FROM custody_app;
REVOKE DELETE, TRUNCATE ON TABLE webhook_endpoint FROM custody_app;
REVOKE DELETE, TRUNCATE ON TABLE webhook_delivery FROM custody_app;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE webhook_attempt FROM custody_app;
-- Used by a CHECK constraint on webhook_endpoint, which is evaluated as the application's account.
GRANT EXECUTE ON FUNCTION webhook_events_valid(text[]) TO custody_app;
GRANT EXECUTE ON FUNCTION webhook_event_matches(text[], text) TO custody_app;

-- The app role must not be able to create objects (for example look-alike functions) in this schema.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Grant sequence permissions for identity/auto-increment columns
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO custody_app;

-- Ensure future tables grant permissions correctly if needed
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO custody_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO custody_app;

-- The migration bookkeeping table is for the admin role only; the app must not edit it.
DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE schema_migrations FROM custody_app;
  END IF;
END
$$;

-- Supabase's built-in REST API is closed to all of the above by server/lockdown.sql, which runs after this file
-- (and inside every migration).

-- Sites (migration 026): taking a custom address off a site, and disconnecting Cloudflare, delete rows.
GRANT DELETE ON TABLE site_domain, cloudflare_connection TO custody_app;
