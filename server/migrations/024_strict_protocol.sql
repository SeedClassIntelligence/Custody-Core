-- ---------------------------------------------------------------------------------------------------------
-- "Strict protocol" for a project (docs/STRICT_PROTOCOL.md; design: docs/design/FORGE_STRICT_PROTOCOL.md).
-- One switch per project, off by default. While it is on, the protocol's own files are off limits to automated sessions: they are added to every
-- session's prohibited paths (at request time, and again whenever the session's rules are read, so it also reaches sessions requested earlier).
-- ---------------------------------------------------------------------------------------------------------

ALTER TABLE project ADD COLUMN strict_protocol BOOLEAN NOT NULL DEFAULT false;
