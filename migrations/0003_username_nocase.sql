-- Phase B prep — case-insensitive username uniqueness (additive schema change
-- to the index created in 0002; no data is modified).
--
-- Better Auth's Username plugin normalizes logins to lowercase, and the
-- bootstrap endpoint lowercases before insert, but the database itself must
-- also refuse case-variant duplicates (e.g. 'Owner' vs 'owner').

DROP INDEX user_username_idx;

CREATE UNIQUE INDEX user_username_idx ON user(username COLLATE NOCASE);
