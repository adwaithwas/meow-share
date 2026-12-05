-- Phase A — username login for the single owner account (additive only).
--
-- Better Auth's Username plugin stores a normalized login name on the user
-- row. The internal email column stays required by Better Auth but is no
-- longer used for signing in and is never exposed on public/visitor APIs.
-- Nullable so existing rows can be backfilled safely; the unique index
-- tolerates multiple NULLs in SQLite.

ALTER TABLE user ADD COLUMN username TEXT;

CREATE UNIQUE INDEX user_username_idx ON user(username);
