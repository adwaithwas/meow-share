import { and, eq, inArray, isNull } from "drizzle-orm";
import { readBody, type Ctx } from "../context";
import { badRequest, conflict, notFound } from "../errors";
import { fileMetadata, files, folders, projects, uploadIntents } from "../db/schema";
import { json, type Handler } from "../router";
import {
  assertQuota,
  folderIndex,
  folderSubtreeIds,
  getFileRow,
  resolveTarget,
  toFileDto,
  touchFolder,
  touchProject,
  validateName,
  INTENT_TTL_MS,
} from "../services/workspace";
import {
  GET_EXPIRY_SECONDS,
  MULTIPART_THRESHOLD,
  PART_SIZE,
  R2Service,
  headObject,
  type PresignedPart,
} from "../services/r2";
import {
  authorizeDownloadsSchema,
  completeSchema,
  intentSchema,
  partsSchema,
} from "../validate";
import type {
  AuthorizeDownloadsResponse,
  AuthorizedDownload,
  UploadIntentResponse,
} from "../../lib/types";

type IntentRow = typeof uploadIntents.$inferSelect;

function objectKeyFor(userId: string, uploadId: string, name: string): string {
  const ext = fileExtensionFor(name);
  return `users/${userId}/${uploadId}${ext}`;
}

function fileExtensionFor(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  const ext = name.slice(dot + 1).toLowerCase();
  if (ext.length > 10 || !/^[a-z0-9]+$/.test(ext)) return "";
  return `.${ext}`;
}

async function getIntentRow(
  ctx: Ctx,
  id: string,
  opts: { allowCompleted?: boolean; allowAborted?: boolean } = {},
): Promise<IntentRow> {
  const [row] = await ctx.db
    .select()
    .from(uploadIntents)
    .where(
      and(eq(uploadIntents.id, id), eq(uploadIntents.ownerId, ctx.user.id)),
    )
    .limit(1);
  if (!row) throw notFound("Upload intent not found.");
  if (row.status === "aborted" && !opts.allowAborted) {
    throw conflict("Upload was aborted; start a new upload.", "UPLOAD_ABORTED");
  }
  if (row.status === "completed" && !opts.allowCompleted) {
    throw conflict("Upload was already completed.", "UPLOAD_ALREADY_COMPLETED");
  }
  return row;
}

async function intentResponse(
  ctx: Ctx,
  row: IntentRow,
): Promise<UploadIntentResponse> {
  const r2 = new R2Service(ctx.env);
  const partCount = Math.max(1, Math.ceil(row.expectedSize / PART_SIZE));
  const base = {
    uploadId: row.id,
    mode: row.mode,
    objectKey: row.objectKey,
    contentType: row.mime,
    partSize: PART_SIZE,
    partCount,
  };
  if (row.mode === "single") {
    return {
      ...base,
      putUrl: await r2.presignPut(row.objectKey, row.mime),
    };
  }
  return {
    ...base,
    multipartId: row.multipartId ?? undefined,
  };
}

/** Best-effort cleanup of R2 state for an intent, then mark it aborted. */
async function abortIntentInternal(
  ctx: Ctx,
  row: IntentRow,
): Promise<void> {
  if (row.mode === "multipart" && row.multipartId) {
    try {
      const r2 = new R2Service(ctx.env);
      await r2.abortMultipart(row.objectKey, row.multipartId);
    } catch (err) {
      console.error("Intent cleanup failed:", err);
    }
  } else if (row.mode === "single") {
    // Browser PUTs go to real R2 (presigned), the binding is a separate
    // store in local dev — clear both, best-effort each.
    try {
      const r2 = new R2Service(ctx.env);
      await r2.deleteObject(row.objectKey);
    } catch (err) {
      console.error("Intent cleanup S3 delete failed:", err);
    }
    try {
      await ctx.env.BUCKET.delete(row.objectKey);
    } catch (err) {
      console.error("Intent cleanup binding delete failed:", err);
    }
  }
  await ctx.db
    .update(uploadIntents)
    .set({ status: "aborted", completedAt: new Date() })
    .where(eq(uploadIntents.id, row.id));
}

// ---------------------------------------------------------------------------
// Upload intent
// ---------------------------------------------------------------------------

export const createIntentHandler: Handler = async (ctx, request) => {
  const body = await readBody(request, intentSchema);
  const name = validateName(body.name);
  const size = body.size;
  const mime = (body.mime ?? "application/octet-stream").slice(0, 255);
  const target = await resolveTarget(
    ctx,
    body.projectId ?? null,
    body.folderId ?? null,
  );

  // Idempotent re-issue: the same uploadId returns fresh signed urls while
  // the intent is still pending and unexpired.
  const [existing] = await ctx.db
    .select()
    .from(uploadIntents)
    .where(
      and(
        eq(uploadIntents.id, body.uploadId),
        eq(uploadIntents.ownerId, ctx.user.id),
      ),
    )
    .limit(1);

  if (existing) {
    if (existing.status === "completed") {
      throw conflict("Upload already completed.", "UPLOAD_ALREADY_COMPLETED");
    }
    if (existing.status === "pending" && existing.expiresAt.getTime() > Date.now()) {
      if (
        existing.expectedSize !== size ||
        existing.fileName !== name ||
        existing.projectId !== target.projectId ||
        existing.folderId !== target.folderId
      ) {
        throw conflict(
          "uploadId was reused with different parameters.",
          "UPLOAD_ID_REUSE",
        );
      }
      return json(await intentResponse(ctx, existing));
    }
    if (existing.status === "aborted") {
      throw conflict(
        "Upload was aborted; start a new upload.",
        "UPLOAD_ABORTED",
      );
    }
    // Expired pending intent: clean up and re-issue fresh values.
    await abortIntentInternal(ctx, existing);
    await ctx.db
      .delete(uploadIntents)
      .where(eq(uploadIntents.id, existing.id));
  }

  // Reserve quota before any bytes are written.
  await assertQuota(ctx, size);

  const objectKey = objectKeyFor(ctx.user.id, body.uploadId, name);
  const mode = size > MULTIPART_THRESHOLD ? "multipart" : "single";
  const r2 = new R2Service(ctx.env);
  let multipartId: string | null = null;
  if (mode === "multipart") {
    multipartId = await r2.createMultipart(objectKey, mime);
  }

  const now = Date.now();
  const row: IntentRow = {
    id: body.uploadId,
    ownerId: ctx.user.id,
    objectKey,
    fileName: name,
    mime,
    expectedSize: size,
    reservedBytes: size,
    projectId: target.projectId,
    folderId: target.folderId,
    mode,
    multipartId,
    status: "pending",
    fileId: null,
    createdAt: new Date(now),
    expiresAt: new Date(now + INTENT_TTL_MS),
    completedAt: null,
  };
  await ctx.db.insert(uploadIntents).values(row);
  return json(await intentResponse(ctx, row), { status: 201 });
};

// ---------------------------------------------------------------------------
// Multipart part urls
// ---------------------------------------------------------------------------

export const partsHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, partsSchema);
  const intent = await getIntentRow(ctx, params.id);
  if (intent.mode !== "multipart" || !intent.multipartId) {
    throw badRequest("This upload is not multipart.");
  }
  if (intent.expiresAt.getTime() <= Date.now()) {
    throw conflict("Upload expired; start a new upload.", "UPLOAD_EXPIRED");
  }
  const r2 = new R2Service(ctx.env);
  const urls: Record<number, string> = {};
  for (const partNumber of body.partNumbers) {
    if (partNumber in urls) continue;
    urls[partNumber] = await r2.presignPart(
      intent.objectKey,
      intent.multipartId,
      partNumber,
      intent.mime,
    );
  }
  return json({ urls });
};

// ---------------------------------------------------------------------------
// Complete / abort
// ---------------------------------------------------------------------------

export const completeHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, completeSchema);
  const intent = await getIntentRow(ctx, params.id, { allowCompleted: true });

  if (intent.status === "completed") {
    // Idempotent retry: return the file created by the first completion.
    const [existingFile] = await ctx.db
      .select({
        file: files,
        durationMs: fileMetadata.durationMs,
      })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(eq(files.uploadId, intent.id))
      .limit(1);
    if (!existingFile) {
      throw conflict("Upload state inconsistent.", "UPLOAD_STATE");
    }
    return json({
      file: toFileDto(existingFile.file, existingFile.durationMs),
      idempotent: true,
    });
  }

  if (intent.expiresAt.getTime() <= Date.now()) {
    await abortIntentInternal(ctx, intent);
    throw conflict("Upload expired; start a new upload.", "UPLOAD_EXPIRED");
  }

  // The target container must still be live at completion time.
  const target = await resolveTarget(ctx, intent.projectId, intent.folderId);

  if (intent.mode === "single") {
    await headObject(ctx.env, intent.objectKey, intent.expectedSize);
  } else {
    if (!intent.multipartId) {
      throw conflict("Upload state inconsistent.", "UPLOAD_STATE");
    }
    if (!body.parts?.length) {
      throw badRequest("parts are required to complete a multipart upload.");
    }
    const partList: PresignedPart[] = body.parts.map((p) => ({
      partNumber: p.partNumber,
      etag: p.etag,
    }));
    const r2 = new R2Service(ctx.env);
    await r2.completeMultipart(intent.objectKey, intent.multipartId, partList);
    await headObject(ctx.env, intent.objectKey, intent.expectedSize);
  }

  // The unique upload_id index makes this race-safe under retries.
  const [alreadyThere] = await ctx.db
    .select({ id: files.id })
    .from(files)
    .where(eq(files.uploadId, intent.id))
    .limit(1);
  if (alreadyThere) {
    await ctx.db
      .update(uploadIntents)
      .set({ status: "completed", fileId: alreadyThere.id, completedAt: new Date() })
      .where(eq(uploadIntents.id, intent.id));
    const [fileRow] = await ctx.db
      .select({ file: files, durationMs: fileMetadata.durationMs })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(eq(files.id, alreadyThere.id))
      .limit(1);
    return json({
      file: toFileDto(fileRow.file, fileRow.durationMs),
      idempotent: true,
    });
  }

  const now = new Date();
  const fileId = crypto.randomUUID();
  await ctx.db.insert(files).values({
    id: fileId,
    ownerId: ctx.user.id,
    uploadId: intent.id,
    projectId: target.projectId,
    folderId: target.folderId,
    name: intent.fileName,
    title: intent.fileName,
    objectKey: intent.objectKey,
    size: intent.expectedSize,
    mime: intent.mime,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
  if (body.durationMs) {
    await ctx.db
      .insert(fileMetadata)
      .values({ fileId, durationMs: body.durationMs })
      .onConflictDoNothing();
  }
  await ctx.db
    .update(uploadIntents)
    .set({ status: "completed", fileId, completedAt: now })
    .where(eq(uploadIntents.id, intent.id));
  if (target.folderId) await touchFolder(ctx, target.folderId);
  if (target.projectId) await touchProject(ctx, target.projectId);

  const [fileRow] = await ctx.db
    .select({ file: files, durationMs: fileMetadata.durationMs })
    .from(files)
    .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
    .where(eq(files.id, fileId))
    .limit(1);
  return json(
    { file: toFileDto(fileRow.file, fileRow.durationMs), idempotent: false },
    { status: 201 },
  );
};

export const abortHandler: Handler = async (ctx, _request, params) => {
  const intent = await getIntentRow(ctx, params.id, {
    allowCompleted: true,
    allowAborted: true,
  });
  if (intent.status === "completed") {
    throw conflict("Upload already completed.", "UPLOAD_ALREADY_COMPLETED");
  }
  if (intent.status === "aborted") return json({ ok: true });
  await abortIntentInternal(ctx, intent);
  return json({ ok: true });
};

// ---------------------------------------------------------------------------
// Playback / streaming
// ---------------------------------------------------------------------------

export const playbackHandler: Handler = async (ctx, _request, params) => {
  const row = await getFileRow(ctx, params.id);
  const r2 = new R2Service(ctx.env);
  const url = await r2.presignGet(row.objectKey);
  return json({ url, expiresAt: Date.now() + GET_EXPIRY_SECONDS * 1000 });
};

/**
 * 302 to a fresh signed GET url. Never cache: every response carries a
 * short-lived credential.
 */
export const streamHandler: Handler = async (ctx, request, params) => {
  const row = await getFileRow(ctx, params.id);
  const sp = new URL(request.url).searchParams;
  const download = sp.get("download");
  const r2 = new R2Service(ctx.env);
  const signed = await r2.presignGet(
    row.objectKey,
    download !== null && download !== "0" ? row.name : undefined,
  );
  return new Response(null, {
    status: 302,
    headers: {
      location: signed,
      "cache-control": "no-store",
    },
  });
};

// ---------------------------------------------------------------------------
// ZIP download authorization (browser streams the archive itself)
// ---------------------------------------------------------------------------

async function filesInFolderSubtree(ctx: Ctx, rootId: string) {
  const ids = await folderSubtreeIds(ctx, rootId);
  if (!ids.length) return [];
  return ctx.db
    .select({ file: files, durationMs: fileMetadata.durationMs })
    .from(files)
    .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
    .where(
      and(
        eq(files.ownerId, ctx.user.id),
        isNull(files.deletedAt),
        inArray(files.folderId, ids),
      ),
    );
}

function zipPathFor(
  fIdx: Map<string, typeof folders.$inferSelect>,
  file: typeof files.$inferSelect,
  taken: Set<string>,
): string {
  const chain: string[] = [];
  if (file.folderId) {
    let current = fIdx.get(file.folderId);
    let hops = 0;
    while (current && hops++ < 64) {
      chain.push(current.name);
      current = current.parentId
        ? fIdx.get(current.parentId)
        : undefined;
    }
    chain.reverse();
  }
  let path = [...chain, file.name].join("/");
  if (taken.has(path.toLowerCase())) {
    const dot = file.name.lastIndexOf(".");
    const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
    const suffix = dot > 0 ? file.name.slice(dot) : "";
    let n = 2;
    let candidate: string;
    do {
      candidate = [...chain, `${stem} (${n})${suffix}`].join("/");
      n++;
    } while (taken.has(candidate.toLowerCase()));
    path = candidate;
  }
  taken.add(path.toLowerCase());
  return path;
}

export const authorizeDownloadsHandler: Handler = async (ctx, request) => {
  const body = await readBody(request, authorizeDownloadsSchema);

  let selected: (typeof files.$inferSelect)[] = [];
  if (body.fileIds) {
    if (!body.fileIds.length) throw badRequest("No files selected.");
    const rows = await ctx.db
      .select()
      .from(files)
      .where(
        and(
          eq(files.ownerId, ctx.user.id),
          isNull(files.deletedAt),
          inArray(files.id, body.fileIds),
        ),
      );
    if (rows.length !== body.fileIds.length) {
      throw notFound("One or more selected files are unavailable.");
    }
    selected = rows;
  } else if (body.folderId) {
    const rows = await filesInFolderSubtree(ctx, body.folderId);
    selected = rows.map((r) => r.file);
  } else if (body.projectId) {
    const rows = await ctx.db
      .select({ file: files })
      .from(files)
      .where(
        and(
          eq(files.ownerId, ctx.user.id),
          eq(files.projectId, body.projectId),
          isNull(files.deletedAt),
        ),
      );
    selected = rows.map((r) => r.file);
  }

  if (!selected.length) throw badRequest("Nothing to download.");
  if (selected.length > 2000) {
    throw badRequest("Too many files selected at once (max 2000).");
  }

  const fIdx = await folderIndex(ctx);
  const taken = new Set<string>();
  const r2 = new R2Service(ctx.env);

  // Sign in batches so we never hold thousands of crypto ops in parallel.
  const entries: AuthorizedDownload[] = [];
  const BATCH = 50;
  for (let i = 0; i < selected.length; i += BATCH) {
    const batch = selected.slice(i, i + BATCH);
    const signed = await Promise.all(
      batch.map((file) => r2.presignGet(file.objectKey)),
    );
    for (let j = 0; j < batch.length; j++) {
      const file = batch[j];
      entries.push({
        id: file.id,
        name: file.name,
        size: file.size,
        path: zipPathFor(fIdx, file, taken),
        url: signed[j],
      });
    }
  }

  // Suggested archive name from the enclosing container.
  let archiveName = "meow-share";
  if (body.folderId) {
    const [folder] = await ctx.db
      .select()
      .from(folders)
      .where(eq(folders.id, body.folderId))
      .limit(1);
    if (folder) archiveName = folder.name;
  } else if (body.projectId) {
    const [project] = await ctx.db
      .select()
      .from(projects)
      .where(eq(projects.id, body.projectId))
      .limit(1);
    if (project) archiveName = project.name;
  } else if (body.fileIds && selected.length === 1) {
    archiveName = selected[0].name.replace(/\.[^.]+$/, "") || "download";
  }

  const response: AuthorizeDownloadsResponse = {
    entries,
    archiveName,
    totalBytes: entries.reduce((sum, e) => sum + e.size, 0),
  };
  return json(response);
};
