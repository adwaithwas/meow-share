import { eq } from "drizzle-orm";
import { readBody } from "../context";
import { badRequest } from "../errors";
import { files } from "../db/schema";
import { json, type Handler } from "../router";
import {
  getFileRow,
  listContainer,
  listTrash,
  recentFiles,
  resolveTarget,
  restoreFile,
  restoreFolder,
  restoreProject,
  purgeFile,
  purgeFolder,
  purgeProject,
  searchWorkspace,
  softDeleteFile,
  storageStats,
  toFileDto,
  touchFolder,
  touchProject,
  validateName,
} from "../services/workspace";
import { restoreSchema, updateFileSchema } from "../validate";

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export const updateFileHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, updateFileSchema);
  const row = await getFileRow(ctx, params.id);
  const updates: Partial<typeof files.$inferInsert> = {
    updatedAt: new Date(),
  };

  if (body.name !== undefined) {
    const name = validateName(body.name);
    updates.name = name;
    // Keep the title in sync while it still mirrors the file name.
    if (row.title === row.name) updates.title = name;
  }
  if (body.title !== undefined) {
    const title = body.title.trim();
    if (!title) throw badRequest("Title cannot be empty.");
    updates.title = title.slice(0, 255);
  }

  const wantsMove =
    body.projectId !== undefined || body.folderId !== undefined;
  if (wantsMove) {
    const target = await resolveTarget(
      ctx,
      body.projectId ?? null,
      body.folderId ?? null,
    );
    updates.projectId = target.projectId;
    updates.folderId = target.folderId;
  }

  const [updated] = await ctx.db
    .update(files)
    .set(updates)
    .where(eq(files.id, row.id))
    .returning();

  if (wantsMove) {
    if (row.folderId) await touchFolder(ctx, row.folderId);
    if (row.projectId) await touchProject(ctx, row.projectId);
    if (updated.folderId) await touchFolder(ctx, updated.folderId);
    if (updated.projectId) await touchProject(ctx, updated.projectId);
  }

  return json({ file: toFileDto(updated) });
};

export const deleteFileHandler: Handler = async (ctx, _request, params) => {
  await softDeleteFile(ctx, params.id);
  return json({ ok: true });
};

// ---------------------------------------------------------------------------
// Listing / search / recent
// ---------------------------------------------------------------------------

export const listHandler: Handler = async (ctx, request) => {
  const sp = new URL(request.url).searchParams;
  const projectId = sp.get("projectId") || null;
  const folderId = sp.get("folderId") || null;
  return json(await listContainer(ctx, projectId, folderId));
};

export const searchHandler: Handler = async (ctx, request) => {
  const sp = new URL(request.url).searchParams;
  const q = sp.get("q") ?? "";
  return json(await searchWorkspace(ctx, q));
};

export const recentHandler: Handler = async (ctx) => {
  return json(await recentFiles(ctx));
};

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------

export const trashHandler: Handler = async (ctx) => {
  return json(await listTrash(ctx));
};

export const restoreHandler: Handler = async (ctx, request) => {
  const body = await readBody(request, restoreSchema);
  if (body.type === "file") await restoreFile(ctx, body.id);
  else if (body.type === "folder") await restoreFolder(ctx, body.id);
  else await restoreProject(ctx, body.id);
  return json({ ok: true });
};

export const purgeHandler: Handler = async (ctx, _request, params) => {
  const { type, id } = params;
  if (type === "file") await purgeFile(ctx, id);
  else if (type === "folder") await purgeFolder(ctx, id);
  else if (type === "project") await purgeProject(ctx, id);
  else throw badRequest("Unknown trash type.");
  return json({ ok: true });
};

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export const storageHandler: Handler = async (ctx) => {
  return json(await storageStats(ctx));
};
