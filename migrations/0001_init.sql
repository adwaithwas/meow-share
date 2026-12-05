-- Meow Share — initial schema
-- Applied with: wrangler d1 migrations apply meow-share
--
-- Contains the Better Auth core tables (generated via
-- `npx auth@latest generate --adapter drizzle --dialect sqlite`) plus the
-- application tables. No file binaries are ever stored in D1.

-- ---------------------------------------------------------------------------
-- Better Auth core
-- ---------------------------------------------------------------------------

CREATE TABLE user (
  id            TEXT PRIMARY KEY NOT NULL,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  image         TEXT,
  created_at    INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
  updated_at    INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);

CREATE TABLE session (
  id          TEXT PRIMARY KEY NOT NULL,
  expires_at  INTEGER NOT NULL,
  token       TEXT NOT NULL UNIQUE,
  created_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
  updated_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
  ip_address  TEXT,
  user_agent  TEXT,
  user_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
);

CREATE INDEX session_userId_idx ON session(user_id);

CREATE TABLE account (
  id                     TEXT PRIMARY KEY NOT NULL,
  account_id             TEXT NOT NULL,
  provider_id            TEXT NOT NULL,
  user_id                TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  access_token           TEXT,
  refresh_token          TEXT,
  id_token               TEXT,
  access_token_expires_at INTEGER,
  refresh_token_expires_at INTEGER,
  scope                  TEXT,
  password               TEXT,
  created_at             INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
  updated_at             INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);

CREATE INDEX account_userId_idx ON account(user_id);

CREATE TABLE verification (
  id          TEXT PRIMARY KEY NOT NULL,
  identifier  TEXT NOT NULL,
  value       TEXT NOT NULL,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000),
  updated_at  INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
);

CREATE INDEX verification_identifier_idx ON verification(identifier);

-- ---------------------------------------------------------------------------
-- Application: projects
-- ---------------------------------------------------------------------------

CREATE TABLE projects (
  id          TEXT PRIMARY KEY NOT NULL,
  owner_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  description TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);

CREATE INDEX projects_owner_deleted_idx ON projects(owner_id, deleted_at);
CREATE INDEX projects_updated_idx ON projects(owner_id, updated_at);

-- ---------------------------------------------------------------------------
-- Application: folders (nested, soft-deletable)
-- ---------------------------------------------------------------------------

CREATE TABLE folders (
  id         TEXT PRIMARY KEY NOT NULL,
  owner_id   TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  parent_id  TEXT REFERENCES folders(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX folders_container_idx ON folders(owner_id, project_id, parent_id, deleted_at);
CREATE INDEX folders_updated_idx ON folders(owner_id, updated_at);

-- ---------------------------------------------------------------------------
-- Application: files (metadata only — binaries live in R2)
-- ---------------------------------------------------------------------------

CREATE TABLE files (
  id         TEXT PRIMARY KEY NOT NULL,
  owner_id   TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  upload_id  TEXT,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  folder_id  TEXT REFERENCES folders(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  title      TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  size       INTEGER NOT NULL,
  mime       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE UNIQUE INDEX files_upload_id_idx ON files(upload_id);
CREATE INDEX files_container_idx ON files(owner_id, project_id, folder_id, deleted_at);
CREATE INDEX files_updated_idx ON files(owner_id, updated_at);
CREATE INDEX files_name_idx ON files(owner_id, name);
CREATE INDEX files_deleted_idx ON files(owner_id, deleted_at);

-- ---------------------------------------------------------------------------
-- Application: per-file metadata (audio duration, etc.)
-- ---------------------------------------------------------------------------

CREATE TABLE file_metadata (
  file_id     TEXT PRIMARY KEY NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  duration_ms INTEGER,
  extra_json  TEXT
);

-- ---------------------------------------------------------------------------
-- Application: persistent upload intents (quota reservation + idempotency)
-- ---------------------------------------------------------------------------

CREATE TABLE upload_intents (
  id             TEXT PRIMARY KEY NOT NULL,
  owner_id       TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  object_key     TEXT NOT NULL,
  file_name      TEXT NOT NULL,
  mime           TEXT NOT NULL,
  expected_size  INTEGER NOT NULL,
  reserved_bytes INTEGER NOT NULL,
  project_id     TEXT,
  folder_id      TEXT,
  mode           TEXT NOT NULL CHECK (mode IN ('single','multipart')),
  multipart_id   TEXT,
  status         TEXT NOT NULL CHECK (status IN ('pending','completed','aborted')),
  file_id        TEXT,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL,
  completed_at   INTEGER
);

CREATE INDEX upload_intents_owner_status_idx ON upload_intents(owner_id, status, expires_at);
CREATE INDEX upload_intents_expiry_idx ON upload_intents(status, expires_at);
