import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import type { Ctx } from "../context";
import { badRequest, notFound, tooLarge } from "../errors";
import type {
  Breadcrumb,
  FileDTO,
  FolderDTO,
  ListResponse,
  ProjectDTO,
  SearchResponse,
  StorageStats,
  TrashResponse,
} from "../../lib/types";
import {
  fileMetadata,
  files,
  folders,
  projects,
  uploadIntents,
} from "../db/schema";
import { storage, artworkKeyFor } from "./storage";

export const FREE_TIER_STORAGE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GiB
export const DEFAULT_STORAGE_CEILING_BYTES = 8 * 1024 * 1024 * 1024; // 8 GiB
export const WARN_RATIO = 0.75;
const MAX_PATH_DEPTH = 64;
const SEARCH_LIMIT = 100;
const RECENT_LIMIT = 50;

type FileRow = typeof files.$inferSelect;
type FolderRow = typeof folders.$inferSelect;
type ProjectRow = typeof projects.$inferSelect;

// ---------------------------------------------------------------------------
// DTO mappers
// ---------------------------------------------------------------------------

export function toProjectDto(row: ProjectRow): ProjectDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    deletedAt: row.deletedAt?.getTime() ?? null,
  };
}

/**
 * Folder DTO. When the folder has cover art, a short-lived signed URL is
 * attached (`artworkUrl`); a storage hiccup degrades to null because the
 * field is cosmetic — listings must never fail over it. Never persists or
 * returns provider-specific URLs beyond this short-lived signature.
 */
export async function toFolderDto(
  ctx: Ctx,
  row: FolderRow,
  fileCount?: number,
): Promise<FolderDTO> {
  let artworkUrl: string | null = null;
  if (row.artworkKey) {
    try {
      artworkUrl = await storage(ctx.env).createReadUrl(row.artworkKey);
    } catch {
      artworkUrl = null;
    }
  }
  return {
    id: row.id,
    name: row.name,
    projectId: row.projectId,
    parentId: row.parentId,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    deletedAt: row.deletedAt?.getTime() ?? null,
    artworkUrl,
    ...(fileCount !== undefined ? { fileCount } : {}),
  };
}

export function toFileDto(
  row: FileRow,
  durationMs: number | null = null,
): FileDTO {
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    size: row.size,
    mime: row.mime,
    projectId: row.projectId,
    folderId: row.folderId,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
    durationMs,
    deletedAt: row.deletedAt?.getTime() ?? null,
  };
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const INVALID_NAME_CHARS = new Set(["/", "\\", "\u0000"]);

export function validateName(raw: unknown): string {
  if (typeof raw !== "string") throw badRequest("Name is required.");
  const name = raw.trim();
  if (!name) throw badRequest("Name cannot be empty.");
  if (name.length > 255) throw badRequest("Name is too long (max 255).");
  for (const ch of name) {
    if (INVALID_NAME_CHARS.has(ch)) {
      throw badRequest("Name cannot contain slashes or null bytes.");
    }
  }
  if (name === "." || name === "..") throw badRequest("Invalid name.");
  return name;
}

export function storageCeilingBytes(env: {
  STORAGE_CEILING_BYTES?: string;
}): number {
  const raw = env.STORAGE_CEILING_BYTES;
  if (raw) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return DEFAULT_STORAGE_CEILING_BYTES;
}

// ---------------------------------------------------------------------------
// Lookups (always scoped to the owner)
// ---------------------------------------------------------------------------

export async function getProjectRow(
  ctx: Ctx,
  id: string,
  opts: { allowDeleted?: boolean } = {},
): Promise<ProjectRow> {
  const [row] = await ctx.db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.ownerId, ctx.user.id)))
    .limit(1);
  if (!row) throw notFound("Project not found.");
  if (row.deletedAt && !opts.allowDeleted) throw notFound("Project not found.");
  return row;
}

export async function getFolderRow(
  ctx: Ctx,
  id: string,
  opts: { allowDeleted?: boolean } = {},
): Promise<FolderRow> {
  const [row] = await ctx.db
    .select()
    .from(folders)
    .where(and(eq(folders.id, id), eq(folders.ownerId, ctx.user.id)))
    .limit(1);
  if (!row) throw notFound("Folder not found.");
  if (row.deletedAt && !opts.allowDeleted) throw notFound("Folder not found.");
  return row;
}

export async function getFileRow(
  ctx: Ctx,
  id: string,
  opts: { allowDeleted?: boolean } = {},
): Promise<FileRow> {
  const [row] = await ctx.db
    .select()
    .from(files)
    .where(and(eq(files.id, id), eq(files.ownerId, ctx.user.id)))
    .limit(1);
  if (!row) throw notFound("File not found.");
  if (row.deletedAt && !opts.allowDeleted) throw notFound("File not found.");
  return row;
}

/**
 * Validate a target container for creating/moving items.
 * Returns the canonical { projectId, folderId } for the container.
 */
export async function resolveTarget(
  ctx: Ctx,
  projectId: string | null | undefined,
  folderId: string | null | undefined,
): Promise<{ projectId: string | null; folderId: string | null }> {
  if (folderId) {
    const folder = await getFolderRow(ctx, folderId);
    if (projectId && projectId !== folder.projectId) {
      throw badRequest("Folder does not belong to that project.");
    }
    return { projectId: folder.projectId, folderId: folder.id };
  }
  if (projectId) {
    const project = await getProjectRow(ctx, projectId);
    return { projectId: project.id, folderId: null };
  }
  return { projectId: null, folderId: null };
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

/** All folder ids in the subtree rooted at `rootId` (including itself). */
export async function folderSubtreeIds(
  ctx: Ctx,
  rootId: string,
): Promise<string[]> {
  const rows = await ctx.db.all<{ id: string }>(
    sql`WITH RECURSIVE tree(id) AS (
      SELECT id FROM folders WHERE id = ${rootId} AND owner_id = ${ctx.user.id}
      UNION ALL
      SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id
        AND f.owner_id = ${ctx.user.id}
    ) SELECT id FROM tree`,
  );
  return rows.map((r) => r.id);
}

/** True when `candidateId` is `ancestorId` or lives underneath it. */
export async function isUnderFolder(
  ctx: Ctx,
  candidateId: string | null,
  ancestorId: string,
): Promise<boolean> {
  let current: string | null = candidateId;
  let hops = 0;
  while (current) {
    if (current === ancestorId) return true;
    if (++hops > MAX_PATH_DEPTH) return true; // treat pathological chains as cycles
    const rows = await ctx.db.all<{ parent_id: string | null }>(
      sql`SELECT parent_id FROM folders WHERE id = ${current} AND owner_id = ${ctx.user.id}`,
    );
    current = rows[0]?.parent_id ?? null;
  }
  return false;
}

/** Ancestor folders of the given folder, ordered root → folder. */
export async function folderAncestors(
  ctx: Ctx,
  folderId: string,
): Promise<FolderRow[]> {
  const chain: FolderRow[] = [];
  let current: string | null = folderId;
  let hops = 0;
  while (current) {
    const row = await getFolderRow(ctx, current, { allowDeleted: true });
    chain.push(row);
    current = row.parentId;
    if (++hops > MAX_PATH_DEPTH) break;
  }
  chain.reverse();
  return chain;
}

// ---------------------------------------------------------------------------
// Quota
// ---------------------------------------------------------------------------

export interface QuotaUsage {
  activeBytes: number;
  trashedBytes: number;
  pendingBytes: number;
  countedBytes: number;
  pendingUploadCount: number;
  activeFileCount: number;
  trashedFileCount: number;
  ceilingBytes: number;
}

export async function quotaUsage(ctx: Ctx): Promise<QuotaUsage> {
  const now = Date.now();
  const fileRows = await ctx.db
    .select({
      activeBytes: sql<number>`coalesce(sum(CASE WHEN deleted_at IS NULL THEN size ELSE 0 END), 0)`,
      trashedBytes: sql<number>`coalesce(sum(CASE WHEN deleted_at IS NOT NULL THEN size ELSE 0 END), 0)`,
      activeCount: sql<number>`coalesce(sum(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END), 0)`,
      trashedCount: sql<number>`coalesce(sum(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END), 0)`,
    })
    .from(files)
    .where(eq(files.ownerId, ctx.user.id));

  const pendRows = await ctx.db
    .select({
      bytes: sql<number>`coalesce(sum(reserved_bytes), 0)`,
      n: count(),
    })
    .from(uploadIntents)
    .where(
      and(
        eq(uploadIntents.ownerId, ctx.user.id),
        eq(uploadIntents.status, "pending"),
        gt(uploadIntents.expiresAt, new Date(now)),
      ),
    );

  const fileRow = fileRows[0];
  const pendRow = pendRows[0];
  const ceilingBytes = storageCeilingBytes(ctx.env);
  const activeBytes = Number(fileRow?.activeBytes ?? 0);
  const trashedBytes = Number(fileRow?.trashedBytes ?? 0);
  const pendingBytes = Number(pendRow?.bytes ?? 0);
  return {
    activeBytes,
    trashedBytes,
    pendingBytes,
    countedBytes: activeBytes + trashedBytes + pendingBytes,
    pendingUploadCount: Number(pendRow?.n ?? 0),
    activeFileCount: Number(fileRow?.activeCount ?? 0),
    trashedFileCount: Number(fileRow?.trashedCount ?? 0),
    ceilingBytes,
  };
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GiB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MiB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${n} B`;
}

/** Throw 413 when `additionalBytes` would push usage past the ceiling. */
export async function assertQuota(
  ctx: Ctx,
  additionalBytes: number,
): Promise<void> {
  const usage = await quotaUsage(ctx);
  if (usage.countedBytes + additionalBytes > usage.ceilingBytes) {
    throw tooLarge(
      `Storage limit reached (${formatBytes(usage.ceilingBytes)}). Delete files or empty the trash to free space.`,
      "QUOTA_EXCEEDED",
    );
  }
}

// ---------------------------------------------------------------------------
// Listing / search / recent
// ---------------------------------------------------------------------------

async function withFileCounts(
  ctx: Ctx,
  rows: FolderRow[],
): Promise<Map<string, number>> {
  const ids = rows.map((r) => r.id);
  const map = new Map<string, number>();
  if (!ids.length) return map;
  const counted = await ctx.db
    .select({ folderId: files.folderId, n: count() })
    .from(files)
    .where(
      and(
        eq(files.ownerId, ctx.user.id),
        isNull(files.deletedAt),
        inArray(files.folderId, ids),
      ),
    )
    .groupBy(files.folderId);
  for (const row of counted) {
    if (row.folderId) map.set(row.folderId, row.n);
  }
  return map;
}

export async function listContainer(
  ctx: Ctx,
  projectId: string | null,
  folderId: string | null,
): Promise<ListResponse> {
  let project: ProjectRow | null = null;
  let breadcrumbFolder: FolderRow | null = null;

  if (folderId) {
    breadcrumbFolder = await getFolderRow(ctx, folderId);
    if (projectId && projectId !== breadcrumbFolder.projectId) {
      throw badRequest("Folder does not belong to that project.");
    }
    project = breadcrumbFolder.projectId
      ? await getProjectRow(ctx, breadcrumbFolder.projectId)
      : null;
  } else if (projectId) {
    project = await getProjectRow(ctx, projectId);
  }

  const containerFolderId = breadcrumbFolder?.id ?? null;
  const containerProjectId = project?.id ?? null;

  const folderWhere = containerFolderId
    ? and(
        eq(folders.ownerId, ctx.user.id),
        eq(folders.parentId, containerFolderId),
        isNull(folders.deletedAt),
      )
    : containerProjectId
      ? and(
          eq(folders.ownerId, ctx.user.id),
          eq(folders.projectId, containerProjectId),
          isNull(folders.parentId),
          isNull(folders.deletedAt),
        )
      : and(
          eq(folders.ownerId, ctx.user.id),
          isNull(folders.projectId),
          isNull(folders.parentId),
          isNull(folders.deletedAt),
        );

  const fileWhere = containerFolderId
    ? and(
        eq(files.ownerId, ctx.user.id),
        eq(files.folderId, containerFolderId),
        isNull(files.deletedAt),
      )
    : containerProjectId
      ? and(
          eq(files.ownerId, ctx.user.id),
          eq(files.projectId, containerProjectId),
          isNull(files.folderId),
          isNull(files.deletedAt),
        )
      : and(
          eq(files.ownerId, ctx.user.id),
          isNull(files.projectId),
          isNull(files.folderId),
          isNull(files.deletedAt),
        );

  const [folderRows, fileRows] = await Promise.all([
    ctx.db.select().from(folders).where(folderWhere),
    ctx.db
      .select({ file: files, durationMs: fileMetadata.durationMs })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(fileWhere),
  ]);

  const counts = await withFileCounts(ctx, folderRows);
  const breadcrumbs = await buildBreadcrumbs(ctx, project, breadcrumbFolder);

  return {
    project: project ? toProjectDto(project) : null,
    breadcrumbs,
    folders: await Promise.all(
      folderRows.map((r) => toFolderDto(ctx, r, counts.get(r.id) ?? 0)),
    ),
    files: fileRows.map((r) => toFileDto(r.file, r.durationMs)),
  };
}

async function buildBreadcrumbs(
  ctx: Ctx,
  project: ProjectRow | null,
  folder: FolderRow | null,
): Promise<Breadcrumb[]> {
  const crumbs: Breadcrumb[] = [{ type: "root", id: null, name: "Home" }];
  if (project) {
    crumbs.push({ type: "project", id: project.id, name: project.name });
  }
  if (folder) {
    const chain = await folderAncestors(ctx, folder.id);
    for (const row of chain) {
      crumbs.push({ type: "folder", id: row.id, name: row.name });
    }
  }
  return crumbs;
}

/** In-memory index of the owner's folders for cheap path lookups. */
export async function folderIndex(ctx: Ctx): Promise<Map<string, FolderRow>> {
  const rows = await ctx.db
    .select()
    .from(folders)
    .where(eq(folders.ownerId, ctx.user.id));
  return new Map(rows.map((r) => [r.id, r]));
}

export async function projectIndex(ctx: Ctx): Promise<Map<string, ProjectRow>> {
  const rows = await ctx.db
    .select()
    .from(projects)
    .where(eq(projects.ownerId, ctx.user.id));
  return new Map(rows.map((r) => [r.id, r]));
}

/** Human-readable location like "Home / Project / Folder". */
export function pathLabel(
  fIdx: Map<string, FolderRow>,
  pIdx: Map<string, ProjectRow>,
  item: { projectId: string | null; folderId: string | null },
): string {
  const parts: string[] = ["Home"];
  if (item.projectId) {
    const p = pIdx.get(item.projectId);
    parts.push(p?.name ?? "Project");
  }
  if (item.folderId) {
    let current = fIdx.get(item.folderId);
    const chain: string[] = [];
    let hops = 0;
    while (current && hops++ < MAX_PATH_DEPTH) {
      chain.push(current.name);
      current = current.parentId ? fIdx.get(current.parentId) : undefined;
    }
    chain.reverse();
    parts.push(...chain);
  }
  return parts.join(" / ");
}

export async function searchWorkspace(
  ctx: Ctx,
  query: string,
): Promise<SearchResponse & { locations: Record<string, string> }> {
  const q = query.trim();
  if (!q) return { folders: [], files: [], locations: {} };
  const esc = (s: string) =>
    s.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
  const pattern = `%${esc(q)}%`;
  const nameLike = (col: SQLWrapper) =>
    sql`${col} LIKE ${pattern} ESCAPE '\\'`;

  const results = await Promise.all([
    ctx.db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.ownerId, ctx.user.id),
          isNull(folders.deletedAt),
          nameLike(folders.name),
        ),
      )
      .orderBy(asc(folders.name))
      .limit(SEARCH_LIMIT),
    ctx.db
      .select({ file: files, durationMs: fileMetadata.durationMs })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(
        and(
          eq(files.ownerId, ctx.user.id),
          isNull(files.deletedAt),
          or(nameLike(files.name), nameLike(files.title)),
        ),
      )
      .orderBy(asc(files.name))
      .limit(SEARCH_LIMIT),
    folderIndex(ctx),
    projectIndex(ctx),
  ]);
  const folderRows = results[0];
  const fileRows = results[1];
  const fIdx = results[2];
  const pIdx = results[3];

  const locations: Record<string, string> = {};
  for (const row of folderRows) {
    locations[`folder:${row.id}`] = pathLabel(fIdx, pIdx, {
      projectId: row.projectId,
      folderId: row.parentId,
    });
  }
  for (const row of fileRows) {
    locations[`file:${row.file.id}`] = pathLabel(fIdx, pIdx, row.file);
  }

  return {
    folders: await Promise.all(folderRows.map((r) => toFolderDto(ctx, r))),
    files: fileRows.map((r) => toFileDto(r.file, r.durationMs)),
    locations,
  };
}

export async function recentFiles(ctx: Ctx): Promise<{
  files: FileDTO[];
  locations: Record<string, string>;
}> {
  const results = await Promise.all([
    ctx.db
      .select({ file: files, durationMs: fileMetadata.durationMs })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(and(eq(files.ownerId, ctx.user.id), isNull(files.deletedAt)))
      .orderBy(desc(files.updatedAt))
      .limit(RECENT_LIMIT),
    folderIndex(ctx),
    projectIndex(ctx),
  ]);
  const rows = results[0];
  const fIdx = results[1];
  const pIdx = results[2];
  const locations: Record<string, string> = {};
  for (const row of rows) {
    locations[row.file.id] = pathLabel(fIdx, pIdx, row.file);
  }
  return {
    files: rows.map((r) => toFileDto(r.file, r.durationMs)),
    locations,
  };
}

export async function listProjects(ctx: Ctx): Promise<ProjectDTO[]> {
  const rows = await ctx.db
    .select()
    .from(projects)
    .where(and(eq(projects.ownerId, ctx.user.id), isNull(projects.deletedAt)))
    .orderBy(desc(projects.updatedAt));
  if (!rows.length) return [];

  const ids = rows.map((r) => r.id);
  const results = await Promise.all([
    ctx.db
      .select({ projectId: files.projectId, n: count() })
      .from(files)
      .where(
        and(
          eq(files.ownerId, ctx.user.id),
          isNull(files.deletedAt),
          inArray(files.projectId, ids),
        ),
      )
      .groupBy(files.projectId),
    ctx.db
      .select({ projectId: folders.projectId, n: count() })
      .from(folders)
      .where(
        and(
          eq(folders.ownerId, ctx.user.id),
          isNull(folders.deletedAt),
          inArray(folders.projectId, ids),
        ),
      )
      .groupBy(folders.projectId),
  ]);
  const fMap = new Map(results[0].map((r) => [r.projectId, r.n]));
  const dMap = new Map(results[1].map((r) => [r.projectId, r.n]));
  return rows.map((r) => ({
    ...toProjectDto(r),
    fileCount: fMap.get(r.id) ?? 0,
    folderCount: dMap.get(r.id) ?? 0,
  }));
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

export async function touchProject(ctx: Ctx, projectId: string): Promise<void> {
  await ctx.db
    .update(projects)
    .set({ updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.ownerId, ctx.user.id)));
}

export async function touchFolder(ctx: Ctx, folderId: string): Promise<void> {
  await ctx.db
    .update(folders)
    .set({ updatedAt: new Date() })
    .where(and(eq(folders.id, folderId), eq(folders.ownerId, ctx.user.id)));
}

/** Soft-delete a file (moves to trash). */
export async function softDeleteFile(ctx: Ctx, id: string): Promise<void> {
  const row = await getFileRow(ctx, id);
  const now = new Date();
  await ctx.db
    .update(files)
    .set({ deletedAt: now, updatedAt: now })
    .where(eq(files.id, row.id));
}

/** Soft-delete a folder and its whole subtree. */
export async function softDeleteFolder(ctx: Ctx, id: string): Promise<void> {
  const row = await getFolderRow(ctx, id);
  const ids = await folderSubtreeIds(ctx, row.id);
  const now = new Date();
  await ctx.db
    .update(folders)
    .set({ deletedAt: now, updatedAt: now })
    .where(inArray(folders.id, ids));
  await ctx.db
    .update(files)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(files.ownerId, ctx.user.id),
        inArray(files.folderId, ids),
        isNull(files.deletedAt),
      ),
    );
}

async function folderSubtreeIdsForProject(
  ctx: Ctx,
  projectId: string,
): Promise<string[]> {
  const rows = await ctx.db.all<{ id: string }>(
    sql`WITH RECURSIVE tree(id) AS (
      SELECT id FROM folders WHERE project_id = ${projectId} AND owner_id = ${ctx.user.id} AND parent_id IS NULL
      UNION ALL
      SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id AND f.owner_id = ${ctx.user.id}
    ) SELECT id FROM tree`,
  );
  return rows.map((r) => r.id);
}

/** Soft-delete a project and everything inside it. */
export async function softDeleteProject(ctx: Ctx, id: string): Promise<void> {
  const row = await getProjectRow(ctx, id);
  const now = new Date();
  const folderIds = await folderSubtreeIdsForProject(ctx, row.id);
  await ctx.db
    .update(projects)
    .set({ deletedAt: now, updatedAt: now })
    .where(eq(projects.id, row.id));
  if (folderIds.length) {
    await ctx.db
      .update(folders)
      .set({ deletedAt: now, updatedAt: now })
      .where(inArray(folders.id, folderIds));
  }
  await ctx.db
    .update(files)
    .set({ deletedAt: now, updatedAt: now })
    .where(
      and(
        eq(files.ownerId, ctx.user.id),
        eq(files.projectId, row.id),
        isNull(files.deletedAt),
      ),
    );
}

async function restoreAncestorChain(
  ctx: Ctx,
  folder: FolderRow,
): Promise<void> {
  const now = new Date();
  let current = folder.parentId;
  let hops = 0;
  while (current && hops++ < MAX_PATH_DEPTH) {
    const parent = await getFolderRow(ctx, current, { allowDeleted: true });
    if (!parent.deletedAt) break;
    await ctx.db
      .update(folders)
      .set({ deletedAt: null, updatedAt: now })
      .where(eq(folders.id, parent.id));
    current = parent.parentId;
  }
  if (folder.projectId) {
    const project = await getProjectRow(ctx, folder.projectId, {
      allowDeleted: true,
    });
    if (project.deletedAt) {
      await ctx.db
        .update(projects)
        .set({ deletedAt: null, updatedAt: now })
        .where(eq(projects.id, project.id));
    }
  }
}

/** Clear `deleted_at` on a folder subtree (and its ancestor chain). */
export async function restoreFolder(ctx: Ctx, id: string): Promise<void> {
  const row = await getFolderRow(ctx, id, { allowDeleted: true });
  if (!row.deletedAt) return;
  await restoreAncestorChain(ctx, row);
  const ids = await folderSubtreeIds(ctx, row.id);
  const now = new Date();
  await ctx.db
    .update(folders)
    .set({ deletedAt: null, updatedAt: now })
    .where(inArray(folders.id, ids));
  await ctx.db
    .update(files)
    .set({ deletedAt: null, updatedAt: now })
    .where(
      and(
        eq(files.ownerId, ctx.user.id),
        inArray(files.folderId, ids),
        isNotNull(files.deletedAt),
      ),
    );
}

export async function restoreProject(ctx: Ctx, id: string): Promise<void> {
  const row = await getProjectRow(ctx, id, { allowDeleted: true });
  if (!row.deletedAt) return;
  const now = new Date();
  await ctx.db
    .update(projects)
    .set({ deletedAt: null, updatedAt: now })
    .where(eq(projects.id, row.id));
  const folderIds = await folderSubtreeIdsForProject(ctx, row.id);
  if (folderIds.length) {
    await ctx.db
      .update(folders)
      .set({ deletedAt: null, updatedAt: now })
      .where(inArray(folders.id, folderIds));
  }
  await ctx.db
    .update(files)
    .set({ deletedAt: null, updatedAt: now })
    .where(
      and(
        eq(files.ownerId, ctx.user.id),
        eq(files.projectId, row.id),
        isNotNull(files.deletedAt),
      ),
    );
}

export async function restoreFile(ctx: Ctx, id: string): Promise<void> {
  const row = await getFileRow(ctx, id, { allowDeleted: true });
  if (!row.deletedAt) return;
  // Restore the container chain first so the file is visible again.
  if (row.folderId) {
    const folder = await getFolderRow(ctx, row.folderId, {
      allowDeleted: true,
    });
    if (folder.deletedAt) await restoreFolder(ctx, folder.id);
  } else if (row.projectId) {
    const project = await getProjectRow(ctx, row.projectId, {
      allowDeleted: true,
    });
    if (project.deletedAt) await restoreProject(ctx, project.id);
  }
  const now = new Date();
  await ctx.db
    .update(files)
    .set({ deletedAt: null, updatedAt: now })
    .where(eq(files.id, row.id));
}

// ---------------------------------------------------------------------------
// Permanent deletion (rows + R2 objects)
// ---------------------------------------------------------------------------

async function deleteObjects(ctx: Ctx, keys: string[]): Promise<void> {
  if (!keys.length) return;
  await storage(ctx.env).deleteObjects(keys);
}

export async function purgeFile(ctx: Ctx, id: string): Promise<void> {
  const row = await getFileRow(ctx, id, { allowDeleted: true });
  await deleteObjects(ctx, [row.objectKey]);
  await ctx.db.delete(files).where(eq(files.id, row.id));
}

export async function purgeFolder(ctx: Ctx, id: string): Promise<void> {
  const row = await getFolderRow(ctx, id, { allowDeleted: true });
  const ids = await folderSubtreeIds(ctx, row.id);
  const fileRows = await ctx.db
    .select({ objectKey: files.objectKey })
    .from(files)
    .where(and(eq(files.ownerId, ctx.user.id), inArray(files.folderId, ids)));
  // Cover art: one deterministic key per folder — derived rather than read so
  // strays whose artwork_key is already null are cleaned up too.
  const artKeys = ids.map((folderId) => artworkKeyFor(ctx.user.id, folderId));
  await deleteObjects(ctx, [
    ...fileRows.map((r) => r.objectKey),
    ...artKeys,
  ]);
  // Deleting the root cascades to descendant folders and their files.
  await ctx.db.delete(folders).where(eq(folders.id, row.id));
}

export async function purgeProject(ctx: Ctx, id: string): Promise<void> {
  const row = await getProjectRow(ctx, id, { allowDeleted: true });
  const [fileRows, folderRows] = await Promise.all([
    ctx.db
      .select({ objectKey: files.objectKey })
      .from(files)
      .where(and(eq(files.ownerId, ctx.user.id), eq(files.projectId, row.id))),
    ctx.db
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.ownerId, ctx.user.id), eq(folders.projectId, row.id))),
  ]);
  await deleteObjects(ctx, [
    ...fileRows.map((r) => r.objectKey),
    ...folderRows.map((r) => artworkKeyFor(ctx.user.id, r.id)),
  ]);
  await ctx.db.delete(projects).where(eq(projects.id, row.id));
}

// ---------------------------------------------------------------------------
// Trash listing
// ---------------------------------------------------------------------------

export async function listTrash(ctx: Ctx): Promise<TrashResponse> {
  const liveFolderIds = ctx.db
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.ownerId, ctx.user.id), isNull(folders.deletedAt)));

  const [projectRows, folderRows, fileRows] = await Promise.all([
    ctx.db
      .select()
      .from(projects)
      .where(
        and(eq(projects.ownerId, ctx.user.id), isNotNull(projects.deletedAt)),
      )
      .orderBy(desc(projects.deletedAt)),
    ctx.db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.ownerId, ctx.user.id),
          isNotNull(folders.deletedAt),
          or(isNull(folders.parentId), inArray(folders.parentId, liveFolderIds)),
        ),
      )
      .orderBy(desc(folders.deletedAt)),
    ctx.db
      .select({ file: files, durationMs: fileMetadata.durationMs })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(
        and(
          eq(files.ownerId, ctx.user.id),
          isNotNull(files.deletedAt),
          or(isNull(files.folderId), inArray(files.folderId, liveFolderIds)),
        ),
      )
      .orderBy(desc(files.deletedAt)),
  ]);

  return {
    projects: projectRows.map(toProjectDto),
    folders: await Promise.all(folderRows.map((r) => toFolderDto(ctx, r))),
    files: fileRows.map((r) => toFileDto(r.file, r.durationMs)),
  };
}

// ---------------------------------------------------------------------------
// Storage stats
// ---------------------------------------------------------------------------

export async function storageStats(ctx: Ctx): Promise<StorageStats> {
  const usage = await quotaUsage(ctx);
  return {
    activeBytes: usage.activeBytes,
    trashedBytes: usage.trashedBytes,
    pendingBytes: usage.pendingBytes,
    countedBytes: usage.countedBytes,
    ceilingBytes: usage.ceilingBytes,
    remainingBytes: Math.max(0, usage.ceilingBytes - usage.countedBytes),
    warnRatio: WARN_RATIO,
    activeFileCount: usage.activeFileCount,
    trashedFileCount: usage.trashedFileCount,
    pendingUploadCount: usage.pendingUploadCount,
    freeTierLimitBytes: FREE_TIER_STORAGE_BYTES,
    source: "app-estimate",
  };
}

/** Pending upload intents expire after 24h; completed rows are kept 7 days. */
export const INTENT_TTL_MS = 24 * 60 * 60 * 1000;
export const COMPLETED_INTENT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
