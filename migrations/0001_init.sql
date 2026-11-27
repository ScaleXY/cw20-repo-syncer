CREATE TABLE organizations (
  id TEXT PRIMARY KEY NOT NULL,
  login TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  avatar_url TEXT,
  account_type TEXT NOT NULL CHECK (account_type IN ('Organization', 'User')),
  token_ciphertext TEXT NOT NULL,
  token_hint TEXT NOT NULL,
  token_status TEXT NOT NULL CHECK (token_status IN ('ok', 'invalid', 'unknown')),
  token_expires_at TEXT,
  token_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sources (
  id TEXT PRIMARY KEY NOT NULL,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  owner TEXT NOT NULL COLLATE NOCASE,
  repo TEXT NOT NULL COLLATE NOCASE,
  default_branch TEXT NOT NULL,
  hook_token TEXT NOT NULL UNIQUE,
  webhook_secret_ciphertext TEXT NOT NULL,
  pending_webhook_secret_ciphertext TEXT,
  github_hook_id INTEGER,
  hook_operation TEXT,
  hook_operation_until TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  last_delivery_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner, repo)
);

CREATE INDEX sources_organization ON sources(organization_id);

CREATE TABLE sinks (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  organization_id TEXT NOT NULL REFERENCES organizations(id),
  owner TEXT NOT NULL COLLATE NOCASE,
  repo TEXT NOT NULL COLLATE NOCASE,
  branches TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(branches) AND json_type(branches) = 'array'),
  sync_on_push INTEGER NOT NULL DEFAULT 1 CHECK (sync_on_push IN (0, 1)),
  mirror_releases INTEGER NOT NULL DEFAULT 1 CHECK (mirror_releases IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (owner, repo)
);

CREATE INDEX sinks_source ON sinks(source_id);
CREATE INDEX sinks_organization ON sinks(organization_id);

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  github_delivery_id TEXT UNIQUE,
  event TEXT NOT NULL,
  action TEXT,
  ref TEXT,
  sha TEXT,
  tag TEXT,
  actor TEXT,
  summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ignored', 'dispatched')),
  ignored_reason TEXT,
  received_at TEXT NOT NULL
);

CREATE INDEX deliveries_received ON deliveries(received_at DESC, id DESC);
CREATE INDEX deliveries_source_received ON deliveries(source_id, received_at DESC, id DESC);

CREATE TABLE jobs (
  id TEXT PRIMARY KEY NOT NULL,
  delivery_id TEXT NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  sink_id TEXT NOT NULL REFERENCES sinks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('sync', 'release')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'skipped')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  branch TEXT,
  tag TEXT,
  sha TEXT,
  params TEXT CHECK (params IS NULL OR json_valid(params)),
  message TEXT,
  dispatch_pending INTEGER NOT NULL DEFAULT 1 CHECK (dispatch_pending IN (0, 1)),
  dispatch_claim TEXT,
  dispatch_lease_until TEXT,
  run_token TEXT,
  run_message_id TEXT,
  run_lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX jobs_delivery ON jobs(delivery_id);
CREATE INDEX jobs_sink_created ON jobs(sink_id, created_at DESC, id DESC);
CREATE INDEX jobs_status_created ON jobs(status, created_at DESC);
CREATE INDEX jobs_created ON jobs(created_at DESC);
CREATE INDEX jobs_pending_dispatch ON jobs(created_at, id) WHERE dispatch_pending = 1;
