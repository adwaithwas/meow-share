-- Folder/playlist cover art: exactly one stable object key per folder.
--
-- NULL = no artwork. The object lives at users/<owner_id>/artwork/<folder_id>
-- in whichever storage provider STORAGE_PROVIDER selects; only the
-- provider-neutral key is persisted here (never a provider URL). Artwork is
-- folder-level only — tracks/files keep no artwork columns.
ALTER TABLE folders ADD COLUMN artwork_key TEXT;
