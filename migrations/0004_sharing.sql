-- Phase B — anonymous folder sharing (fully additive).
--
-- Share tokens: D1 stores only the SHA-256 hash of a 32-byte random token;
-- the raw token is returned exactly once when the link is generated.
-- Folder passwords: salted scrypt hashes (better-auth/crypto), never plain.
-- Visitor grants: opaque random cookie tokens, stored hashed, 7-day expiry,
-- bound to a single share so password changes / revocation can invalidate them.
-- rate_limits: durable D1-backed attempt counters (owner sign-in and share
-- unlock), keyed by HMAC-pseudonymized client IPs.

CREATE TABLE folder_shares (
  id                 TEXT PRIMARY KEY NOT NULL,
  folder_id          TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  owner_id           TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- SHA-256 hex of the raw share token; NULL until issued / after revocation.
  token_hash         TEXT,
  enabled            INTEGER NOT NULL DEFAULT 1,
  -- better-auth/crypto scrypt hash; NULL = anyone with the link may listen.
  password_hash      TEXT,
  password_updated_at INTEGER,
  -- Downloads / ZIP are opt-in per share (off by default).
  allow_downloads    INTEGER NOT NULL DEFAULT 0,
  revoked_at         INTEGER,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

CREATE UNIQUE INDEX folder_shares_folder_idx ON folder_shares(folder_id);
CREATE UNIQUE INDEX folder_shares_token_idx ON folder_shares(token_hash);

CREATE TABLE share_sessions (
  id          TEXT PRIMARY KEY NOT NULL,
  share_id    TEXT NOT NULL REFERENCES folder_shares(id) ON DELETE CASCADE,
  -- SHA-256 hex of the opaque cookie token (raw value never stored).
  token_hash  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  unlocked_at INTEGER
);

CREATE UNIQUE INDEX share_sessions_token_idx ON share_sessions(token_hash);
CREATE INDEX share_sessions_share_idx ON share_sessions(share_id, expires_at);
CREATE INDEX share_sessions_expiry_idx ON share_sessions(expires_at);

CREATE TABLE rate_limits (
  key          TEXT PRIMARY KEY NOT NULL,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);

CREATE INDEX rate_limits_window_idx ON rate_limits(window_start);
