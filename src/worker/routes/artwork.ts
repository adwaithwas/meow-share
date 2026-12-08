import { eq } from "drizzle-orm";
import { readBody } from "../context";
import { ApiError, badRequest } from "../errors";
import { folders } from "../db/schema";
import { json, type Handler } from "../router";
import { storage, artworkKeyFor } from "../services/storage";
import { getFolderRow } from "../services/workspace";
import { artworkConfirmSchema, artworkUploadSchema } from "../validate";

/**
 * Folder/playlist cover art — folder-level only, never per track.
 *
 * Upload is direct to the storage provider (browser → presigned PUT); the
 * Worker only issues the presign, verifies the object on confirm, and stores
 * one provider-neutral key on the folder row. The object key is deterministic
 * (`users/<owner>/artwork/<folder>`), so a replace overwrites in place and a
 * remove deletes the single object — there is never a second artwork object
 * to clean up and never a provider URL in the database.
 */
export const ARTWORK_MAX_BYTES = 5 * 1024 * 1024;
const ARTWORK_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

/** GET /api/folders/:id/artwork → short-lived signed URL (or null). */
export const getArtworkHandler: Handler = async (ctx, _request, params) => {
  const row = await getFolderRow(ctx, params.id);
  if (!row.artworkKey) return json({ url: null });
  const url = await storage(ctx.env).createReadUrl(row.artworkKey);
  return json({ url });
};

/**
 * POST /api/folders/:id/artwork → presigned PUT for the browser.
 * The mime must be a static image type; SVG is deliberately excluded.
 */
export const createArtworkUploadHandler: Handler = async (
  ctx,
  request,
  params,
) => {
  const body = await readBody(request, artworkUploadSchema);
  const mime = body.mime.toLowerCase();
  if (!ARTWORK_MIMES.has(mime)) {
    throw badRequest(
      "Unsupported image type. Use JPEG, PNG, WebP or GIF.",
      "ARTWORK_UNSUPPORTED_TYPE",
    );
  }
  const row = await getFolderRow(ctx, params.id);
  const key = artworkKeyFor(ctx.user.id, row.id);
  const uploadUrl = await storage(ctx.env).createUploadUrl(key, mime);
  return json({ uploadUrl, contentType: mime, maxBytes: ARTWORK_MAX_BYTES }, { status: 201 });
};

/**
 * POST /api/folders/:id/artwork/confirm → verify the uploaded object and
 * persist the key. Fails closed: missing object → 404, size mismatch → 409,
 * oversize → 413. No deletes here: the key is deterministic, so a stray
 * object is overwritten by the next successful upload and removed by purge.
 */
export const confirmArtworkHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, artworkConfirmSchema);
  if (body.size > ARTWORK_MAX_BYTES) {
    throw new ApiError(
      413,
      "ARTWORK_TOO_LARGE",
      "Cover art must be 5 MB or smaller.",
    );
  }
  const row = await getFolderRow(ctx, params.id);
  const key = artworkKeyFor(ctx.user.id, row.id);
  const store = storage(ctx.env);
  await store.verifyObject(key, body.size);
  if (row.artworkKey !== key) {
    await ctx.db
      .update(folders)
      .set({ artworkKey: key })
      .where(eq(folders.id, row.id));
  }
  const url = await store.createReadUrl(key);
  return json({ url });
};

/** DELETE /api/folders/:id/artwork → clear the key, best-effort object delete. */
export const deleteArtworkHandler: Handler = async (ctx, _request, params) => {
  const row = await getFolderRow(ctx, params.id);
  if (row.artworkKey) {
    // Clear first so a failed (best-effort) delete never leaves the folder
    // pointing at a half-removed object.
    await ctx.db
      .update(folders)
      .set({ artworkKey: null })
      .where(eq(folders.id, row.id));
    await storage(ctx.env).deleteObject(row.artworkKey);
  }
  return json({ ok: true });
};
