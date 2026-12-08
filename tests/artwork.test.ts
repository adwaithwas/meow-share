import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { createDb } from "../src/worker/db";
import { createAuth } from "../src/worker/auth";
import { folders as foldersSchema, user } from "../src/worker/db/schema";
import type { WorkerEnv } from "../src/worker/env";
import type { BareCtx, Ctx, SessionUser } from "../src/worker/context";
import {
  confirmArtworkHandler,
  createArtworkUploadHandler,
  deleteArtworkHandler,
  getArtworkHandler,
} from "../src/worker/routes/artwork";
import { shareInfoHandler, shareListHandler } from "../src/worker/routes/shares";
import { listContainer } from "../src/worker/services/workspace";
import { api, bootstrapAndSignIn, raw } from "./helpers";
import {
  MOCK_S3_BUCKET,
  MOCK_S3_ENDPOINT,
  MOCK_SECRET_KEY,
  mockSupabaseEnv,
} from "./s3-mock-config";

/**
 * Folder/playlist cover art: one stable object key per folder, uploaded
 * direct to the storage provider through presigned URLs. Handler-level tests
 * run against the Node mock S3 (STORAGE_PROVIDER=supabase via a prototype
 * env — never mutating the shared bindings); setup that does not touch
 * storage goes through the worker as usual.
 */

function supabaseCtx(request: Request, sessionUser: SessionUser): Ctx {
  const env2: WorkerEnv = mockSupabaseEnv(env as unknown as WorkerEnv);
  return {
    env: env2,
    db: createDb(env2),
    auth: createAuth(env2),
    request,
    url: new URL(request.url),
    user: sessionUser,
  };
}

function supabaseBareCtx(request: Request): BareCtx {
  const env2: WorkerEnv = mockSupabaseEnv(env as unknown as WorkerEnv);
  return {
    env: env2,
    db: createDb(env2),
    auth: createAuth(env2),
    request,
    url: new URL(request.url),
  };
}

function jsonRequest(path: string, body: unknown): Request {
  return new Request(`http://example.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function getRequest(path: string): Request {
  return new Request(`http://example.com${path}`);
}

async function createFolder(
  name: string,
  share?: { enabled: true; password?: string },
): Promise<{ id: string; token?: string }> {
  const res = await api<{
    folder: { id: string };
    share?: { token?: string };
  }>("POST", "/api/folders", share ? { name, share } : { name });
  expect(res.status, `folder create: ${JSON.stringify(res.body)}`).toBe(201);
  return { id: res.body.folder.id, token: res.body.share?.token };
}

/** Presign → browser-style PUT → confirm. Returns the signed GET url. */
async function setArtwork(
  owner: SessionUser,
  folderId: string,
  bytes: Uint8Array<ArrayBuffer>,
  mime = "image/png",
): Promise<string> {
  const presignReq = jsonRequest(`/api/folders/${folderId}/artwork`, { mime });
  const presignRes = await createArtworkUploadHandler(
    supabaseCtx(presignReq, owner),
    presignReq,
    { id: folderId },
  );
  expect(presignRes.status).toBe(201);
  const { uploadUrl, contentType } = (await presignRes.json()) as {
    uploadUrl: string;
    contentType: string;
  };
  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: bytes,
  });
  expect(put.status).toBe(200);

  const confirmReq = jsonRequest(`/api/folders/${folderId}/artwork/confirm`, {
    size: bytes.length,
  });
  const confirmRes = await confirmArtworkHandler(
    supabaseCtx(confirmReq, owner),
    confirmReq,
    { id: folderId },
  );
  expect(confirmRes.status, `confirm: ${JSON.stringify(await confirmRes.clone().json())}`).toBe(200);
  const { url } = (await confirmRes.json()) as { url: string };
  return url;
}

let owner: SessionUser;

beforeAll(async () => {
  await bootstrapAndSignIn();
  const [row] = await createDb(env as unknown as WorkerEnv)
    .select()
    .from(user)
    .limit(1);
  if (!row) throw new Error("owner user missing after bootstrap");
  owner = { id: row.id, email: row.email, username: row.username, name: row.name };
});

describe("folder cover art upload flow", () => {
  it("presigns, uploads, confirms, lists, serves and removes one object", async () => {
    const folder = await createFolder("Cover Flow Album");
    const folderId = folder.id;
    const bytes = new Uint8Array(16).fill(7);

    // 1. Presign: deterministic key, signed PUT at the storage endpoint.
    const presignReq = jsonRequest(`/api/folders/${folderId}/artwork`, {
      mime: "image/png",
    });
    const presignRes = await createArtworkUploadHandler(
      supabaseCtx(presignReq, owner),
      presignReq,
      { id: folderId },
    );
    expect(presignRes.status).toBe(201);
    const presign = (await presignRes.json()) as {
      uploadUrl: string;
      contentType: string;
      maxBytes: number;
    };
    expect(
      presign.uploadUrl.startsWith(
        `${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/users/${owner.id}/artwork/${folderId}?`,
      ),
    ).toBe(true);
    expect(presign.contentType).toBe("image/png");
    expect(presign.maxBytes).toBe(5 * 1024 * 1024);
    expect(JSON.stringify(presign)).not.toContain(MOCK_SECRET_KEY);

    // 2. Browser PUT directly to storage (never through the Worker).
    const put = await fetch(presign.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: bytes,
    });
    expect(put.status).toBe(200);

    // 3. Confirm: HEAD verify + persist the provider-neutral key.
    const confirmReq = jsonRequest(`/api/folders/${folderId}/artwork/confirm`, {
      size: bytes.length,
    });
    const confirmRes = await confirmArtworkHandler(
      supabaseCtx(confirmReq, owner),
      confirmReq,
      { id: folderId },
    );
    expect(confirmRes.status).toBe(200);
    const confirmed = (await confirmRes.json()) as { url: string };
    expect(
      confirmed.url.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/`),
    ).toBe(true);
    expect(confirmed.url).toContain("X-Amz-Expires=300");
    expect(JSON.stringify(confirmed)).not.toContain(MOCK_SECRET_KEY);

    const db = createDb(env as unknown as WorkerEnv);
    const [row] = await db
      .select()
      .from(foldersSchema)
      .where(eq(foldersSchema.id, folderId));
    expect(row.artworkKey).toBe(`users/${owner.id}/artwork/${folderId}`);

    // 4. Owner listing carries the short-lived URL.
    const parent = await listContainer(
      supabaseCtx(getRequest("/api/list"), owner),
      null,
      null,
    );
    const dto = parent.folders.find((f) => f.id === folderId);
    expect(dto).toBeTruthy();
    expect(dto!.artworkUrl).toContain("X-Amz-Expires=300");
    expect(JSON.stringify(parent)).not.toContain(MOCK_SECRET_KEY);

    // 5. GET returns a fresh signed URL while artwork exists.
    const getReq = getRequest(`/api/folders/${folderId}/artwork`);
    const getRes = await getArtworkHandler(
      supabaseCtx(getReq, owner),
      getReq,
      { id: folderId },
    );
    expect(getRes.status).toBe(200);
    const got = (await getRes.json()) as { url: string | null };
    expect(got.url).toContain("X-Amz-Expires=300");

    // 6. Remove: key cleared AND the object deleted (re-confirm 404s).
    const delReq = getRequest(`/api/folders/${folderId}/artwork`);
    const delRes = await deleteArtworkHandler(
      supabaseCtx(delReq, owner),
      delReq,
      { id: folderId },
    );
    expect(delRes.status).toBe(200);

    const afterDel = await getArtworkHandler(
      supabaseCtx(getRequest(`/api/folders/${folderId}/artwork`), owner),
      getRequest(`/api/folders/${folderId}/artwork`),
      { id: folderId },
    );
    expect((await afterDel.json()) as { url: string | null }).toEqual({
      url: null,
    });

    const [cleared] = await db
      .select()
      .from(foldersSchema)
      .where(eq(foldersSchema.id, folderId));
    expect(cleared.artworkKey).toBeNull();

    // The object is gone from storage too, not just from the database.
    const reconfirm = jsonRequest(
      `/api/folders/${folderId}/artwork/confirm`,
      { size: bytes.length },
    );
    await expect(
      confirmArtworkHandler(supabaseCtx(reconfirm, owner), reconfirm, {
        id: folderId,
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  }, 30000);

  it("validates mime, size and object presence before persisting", async () => {
    const folder = await createFolder("Validation Folder");
    const folderId = folder.id;

    // Unsupported type (SVG/HTML are never accepted).
    const badMime = jsonRequest(`/api/folders/${folderId}/artwork`, {
      mime: "text/html",
    });
    await expect(
      createArtworkUploadHandler(supabaseCtx(badMime, owner), badMime, {
        id: folderId,
      }),
    ).rejects.toMatchObject({ status: 400, code: "ARTWORK_UNSUPPORTED_TYPE" });

    // Oversize claim → 413 before any storage round-trip.
    const oversize = jsonRequest(`/api/folders/${folderId}/artwork/confirm`, {
      size: 5 * 1024 * 1024 + 1,
    });
    await expect(
      confirmArtworkHandler(supabaseCtx(oversize, owner), oversize, {
        id: folderId,
      }),
    ).rejects.toMatchObject({ status: 413, code: "ARTWORK_TOO_LARGE" });

    // Confirm without ever uploading → fail closed, nothing persisted.
    const empty = jsonRequest(`/api/folders/${folderId}/artwork/confirm`, {
      size: 10,
    });
    await expect(
      confirmArtworkHandler(supabaseCtx(empty, owner), empty, {
        id: folderId,
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    const db = createDb(env as unknown as WorkerEnv);
    const [row] = await db
      .select()
      .from(foldersSchema)
      .where(eq(foldersSchema.id, folderId));
    expect(row.artworkKey).toBeNull();
  }, 30000);

  it("fails closed when the uploaded size does not match", async () => {
    const folder = await createFolder("Mismatch Folder");
    const presignReq = jsonRequest(`/api/folders/${folder.id}/artwork`, {
      mime: "image/png",
    });
    const presignRes = await createArtworkUploadHandler(
      supabaseCtx(presignReq, owner),
      presignReq,
      { id: folder.id },
    );
    const { uploadUrl } = (await presignRes.json()) as { uploadUrl: string };
    await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "image/png" },
      body: new Uint8Array(10),
    });

    const confirmReq = jsonRequest(`/api/folders/${folder.id}/artwork/confirm`, {
      size: 11,
    });
    await expect(
      confirmArtworkHandler(supabaseCtx(confirmReq, owner), confirmReq, {
        id: folder.id,
      }),
    ).rejects.toMatchObject({ status: 409, code: "SIZE_MISMATCH" });

    const db = createDb(env as unknown as WorkerEnv);
    const [row] = await db
      .select()
      .from(foldersSchema)
      .where(eq(foldersSchema.id, folder.id));
    expect(row.artworkKey).toBeNull();
  }, 30000);

  it("requires the owner session for every artwork endpoint", async () => {
    const folder = await createFolder("Auth Wall Folder");
    for (const [method, path] of [
      ["GET", `/api/folders/${folder.id}/artwork`],
      ["POST", `/api/folders/${folder.id}/artwork`],
      ["POST", `/api/folders/${folder.id}/artwork/confirm`],
      ["DELETE", `/api/folders/${folder.id}/artwork`],
    ] as const) {
      const res = await raw(method, path, method === "POST" ? {} : undefined);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});

describe("cover art on anonymous shares", () => {
  it("returns the root artworkUrl to visitors of an open share", async () => {
    const folder = await createFolder("Open Art Share", { enabled: true });
    await setArtwork(owner, folder.id, new Uint8Array(8).fill(3));

    const req = getRequest(`/api/share/${folder.token}`);
    const res = await shareInfoHandler(supabaseBareCtx(req), req, {
      token: folder.token!,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      unlocked: boolean;
      passwordRequired: boolean;
      artworkUrl?: string | null;
    };
    expect(body.unlocked).toBe(true);
    expect(body.passwordRequired).toBe(false);
    expect(body.artworkUrl).toContain(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/`);
    expect(body.artworkUrl).toContain("X-Amz-Expires=300");
    expect(JSON.stringify(body)).not.toContain(MOCK_SECRET_KEY);
  }, 30000);

  it("keeps artworkUrl hidden while a password-protected share is locked", async () => {
    const folder = await createFolder("Locked Art Share", {
      enabled: true,
      password: "hunter2-hunter2",
    });
    await setArtwork(owner, folder.id, new Uint8Array(8).fill(4));

    const req = getRequest(`/api/share/${folder.token}`);
    const res = await shareInfoHandler(supabaseBareCtx(req), req, {
      token: folder.token!,
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      unlocked: boolean;
      passwordRequired: boolean;
    };
    expect(body.passwordRequired).toBe(true);
    expect(body.unlocked).toBe(false);
    // No signed URL of any kind leaks before the password gate opens.
    expect(text).not.toContain("artworkUrl");
    expect(text).not.toContain(MOCK_S3_ENDPOINT);
    expect(text).not.toContain(MOCK_SECRET_KEY);
  }, 30000);

  it("includes subfolder artworkUrl in share listings", async () => {
    const root = await createFolder("Art Listing Root", { enabled: true });
    const sub = await createFolder("Art Listing Child");
    // Move the child under the shared root.
    const moved = await api<{ folder: { id: string } }>(
      "PATCH",
      `/api/folders/${sub.id}`,
      { folderId: root.id },
    );
    expect(moved.status).toBe(200);
    await setArtwork(owner, sub.id, new Uint8Array(8).fill(5));

    const req = getRequest(`/api/share/${root.token}/list`);
    const res = await shareListHandler(supabaseBareCtx(req), req, {
      token: root.token!,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      folders: { id: string; artworkUrl?: string | null }[];
    };
    const child = body.folders.find((f) => f.id === sub.id);
    expect(child).toBeTruthy();
    expect(child!.artworkUrl).toContain(MOCK_S3_ENDPOINT);
    expect(JSON.stringify(body)).not.toContain(MOCK_SECRET_KEY);
  }, 30000);
});
