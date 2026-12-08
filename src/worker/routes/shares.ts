import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { readBody, type BareCtx, type Ctx } from "../context";
import { ApiError, badRequest, conflict, forbidden, notFound } from "../errors";
import {
  fileMetadata,
  files,
  folders,
  folderShares,
  shareSessions,
} from "../db/schema";
import { json, type BareHandler, type Handler } from "../router";
import { GET_EXPIRY_SECONDS, storage } from "../services/storage";
import {
  checkRateLimit,
  clientIp,
  pseudonymizeIp,
  rateLimitedResponse,
  recordRateLimitFailure,
  resetRateLimit,
  SHARE_UNLOCK_LIMIT,
} from "../services/rateLimit";
import { randomToken, sha256Hex } from "../services/tokens";
import { decryptShareToken, encryptShareToken } from "../services/shareCrypto";
import { getFolderRow } from "../services/workspace";
import {
  shareAuthorizeSchema,
  sharePasswordSchema,
  sharePlaybackSchema,
  shareSettingsSchema,
  unlockSchema,
} from "../validate";
import type { AuthorizeDownloadsResponse, AuthorizedDownload } from "../../lib/types";

type ShareRow = typeof folderShares.$inferSelect;
type FileRow = typeof files.$inferSelect;
type FolderRow = typeof folders.$inferSelect;

/** Password-unlocked visitor grants last seven days. */
export const SHARE_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SESSION_COOKIE_PREFIX = "share_";

// ---------------------------------------------------------------------------
// Owner share management (session required — router enforces `auth`)
// ---------------------------------------------------------------------------

function shareDto(row: ShareRow) {
  return {
    enabled: row.enabled,
    active: Boolean(row.tokenHash && row.enabled && !row.revokedAt),
    hasToken: Boolean(row.tokenHash),
    hasPassword: Boolean(row.passwordHash),
    allowDownloads: row.allowDownloads,
    revoked: Boolean(row.revokedAt),
    updatedAt: row.updatedAt.getTime(),
  };
}

function shareUrl(env: { BETTER_AUTH_URL: string }, rawToken: string): string {
  return `${env.BETTER_AUTH_URL.replace(/\/+$/, "")}/s/${rawToken}`;
}

async function getShareForRow(
  ctx: Ctx,
  folderId: string,
): Promise<ShareRow | undefined> {
  const [row] = await ctx.db
    .select()
    .from(folderShares)
    .where(eq(folderShares.folderId, folderId))
    .limit(1);
  return row;
}

export const getShareHandler: Handler = async (ctx, _request, params) => {
  const folder = await getFolderRow(ctx, params.id);
  const share = await getShareForRow(ctx, folder.id);
  // Owner-only recovery of the live URL: decrypts the stored ciphertext.
  // null url = no token, or a legacy row minted before recovery existed.
  const raw = share?.tokenHash
    ? await decryptShareToken(ctx.env, share.tokenEncrypted)
    : null;
  return json({
    share: share ? shareDto(share) : null,
    url: raw ? shareUrl(ctx.env, raw) : null,
  });
};

export const putShareHandler: Handler = async (ctx, request, params) => {
  const body = await readBody(request, shareSettingsSchema);
  const folder = await getFolderRow(ctx, params.id);
  const now = new Date();
  let share = await getShareForRow(ctx, folder.id);
  let freshToken: string | undefined;

  if (!share) {
    if (body.enabled !== true) {
      throw conflict(
        "Enable sharing for this folder first.",
        "SHARE_NOT_ENABLED",
      );
    }
    // First enablement: mint the link token (raw returned exactly once).
    freshToken = randomToken();
    const values = {
      id: crypto.randomUUID(),
      folderId: folder.id,
      ownerId: ctx.user.id,
      tokenHash: await sha256Hex(freshToken),
      tokenEncrypted: await encryptShareToken(ctx.env, freshToken),
      enabled: true,
      allowDownloads: body.allowDownloads ?? false,
      createdAt: now,
      updatedAt: now,
    };
    await ctx.db.insert(folderShares).values(values).onConflictDoNothing();
    share = await getShareForRow(ctx, folder.id);
    if (!share) throw conflict("Could not create share.", "SHARE_CONFLICT");
  } else {
    const updates: Partial<typeof folderShares.$inferInsert> = { updatedAt: now };
    if (body.enabled !== undefined) updates.enabled = body.enabled;
    if (body.allowDownloads !== undefined) {
      updates.allowDownloads = body.allowDownloads;
    }
    // Enabling a share that has no live token (revoked, or never linked)
    // mints one now, so PUT-enable always returns a working link. An
    // existing token is never rotated here (password/enable updates below
    // keep tokenHash and tokenEncrypted untouched).
    const enabling = body.enabled === true && !share.tokenHash;
    if (enabling) {
      freshToken = randomToken();
      updates.tokenHash = await sha256Hex(freshToken);
      updates.tokenEncrypted = await encryptShareToken(ctx.env, freshToken);
      updates.revokedAt = null;
    }
    await ctx.db
      .update(folderShares)
      .set(updates)
      .where(eq(folderShares.id, share.id));
    share = await getShareForRow(ctx, folder.id);
    if (!share) throw notFound("Share not found.");
  }

  const response: Record<string, unknown> = { share: shareDto(share) };
  if (freshToken) {
    response.token = freshToken;
    response.url = shareUrl(ctx.env, freshToken);
  }
  return json(response);
};

export const setSharePasswordHandler: Handler = async (
  ctx,
  request,
  params,
) => {
  const body = await readBody(request, sharePasswordSchema);
  const folder = await getFolderRow(ctx, params.id);
  const share = await getShareForRow(ctx, folder.id);
  if (!share || !share.tokenHash) {
    throw conflict(
      "Enable sharing for this folder first.",
      "SHARE_NOT_ENABLED",
    );
  }
  const now = new Date();
  // Password changes only touch password fields: tokenHash/tokenEncrypted
  // are deliberately left alone so the share URL never rotates here.
  await ctx.db
    .update(folderShares)
    .set({
      passwordHash: body.password === null ? null : await hashPassword(body.password),
      passwordUpdatedAt: body.password === null ? null : now,
      updatedAt: now,
    })
    .where(eq(folderShares.id, share.id));
  // Every existing grant for this share stops working immediately.
  await ctx.db
    .delete(shareSessions)
    .where(eq(shareSessions.shareId, share.id));
  const updated = await getShareForRow(ctx, folder.id);
  return json({ share: updated ? shareDto(updated) : null });
};

export const revokeShareHandler: Handler = async (ctx, _request, params) => {
  const folder = await getFolderRow(ctx, params.id);
  const share = await getShareForRow(ctx, folder.id);
  if (!share) throw notFound("This folder is not shared.");
  const now = new Date();
  await ctx.db
    .update(folderShares)
    .set({ tokenHash: null, tokenEncrypted: null, revokedAt: now, updatedAt: now })
    .where(eq(folderShares.id, share.id));
  await ctx.db
    .delete(shareSessions)
    .where(eq(shareSessions.shareId, share.id));
  const updated = await getShareForRow(ctx, folder.id);
  return json({ share: updated ? shareDto(updated) : null });
};

export const regenerateShareHandler: Handler = async (
  ctx,
  _request,
  params,
) => {
  const folder = await getFolderRow(ctx, params.id);
  const share = await getShareForRow(ctx, folder.id);
  if (!share) throw notFound("This folder is not shared.");
  const raw = randomToken();
  const now = new Date();
  await ctx.db
    .update(folderShares)
    .set({
      tokenHash: await sha256Hex(raw),
      tokenEncrypted: await encryptShareToken(ctx.env, raw),
      revokedAt: null,
      updatedAt: now,
    })
    .where(eq(folderShares.id, share.id));
  // Old links die with their token; old visitor grants die with the share.
  await ctx.db
    .delete(shareSessions)
    .where(eq(shareSessions.shareId, share.id));
  const updated = await getShareForRow(ctx, folder.id);
  return json({
    share: updated ? shareDto(updated) : null,
    token: raw,
    url: shareUrl(ctx.env, raw),
  });
};

// ---------------------------------------------------------------------------
// Public share access (token in path — no owner session required)
// ---------------------------------------------------------------------------

function passwordRequired(): ApiError {
  return new ApiError(
    403,
    "PASSWORD_REQUIRED",
    "Enter the folder password to continue.",
  );
}

/** Resolve the active share for a raw token, or 404 (never leaks state). */
async function resolveShare(ctx: BareCtx, token: string): Promise<ShareRow> {
  if (!token || token.length > 128) throw notFound("Share not found.");
  const hash = await sha256Hex(token);
  const [share] = await ctx.db
    .select()
    .from(folderShares)
    .where(eq(folderShares.tokenHash, hash))
    .limit(1);
  if (!share || !share.enabled || share.revokedAt) {
    throw notFound("Share not found.");
  }
  // The shared root must still exist and not be in the trash.
  const [folder] = await ctx.db
    .select()
    .from(folders)
    .where(eq(folders.id, share.folderId))
    .limit(1);
  if (!folder || folder.deletedAt || folder.ownerId !== share.ownerId) {
    throw notFound("Share not found.");
  }
  return share;
}

async function ownerIdentity(
  ctx: BareCtx,
): Promise<{ id: string } | null> {
  try {
    const session = await ctx.auth.api.getSession({
      headers: ctx.request.headers,
    });
    return session?.user ? { id: session.user.id } : null;
  } catch {
    return null;
  }
}

function shareCookieName(shareId: string): string {
  return `${SESSION_COOKIE_PREFIX}${shareId}`;
}

function readShareCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx < 0) continue;
    if (part.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

/**
 * May this request read the share? True when the share has no password,
 * the caller is the owner (bypasses their own password), or the caller
 * holds an unexpired visitor grant for this exact share.
 */
async function hasReadAccess(ctx: BareCtx, share: ShareRow): Promise<boolean> {
  if (!share.passwordHash) return true;
  const owner = await ownerIdentity(ctx);
  if (owner && owner.id === share.ownerId) return true;
  const raw = readShareCookie(ctx.request, shareCookieName(share.id));
  if (!raw) return false;
  const hash = await sha256Hex(raw);
  const [grant] = await ctx.db
    .select()
    .from(shareSessions)
    .where(
      and(
        eq(shareSessions.tokenHash, hash),
        eq(shareSessions.shareId, share.id),
      ),
    )
    .limit(1);
  if (!grant) return false;
  return grant.expiresAt.getTime() > Date.now();
}

async function requireReadAccess(
  ctx: BareCtx,
  share: ShareRow,
): Promise<void> {
  if (!(await hasReadAccess(ctx, share))) throw passwordRequired();
}

/**
 * Folder ids in the shared subtree, computed from the CURRENT hierarchy on
 * every request — moving a folder or file out of the tree immediately ends
 * its shared access.
 */
async function shareSubtree(
  ctx: BareCtx,
  share: ShareRow,
): Promise<string[]> {
  const rows = await ctx.db.all<{ id: string }>(sql`
    WITH RECURSIVE tree(id) AS (
      SELECT id FROM folders
        WHERE id = ${share.folderId} AND owner_id = ${share.ownerId}
          AND deleted_at IS NULL
      UNION ALL
      SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id
        WHERE f.owner_id = ${share.ownerId} AND f.deleted_at IS NULL
    ) SELECT id FROM tree`);
  return rows.map((r) => r.id);
}

/** Fetch a file only if it belongs to the shared subtree right now. */
async function sharedFile(
  ctx: BareCtx,
  share: ShareRow,
  fileId: string,
): Promise<FileRow> {
  const [row] = await ctx.db
    .select()
    .from(files)
    .where(
      and(
        eq(files.id, fileId),
        eq(files.ownerId, share.ownerId),
        isNull(files.deletedAt),
      ),
    )
    .limit(1);
  if (!row) throw notFound("File not found.");
  const subtree = await shareSubtree(ctx, share);
  if (!row.folderId || !subtree.includes(row.folderId)) {
    throw notFound("File not found.");
  }
  return row;
}

export const shareInfoHandler: BareHandler = async (ctx, _request, params) => {
  const share = await resolveShare(ctx, params.token);
  const [folder] = await ctx.db
    .select()
    .from(folders)
    .where(eq(folders.id, share.folderId))
    .limit(1);
  if (!folder) throw notFound("Share not found.");
  const owner = await ownerIdentity(ctx);
  const isOwner = Boolean(owner && owner.id === share.ownerId);
  const unlocked =
    !share.passwordHash || isOwner || (await hasReadAccess(ctx, share));
  const response: Record<string, unknown> = {
    folder: { id: folder.id, name: folder.name },
    passwordRequired: Boolean(share.passwordHash) && !isOwner,
    unlocked,
    allowDownloads: share.allowDownloads,
  };
  // Cover art is part of the share payload, but only once the visitor is
  // actually allowed to see the folder — a locked share leaks nothing.
  if (unlocked) {
    response.artworkUrl = folder.artworkKey
      ? await storage(ctx.env).createReadUrl(folder.artworkKey)
      : null;
  }
  return json(response);
};

export const shareUnlockHandler: BareHandler = async (
  ctx,
  request,
  params,
) => {
  const body = await readBody(request, unlockSchema);
  const share = await resolveShare(ctx, params.token);
  if (!share.passwordHash) {
    throw badRequest("This share has no password.", "SHARE_NO_PASSWORD");
  }

  const ipId = await pseudonymizeIp(ctx.env, clientIp(request));
  const bucket = `unlock:${share.id}:${ipId}`;
  const check = await checkRateLimit(
    ctx.env,
    bucket,
    SHARE_UNLOCK_LIMIT,
  );
  if (!check.allowed) return rateLimitedResponse(check.retryAfterSec);

  const ok = await verifyPassword({
    hash: share.passwordHash,
    password: body.password,
  });
  if (!ok) {
    await recordRateLimitFailure(ctx.env, bucket);
    throw new ApiError(401, "INVALID_SHARE_PASSWORD", "Incorrect password.");
  }
  await resetRateLimit(ctx.env, bucket);

  const raw = randomToken();
  const now = Date.now();
  const expiresAt = new Date(now + SHARE_SESSION_TTL_MS);
  await ctx.db.insert(shareSessions).values({
    id: crypto.randomUUID(),
    shareId: share.id,
    tokenHash: await sha256Hex(raw),
    createdAt: new Date(now),
    expiresAt,
    unlockedAt: new Date(now),
  });

  const secure = ctx.env.BETTER_AUTH_URL.startsWith("https://")
    ? "; Secure"
    : "";
  const cookie =
    `${shareCookieName(share.id)}=${encodeURIComponent(raw)}` +
    `; Path=/api/share/; Max-Age=${SHARE_SESSION_TTL_MS / 1000}` +
    `; HttpOnly; SameSite=Lax${secure}`;
  return json(
    { ok: true, expiresAt: expiresAt.toISOString() },
    { headers: { "set-cookie": cookie } },
  );
};

export const shareListHandler: BareHandler = async (ctx, _request, params) => {
  const share = await resolveShare(ctx, params.token);
  await requireReadAccess(ctx, share);
  const subtree = await shareSubtree(ctx, share);

  const folderParam = ctx.url.searchParams.get("folderId");
  let containerId = share.folderId;
  if (folderParam) {
    if (!subtree.includes(folderParam)) throw notFound("Folder not found.");
    containerId = folderParam;
  }

  const [childFolders, childFiles] = await Promise.all([
    ctx.db
      .select()
      .from(folders)
      .where(
        and(
          eq(folders.ownerId, share.ownerId),
          eq(folders.parentId, containerId),
          isNull(folders.deletedAt),
        ),
      ),
    ctx.db
      .select({ file: files, durationMs: fileMetadata.durationMs })
      .from(files)
      .leftJoin(fileMetadata, eq(fileMetadata.fileId, files.id))
      .where(
        and(
          eq(files.ownerId, share.ownerId),
          eq(files.folderId, containerId),
          isNull(files.deletedAt),
        ),
      ),
  ]);

  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name);
  return json({
    folders: (
      await Promise.all(
        childFolders.map(async (f) => ({
          id: f.id,
          name: f.name,
          updatedAt: f.updatedAt.getTime(),
          artworkUrl: f.artworkKey
            ? await storage(ctx.env).createReadUrl(f.artworkKey)
            : null,
        })),
      )
    ).sort(byName),
    files: childFiles
      .map(({ file, durationMs }) => ({
        id: file.id,
        name: file.name,
        title: file.title,
        size: file.size,
        mime: file.mime,
        durationMs: durationMs ?? null,
      }))
      .sort(byName),
  });
};

export const sharePlaybackHandler: BareHandler = async (
  ctx,
  request,
  params,
) => {
  const body = await readBody(request, sharePlaybackSchema);
  const share = await resolveShare(ctx, params.token);
  await requireReadAccess(ctx, share);
  const file = await sharedFile(ctx, share, body.fileId);
  const url = await storage(ctx.env).createReadUrl(file.objectKey);
  return json({
    url,
    expiresAt: Date.now() + GET_EXPIRY_SECONDS * 1000,
  });
};

export const shareStreamHandler: BareHandler = async (
  ctx,
  _request,
  params,
) => {
  const share = await resolveShare(ctx, params.token);
  await requireReadAccess(ctx, share);
  const wantDownload = ctx.url.searchParams.get("download") === "1";
  if (wantDownload && !share.allowDownloads) {
    throw forbidden(
      "Downloads are disabled for this share.",
      "DOWNLOAD_NOT_ENABLED",
    );
  }
  const file = await sharedFile(ctx, share, params.fileId);
  const url = wantDownload
    ? await storage(ctx.env).createReadUrl(file.objectKey, file.name)
    : await storage(ctx.env).createReadUrl(file.objectKey);
  return new Response(null, {
    status: 302,
    headers: { location: url, "cache-control": "no-store" },
  });
};

export const shareAuthorizeHandler: BareHandler = async (
  ctx,
  request,
  params,
) => {
  const body = await readBody(request, shareAuthorizeSchema);
  const share = await resolveShare(ctx, params.token);
  await requireReadAccess(ctx, share);
  // Downloads are checked independently of playback permission.
  if (!share.allowDownloads) {
    throw forbidden(
      "Downloads are disabled for this share.",
      "DOWNLOAD_NOT_ENABLED",
    );
  }

  const subtree = await shareSubtree(ctx, share);
  let selected: FileRow[] = [];
  if (body.fileIds) {
    const rows = await ctx.db
      .select()
      .from(files)
      .where(
        and(
          eq(files.ownerId, share.ownerId),
          isNull(files.deletedAt),
          inArray(files.id, body.fileIds),
        ),
      );
    // Existence alone is not enough: every requested file must live inside
    // the shared subtree right now, or the whole request is unavailable.
    const scoped = rows.filter(
      (r) => r.folderId !== null && subtree.includes(r.folderId),
    );
    if (scoped.length !== body.fileIds.length) {
      throw notFound("One or more selected files are unavailable.");
    }
    selected = scoped;
  } else if (body.folderId) {
    if (!subtree.includes(body.folderId)) throw notFound("Folder not found.");
    const rows = await ctx.db
      .select()
      .from(files)
      .where(
        and(
          eq(files.ownerId, share.ownerId),
          isNull(files.deletedAt),
          inArray(files.folderId, subtree),
        ),
      );
    // Narrow to the requested folder's own subtree.
    const inner = await shareSubtreeOf(ctx, share, body.folderId);
    selected = rows.filter(
      (r) => r.folderId !== null && inner.includes(r.folderId),
    );
  }
  if (!selected.length) throw badRequest("Nothing to download.");
  if (selected.length > 2000) {
    throw badRequest("Too many files selected at once (max 2000).");
  }

  const folderRows = await ctx.db
    .select()
    .from(folders)
    .where(
      and(
        eq(folders.ownerId, share.ownerId),
        inArray(folders.id, subtree),
      ),
    );
  const fIdx = new Map(folderRows.map((f) => [f.id, f]));
  const taken = new Set<string>();
  const store = storage(ctx.env);

  const entries: AuthorizedDownload[] = [];
  const BATCH = 50;
  for (let i = 0; i < selected.length; i += BATCH) {
    const batch = selected.slice(i, i + BATCH);
    const signed = await Promise.all(
      batch.map((file) => store.createReadUrl(file.objectKey)),
    );
    for (let j = 0; j < batch.length; j++) {
      const file = batch[j];
      entries.push({
        id: file.id,
        name: file.name,
        size: file.size,
        path: shareZipPath(fIdx, file, taken),
        url: signed[j],
      });
    }
  }

  const [rootFolder] = await ctx.db
    .select()
    .from(folders)
    .where(eq(folders.id, share.folderId))
    .limit(1);
  const response: AuthorizeDownloadsResponse = {
    entries,
    archiveName: rootFolder?.name ?? "download",
    totalBytes: entries.reduce((sum, e) => sum + e.size, 0),
  };
  return json(response);
};

/** Subtree rooted at an arbitrary folder inside the share. */
async function shareSubtreeOf(
  ctx: BareCtx,
  share: ShareRow,
  rootId: string,
): Promise<string[]> {
  const rows = await ctx.db.all<{ id: string }>(sql`
    WITH RECURSIVE tree(id) AS (
      SELECT id FROM folders
        WHERE id = ${rootId} AND owner_id = ${share.ownerId}
          AND deleted_at IS NULL
      UNION ALL
      SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id
        WHERE f.owner_id = ${share.ownerId} AND f.deleted_at IS NULL
    ) SELECT id FROM tree`);
  return rows.map((r) => r.id);
}

/** ZIP path relative to the shared root (root folder name included). */
function shareZipPath(
  fIdx: Map<string, FolderRow>,
  file: FileRow,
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
