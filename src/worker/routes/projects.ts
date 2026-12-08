import { and, eq, inArray } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { readBody } from "../context";
import { badRequest } from "../errors";
import { files, folders, folderShares, projects } from "../db/schema";
import { json, type Handler } from "../router";
import { randomToken, sha256Hex } from "../services/tokens";
import { encryptShareToken } from "../services/shareCrypto";
import {
  folderSubtreeIds,
  getFolderRow,
  getProjectRow,
  isUnderFolder,
  listProjects,
  resolveTarget,
  softDeleteFolder,
  softDeleteProject,
  toFolderDto,
  toProjectDto,
  touchFolder,
  touchProject,
  validateName,
} from "../services/workspace";
import {
  createFolderSchema,
  createProjectSchema,
  updateFolderSchema,
  updateProjectSchema,
} from "../validate";

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export const listProjectsHandler: Handler = async (ctx) => {
  return json({ projects: await listProjects(ctx) });
};

export const createProjectHandler: Handler = async (ctx, request) => {
  const body = await readBody(request, createProjectSchema);
  const name = validateName(body.name);
  const now = new Date();
  const id = crypto.randomUUID();
  await ctx.db.insert(projects).values({
    id,
    ownerId: ctx.user.id,
    name,
    description: body.description?.trim() || null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  const [row] = await ctx.db
    .select()
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);
  return json({ project: toProjectDto(row) }, { status: 201 });
};

export const updateProjectHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, updateProjectSchema);
  const row = await getProjectRow(ctx, params.id);
  const updates: Partial<typeof projects.$inferInsert> = {
    updatedAt: new Date(),
  };
  if (body.name !== undefined) updates.name = validateName(body.name);
  if (body.description !== undefined) {
    updates.description = body.description?.trim() || null;
  }
  const [updated] = await ctx.db
    .update(projects)
    .set(updates)
    .where(eq(projects.id, row.id))
    .returning();
  return json({ project: toProjectDto(updated) });
};

export const deleteProjectHandler: Handler = async (ctx, _request, params) => {
  await softDeleteProject(ctx, params.id);
  return json({ ok: true });
};

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export const createFolderHandler: Handler = async (ctx, request) => {
  const body = await readBody(request, createFolderSchema);
  const name = validateName(body.name);
  const target = await resolveTarget(
    ctx,
    body.projectId ?? null,
    body.folderId ?? null,
  );
  const now = new Date();
  const id = crypto.randomUUID();
  await ctx.db.insert(folders).values({
    id,
    ownerId: ctx.user.id,
    projectId: target.projectId,
    parentId: target.folderId,
    name,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  if (target.projectId) await touchProject(ctx, target.projectId);
  const [row] = await ctx.db
    .select()
    .from(folders)
    .where(eq(folders.id, id))
    .limit(1);

  // Optional share configuration at creation time (password-protected or
  // open link). The raw token is returned exactly once, here.
  let share: Record<string, unknown> | null = null;
  if (body.share) {
    const wantsEnabled = body.share.enabled !== false;
    const raw = wantsEnabled ? randomToken() : null;
    const now2 = new Date();
    await ctx.db.insert(folderShares).values({
      id: crypto.randomUUID(),
      folderId: id,
      ownerId: ctx.user.id,
      tokenHash: raw ? await sha256Hex(raw) : null,
      tokenEncrypted: raw ? await encryptShareToken(ctx.env, raw) : null,
      enabled: wantsEnabled,
      passwordHash: body.share.password
        ? await hashPassword(body.share.password)
        : null,
      passwordUpdatedAt: body.share.password ? now2 : null,
      allowDownloads: body.share.allowDownloads ?? false,
      createdAt: now2,
      updatedAt: now2,
    });
    const [created] = await ctx.db
      .select()
      .from(folderShares)
      .where(eq(folderShares.folderId, id))
      .limit(1);
    if (created) {
      share = {
        enabled: created.enabled,
        active: Boolean(created.tokenHash && created.enabled && !created.revokedAt),
        hasToken: Boolean(created.tokenHash),
        hasPassword: Boolean(created.passwordHash),
        allowDownloads: created.allowDownloads,
        revoked: Boolean(created.revokedAt),
        updatedAt: created.updatedAt.getTime(),
      };
      if (raw) {
        share.token = raw;
        share.url = `${ctx.env.BETTER_AUTH_URL.replace(/\/+$/, "")}/s/${raw}`;
      }
    }
  }

  const payload: Record<string, unknown> = {
    folder: await toFolderDto(ctx, row, 0),
  };
  if (share) payload.share = share;
  return json(payload, { status: 201 });
};

export const updateFolderHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, updateFolderSchema);
  const row = await getFolderRow(ctx, params.id);
  const now = new Date();
  const updates: Partial<typeof folders.$inferInsert> = { updatedAt: now };
  const oldProjectId = row.projectId;
  const oldParentId = row.parentId;

  if (body.name !== undefined) updates.name = validateName(body.name);

  const wantsMove = body.projectId !== undefined || body.folderId !== undefined;
  if (!wantsMove) {
    const [updated] = await ctx.db
      .update(folders)
      .set(updates)
      .where(eq(folders.id, row.id))
      .returning();
    return json({ folder: await toFolderDto(ctx, updated) });
  }

  const newParentId = body.folderId ?? null;
  const newProjectId = body.projectId ?? null;
  let targetProjectId: string | null;
  let targetParentId: string | null;

  if (newParentId) {
    const parent = await getFolderRow(ctx, newParentId);
    targetParentId = parent.id;
    targetProjectId = parent.projectId;
    if (newProjectId && newProjectId !== targetProjectId) {
      throw badRequest("Folder does not belong to that project.");
    }
  } else {
    targetParentId = null;
    if (newProjectId) {
      const project = await getProjectRow(ctx, newProjectId);
      targetProjectId = project.id;
    } else {
      targetProjectId = null;
    }
  }

  if (targetParentId) {
    if (targetParentId === row.id) {
      throw badRequest("Cannot move a folder into itself.");
    }
    if (await isUnderFolder(ctx, targetParentId, row.id)) {
      throw badRequest("Cannot move a folder into its own descendant.");
    }
  }

  updates.parentId = targetParentId;
  updates.projectId = targetProjectId;

  const [updated] = await ctx.db
    .update(folders)
    .set(updates)
    .where(eq(folders.id, row.id))
    .returning();

  // Propagate the new project through the whole subtree (denormalized column).
  const subtreeIds = await folderSubtreeIds(ctx, row.id);
  if (subtreeIds.length) {
    await ctx.db
      .update(folders)
      .set({ projectId: targetProjectId })
      .where(
        and(eq(folders.ownerId, ctx.user.id), inArray(folders.id, subtreeIds)),
      );
    await ctx.db
      .update(files)
      .set({ projectId: targetProjectId })
      .where(
        and(
          eq(files.ownerId, ctx.user.id),
          inArray(files.folderId, subtreeIds),
        ),
      );
  }

  if (oldProjectId && oldProjectId !== targetProjectId) {
    await touchProject(ctx, oldProjectId);
  }
  if (targetProjectId && targetProjectId !== oldProjectId) {
    await touchProject(ctx, targetProjectId);
  }
  if (oldParentId !== targetParentId) {
    if (targetParentId) await touchFolder(ctx, targetParentId);
    if (oldParentId) await touchFolder(ctx, oldParentId);
  }
  return json({ folder: await toFolderDto(ctx, updated) });
};

export const deleteFolderHandler: Handler = async (ctx, _request, params) => {
  await softDeleteFolder(ctx, params.id);
  return json({ ok: true });
};
