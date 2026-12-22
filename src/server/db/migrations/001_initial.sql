-- Appendix A of BLASON.md, then the technical tables inherited from CENTURION
-- (mcp_policy, import_runs, restore_previews).
CREATE TABLE teams (
  id               TEXT PRIMARY KEY,
  slug             TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  slack_channel_id TEXT,
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  revision         INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
) STRICT;

CREATE TABLE people (
  id            TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  email         TEXT UNIQUE,
  slack_user_id TEXT,
  team_id       TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','left')),
  revision      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  revision    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT;

-- The application that issued the key: GitHub, Stripe, OpenAI...
CREATE TABLE apps (
  id                    TEXT PRIMARY KEY,
  slug                  TEXT NOT NULL UNIQUE,
  label                 TEXT NOT NULL,
  console_url           TEXT,
  default_lifetime_days INTEGER CHECK (default_lifetime_days BETWEEN 1 AND 3650),
  revision              INTEGER NOT NULL DEFAULT 0,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
) STRICT;

CREATE TABLE alert_policies (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL UNIQUE,
  thresholds_json     TEXT NOT NULL CHECK (json_valid(thresholds_json)),
  repeat_expired_days INTEGER NOT NULL DEFAULT 7 CHECK (repeat_expired_days BETWEEN 1 AND 30),
  is_default          INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  revision            INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX alert_policies_one_default ON alert_policies(is_default) WHERE is_default = 1;

CREATE TABLE credentials (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  app_id          TEXT NOT NULL REFERENCES apps(id) ON DELETE RESTRICT,
  team_id         TEXT NOT NULL REFERENCES teams(id) ON DELETE RESTRICT,
  owner_id        TEXT REFERENCES people(id) ON DELETE RESTRICT,
  backup_owner_id TEXT REFERENCES people(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK (kind IN ('api_key','access_token','oauth_client','webhook_secret','service_account','other')),
  environment     TEXT NOT NULL CHECK (environment IN ('production','staging','development','shared')),
  usage_note      TEXT NOT NULL DEFAULT '',
  alert_policy_id TEXT REFERENCES alert_policies(id) ON DELETE RESTRICT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed','deleted')),
  revision        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  CHECK (owner_id IS NULL OR backup_owner_id IS NULL OR owner_id <> backup_owner_id)
) STRICT;
-- A deleted entry frees its name.
CREATE UNIQUE INDEX credentials_live_name
  ON credentials(project_id, app_id, environment, name) WHERE status <> 'deleted';
CREATE INDEX credentials_team ON credentials(team_id, status);

-- One row per real key. Rotating adds a row; it never overwrites dates.
CREATE TABLE credential_versions (
  id               TEXT PRIMARY KEY,
  credential_id    TEXT NOT NULL REFERENCES credentials(id) ON DELETE RESTRICT,
  version_no       INTEGER NOT NULL CHECK (version_no >= 1),
  issued_on        TEXT NOT NULL,
  expires_on       TEXT,
  review_on        TEXT,
  no_expiry_reason TEXT,
  due_set_on       TEXT NOT NULL,
  alert_episode    TEXT NOT NULL,
  vault_url        TEXT,
  key_hint         TEXT CHECK (key_hint IS NULL OR length(key_hint) BETWEEN 2 AND 4),
  state            TEXT NOT NULL CHECK (state IN ('current','superseded','revoked')),
  revoke_by        TEXT,
  revoked_on       TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (credential_id, version_no),
  CHECK (expires_on IS NULL OR expires_on >= issued_on),
  CHECK (revoked_on IS NULL OR revoked_on >= issued_on),
  CHECK ((expires_on IS NULL) = (review_on IS NOT NULL)),
  CHECK ((expires_on IS NULL) = (no_expiry_reason IS NOT NULL)),
  CHECK ((state = 'superseded') = (revoke_by IS NOT NULL AND revoked_on IS NULL)),
  CHECK ((state = 'revoked') = (revoked_on IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX credential_versions_one_current
  ON credential_versions(credential_id) WHERE state = 'current';
CREATE INDEX credential_versions_due ON credential_versions(state, expires_on, review_on, revoke_by);

CREATE TABLE credential_permissions (
  credential_id TEXT NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  permission    TEXT NOT NULL,
  level         TEXT NOT NULL CHECK (level IN ('read','write','admin')),
  PRIMARY KEY (credential_id, permission)
) STRICT;

CREATE TABLE alerts (
  id              TEXT PRIMARY KEY,
  version_id      TEXT NOT NULL REFERENCES credential_versions(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK (kind IN ('expiry','review','revoke')),
  threshold       INTEGER NOT NULL,
  episode         TEXT NOT NULL,
  due_on          TEXT NOT NULL,
  severity        TEXT NOT NULL CHECK (severity IN ('info','warning','critical')),
  state           TEXT NOT NULL CHECK (state IN ('open','acknowledged','resolved')),
  acknowledged_by TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  UNIQUE (version_id, kind, due_on, threshold, episode)
) STRICT;
CREATE INDEX alerts_state ON alerts(state, due_on);

-- secret_env holds the NAME of an environment variable, never its value.
CREATE TABLE connectors (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL CHECK (kind = 'slack'),
  enabled      INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  secret_env   TEXT NOT NULL
               CHECK (secret_env GLOB 'BLASON_SECRET_?*' AND secret_env NOT GLOB '*[^A-Z0-9_]*'),
  target       TEXT,
  team_id      TEXT REFERENCES teams(id) ON DELETE RESTRICT,
  min_severity TEXT NOT NULL DEFAULT 'info' CHECK (min_severity IN ('info','warning','critical')),
  revision     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
) STRICT;

-- Ordered feed, read with ?after=<seq>.
CREATE TABLE events (
  seq        INTEGER PRIMARY KEY AUTOINCREMENT,
  id         TEXT NOT NULL UNIQUE,
  type       TEXT NOT NULL,
  data_json  TEXT NOT NULL CHECK (json_valid(data_json)),
  created_at TEXT NOT NULL
) STRICT;

-- Transactional outbox: written with the alert, sent afterwards.
CREATE TABLE deliveries (
  id              TEXT PRIMARY KEY,
  dedupe_key      TEXT NOT NULL UNIQUE,
  kind            TEXT NOT NULL CHECK (kind IN ('alert','digest','test')),
  alert_id        TEXT REFERENCES alerts(id) ON DELETE RESTRICT,
  connector_id    TEXT NOT NULL REFERENCES connectors(id) ON DELETE RESTRICT,
  target          TEXT NOT NULL,
  message_id      TEXT,
  state           TEXT NOT NULL CHECK (state IN ('pending','sent','dead','cancelled')),
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error_code TEXT,
  sent_at         TEXT,
  created_at      TEXT NOT NULL,
  CHECK ((kind = 'alert') = (alert_id IS NOT NULL))
) STRICT;
CREATE INDEX deliveries_due ON deliveries(state, next_attempt_at);

CREATE TABLE idempotency_keys (
  key           TEXT PRIMARY KEY,
  request_hash  TEXT NOT NULL,
  response_json TEXT NOT NULL,
  expires_at    TEXT NOT NULL
) STRICT;

-- Renewed by every restore: tells API clients that their cursor is void.
CREATE TABLE instance_state (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  feed_id TEXT NOT NULL
) STRICT;

CREATE TABLE alert_settings (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  alert_time     TEXT NOT NULL CHECK (alert_time GLOB '[0-2][0-9]:[0-5][0-9]' AND alert_time < '24:00'),
  timezone       TEXT NOT NULL,
  digest_weekday INTEGER CHECK (digest_weekday BETWEEN 1 AND 7),
  revision       INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE scheduler_state (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  last_tick_on TEXT,
  last_tick_at TEXT
) STRICT;
INSERT INTO scheduler_state (id) VALUES (1);

-- Batched proposals: one approval screen, one decision per line.
CREATE TABLE mcp_proposals (
  id             TEXT PRIMARY KEY,
  tool           TEXT NOT NULL,
  summary        TEXT NOT NULL,
  arguments_hash TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','expired')),
  expires_at     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE mcp_proposal_items (
  proposal_id   TEXT NOT NULL REFERENCES mcp_proposals(id) ON DELETE CASCADE,
  item_no       INTEGER NOT NULL,
  operation     TEXT NOT NULL,
  payload_json  TEXT NOT NULL CHECK (json_valid(payload_json)),
  diff_json     TEXT NOT NULL CHECK (json_valid(diff_json)),
  target_id     TEXT,
  base_revision INTEGER,
  state         TEXT NOT NULL CHECK (state IN ('pending','applied','rejected','stale')),
  result_json   TEXT,
  PRIMARY KEY (proposal_id, item_no)
) STRICT;

-- Same principle as CENTURION: append-only, written in the same transaction.
CREATE TABLE audit_events (
  id            TEXT PRIMARY KEY,
  entity_type   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  credential_id TEXT REFERENCES credentials(id) ON DELETE RESTRICT,
  action        TEXT NOT NULL,
  before_json   TEXT,
  after_json    TEXT,
  source        TEXT NOT NULL CHECK (source IN ('api','mcp','import','system')),
  actor         TEXT NOT NULL,
  at_utc        TEXT NOT NULL
) STRICT;
CREATE INDEX audit_events_scope ON audit_events(credential_id, at_utc, id);

CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_append_only'); END;
CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events
BEGIN SELECT RAISE(ABORT, 'audit_append_only'); END;
CREATE TRIGGER credentials_no_delete BEFORE DELETE ON credentials
BEGIN SELECT RAISE(ABORT, 'credential_delete_forbidden'); END;
CREATE TRIGGER credential_versions_no_delete BEFORE DELETE ON credential_versions
BEGIN SELECT RAISE(ABORT, 'version_delete_forbidden'); END;

-- One switch per permission group of the MCP server; every write is off by default.
CREATE TABLE mcp_policy (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  read_enabled        INTEGER NOT NULL DEFAULT 1 CHECK (read_enabled IN (0,1)),
  exports_enabled     INTEGER NOT NULL DEFAULT 1 CHECK (exports_enabled IN (0,1)),
  directory_enabled   INTEGER NOT NULL DEFAULT 0 CHECK (directory_enabled IN (0,1)),
  credentials_enabled INTEGER NOT NULL DEFAULT 0 CHECK (credentials_enabled IN (0,1)),
  rotation_enabled    INTEGER NOT NULL DEFAULT 0 CHECK (rotation_enabled IN (0,1)),
  alerts_enabled      INTEGER NOT NULL DEFAULT 0 CHECK (alerts_enabled IN (0,1)),
  updated_at          TEXT NOT NULL
) STRICT;
INSERT INTO mcp_policy (id, updated_at) VALUES (1, '2026-01-01T00:00:00.000Z');

-- The uploaded file is never written to disk: only cells that passed the
-- secret detector are kept here, until the import is applied or expires.
CREATE TABLE import_runs (
  id            TEXT PRIMARY KEY,
  filename      TEXT NOT NULL,
  sheets_json   TEXT NOT NULL CHECK (json_valid(sheets_json)),
  acknowledged  INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0,1)),
  mapping_json  TEXT,
  preview_json  TEXT,
  status        TEXT NOT NULL CHECK (status IN ('uploaded','preview','applied','cancelled','expired')),
  expires_at    TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;

CREATE TABLE restore_previews (
  id                 TEXT PRIMARY KEY,
  backup_id          TEXT NOT NULL,
  base_fingerprint   TEXT NOT NULL,
  source_hash_sha256 TEXT NOT NULL,
  engine_epoch       TEXT NOT NULL,
  expires_at         TEXT NOT NULL,
  consumed_at        TEXT,
  created_at         TEXT NOT NULL
) STRICT;
