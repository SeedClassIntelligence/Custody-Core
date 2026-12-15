-- ---------------------------------------------------------------------------------------------------------
-- Sites (docs/SITES.md): publishing a project's code to Cloudflare Pages.
--
-- cloudflare_connection: the workspace owner's Cloudflare account id and API token. The token is stored sealed (AES-256-GCM, server/secretBox.ts),
--   never returned by any route, never written to a record; only its last four characters are kept for display.
-- site: one per project: which repository is published, to which Cloudflare Pages project, with which build settings.
-- site_domain: custom addresses attached to the site.
-- ---------------------------------------------------------------------------------------------------------

CREATE TABLE cloudflare_connection (
  creator_id UUID PRIMARY KEY REFERENCES creator (id),
  account_id TEXT NOT NULL CHECK (account_id ~ '^[0-9a-f]{32}$'),
  token_sealed TEXT NOT NULL,
  token_hint TEXT NOT NULL CHECK (length(token_hint) = 4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE site (
  project_id UUID PRIMARY KEY REFERENCES project (id),
  repository_id UUID NOT NULL REFERENCES repository (id),
  pages_project TEXT NOT NULL UNIQUE CHECK (pages_project ~ '^[a-z0-9][a-z0-9-]{0,56}[a-z0-9]$'),
  production_branch TEXT NOT NULL,
  preset TEXT NOT NULL,
  build_command TEXT NOT NULL DEFAULT '',
  output_dir TEXT NOT NULL,
  root_dir TEXT NOT NULL DEFAULT '',
  last_deployment_id TEXT,
  last_deployment_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE site_domain (
  project_id UUID NOT NULL REFERENCES site (project_id),
  hostname TEXT NOT NULL CHECK (length(hostname) <= 253),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, hostname)
);
