import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { storage, S3Storage } from "../src/worker/services/storage";
import type { WorkerEnv } from "../src/worker/env";
import { createDb } from "../src/worker/db";
import { createAuth } from "../src/worker/auth";
import { user, files, uploadIntents } from "../src/worker/db/schema";
import type { BareCtx, Ctx, SessionUser } from "../src/worker/context";
import {
  authorizeDownloadsHandler,
  completeHandler,
  createIntentHandler,
  playbackHandler,
} from "../src/worker/routes/uploads";
import { sharePlaybackHandler } from "../src/worker/routes/shares";
import { api, bootstrapAndSignIn } from "./helpers";
import {
  MOCK_ACCESS_KEY,
  MOCK_S3_BUCKET,
  MOCK_S3_ENDPOINT,
  MOCK_S3_REGION,
  MOCK_SECRET_KEY,
  mockSupabaseEnv,
} from "./s3-mock-config";

/**
 * Storage provider abstraction + Supabase Storage integration.
 *
 * Presigning/signing is offline (SubtleCrypto) and covered by URL-structure
 * assertions; object operations run against the Node-side mock S3 server
 * (tests/s3-mock-setup.ts) over loopback, which also proves the browser
 * upload path: presigned PUT → HEAD verify → ranged GET → delete.
 * Handler-level tests swap the env prototype to STORAGE_PROVIDER=supabase
 * without touching the shared bindings other test files rely on.
 */

const supabaseEnv = mockSupabaseEnv({} as WorkerEnv);

/** Assert a synchronous configuration failure (graceful, never a crash). */
function expectStorageError(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toMatchObject({ status: 500, code });
}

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

let owner: SessionUser;

beforeAll(async () => {
  await bootstrapAndSignIn();
  const [row] = await createDb(env as unknown as WorkerEnv)
    .select()
    .from(user)
    .limit(1);
  if (!row) throw new Error("owner user missing after bootstrap");
  owner = {
    id: row.id,
    email: row.email,
    username: row.username,
    name: row.name,
  };
});

describe("storage provider selection", () => {
  it("defaults to the r2 provider when STORAGE_PROVIDER is unset", () => {
    expect(storage({} as WorkerEnv).name).toBe("r2");
    expect(storage({ STORAGE_PROVIDER: "r2" } as WorkerEnv).name).toBe("r2");
    expect(storage({ STORAGE_PROVIDER: " R2 " } as WorkerEnv).name).toBe("r2");
  });

  it("rejects an unknown provider with a graceful configuration error", () => {
    expectStorageError(
      () => storage({ STORAGE_PROVIDER: "gcs" } as WorkerEnv),
      "STORAGE_NOT_CONFIGURED",
    );
  });

  it("requires every Supabase variable before selecting the provider", () => {
    const full = {
      STORAGE_PROVIDER: "supabase",
      SUPABASE_S3_ENDPOINT: MOCK_S3_ENDPOINT,
      SUPABASE_S3_REGION: MOCK_S3_REGION,
      SUPABASE_S3_BUCKET: MOCK_S3_BUCKET,
      SUPABASE_S3_ACCESS_KEY_ID: MOCK_ACCESS_KEY,
      SUPABASE_S3_SECRET_ACCESS_KEY: MOCK_SECRET_KEY,
    };
    expect(storage(full as WorkerEnv).name).toBe("supabase");

    const keys = Object.keys(full).filter((k) => k !== "STORAGE_PROVIDER");
    for (const missing of keys) {
      const partial: Record<string, unknown> = { ...full };
      delete partial[missing];
      expectStorageError(
        () => storage(partial as unknown as WorkerEnv),
        "STORAGE_NOT_CONFIGURED",
      );
    }

    expectStorageError(
      () => storage({ ...full, SUPABASE_S3_ENDPOINT: "not-a-url" } as WorkerEnv),
      "STORAGE_NOT_CONFIGURED",
    );
  });
});

describe("supabase presigned URLs", () => {
  const store = storage(supabaseEnv);

  it("createUploadUrl: path-style, short-lived, Content-Type signed, no secret", async () => {
    const url = await store.createUploadUrl("users/u1/a.mp3", "audio/mpeg");
    expect(url.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/users/u1/a.mp3?`)).toBe(true);
    expect(url).toContain("X-Amz-Expires=900");
    expect(url).toContain("X-Amz-Signature=");
    expect(decodeURIComponent(url)).toContain(`X-Amz-SignedHeaders=content-type;host`);
    expect(decodeURIComponent(url)).toContain(`${MOCK_ACCESS_KEY}/`);
    expect(url).not.toContain(MOCK_SECRET_KEY);
  });

  it("createReadUrl: host-only signature so clients can send Range/If-Range", async () => {
    const url = await store.createReadUrl("users/u1/a.mp3");
    expect(url.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/users/u1/a.mp3?`)).toBe(true);
    expect(url).toContain("X-Amz-Expires=300");
    expect(decodeURIComponent(url)).toContain("X-Amz-SignedHeaders=host");
    expect(decodeURIComponent(url)).not.toContain("content-type");
    expect(url).not.toContain(MOCK_SECRET_KEY);
  });

  it("createReadUrl with a download name sets response-content-disposition", async () => {
    const url = await store.createReadUrl("users/u1/a.mp3", "My Song (Live).mp3");
    const decoded = decodeURIComponent(url);
    expect(decoded).toContain("response-content-disposition=attachment");
    expect(decoded).toContain("filename=");
    expect(decoded).toContain("filename*=UTF-8''");
    // The name survives signing (the signer may encode spaces as + or %20).
    expect(decoded).toMatch(/My(\+|%20)Song(\+|%20)\(Live\)\.mp3/);
  });

  it("createPartUrl carries the part number, upload id and expiry", async () => {
    const url = await store.createPartUrl("users/u1/big.mp3", "upload-123", 3, "audio/mpeg");
    expect(url).toContain("partNumber=3");
    expect(url).toContain("uploadId=upload-123");
    expect(url).toContain("X-Amz-Expires=900");
    expect(url).not.toContain(MOCK_SECRET_KEY);
  });
});

describe("supabase object operations (mock S3)", () => {
  it("round-trips an object: presigned PUT, verify, ranged GET, delete", async () => {
    const store = storage(supabaseEnv);
    const key = "users/roundtrip/one.mp3";

    const putUrl = await store.createUploadUrl(key, "audio/mpeg");
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const put = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "audio/mpeg" },
      body: bytes,
    });
    expect(put.status).toBe(200);

    await store.verifyObject(key, bytes.length);

    const getUrl = await store.createReadUrl(key);
    const ranged = await fetch(getUrl, { headers: { range: "bytes=0-3" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(bytes.slice(0, 4));

    const full = await fetch(getUrl);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(bytes);

    await store.deleteObject(key);
    await expect(store.verifyObject(key, bytes.length)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  }, 20000);

  it("verifyObject fails closed on missing objects and size mismatches", async () => {
    const store = storage(supabaseEnv);
    const key = "users/verify/mismatch.mp3";
    const putUrl = await store.createUploadUrl(key, "audio/mpeg");
    await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "audio/mpeg" },
      body: new Uint8Array(10),
    });

    await expect(store.verifyObject(key, 11)).rejects.toMatchObject({
      status: 409,
      code: "SIZE_MISMATCH",
    });
    await expect(store.verifyObject("users/verify/nothing-here.mp3", 1)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  }, 20000);

  it("honours response-content-disposition on playback downloads", async () => {
    const store = storage(supabaseEnv);
    const key = "users/disposition/track.mp3";
    const putUrl = await store.createUploadUrl(key, "audio/mpeg");
    await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "audio/mpeg" },
      body: new Uint8Array([9, 9]),
    });
    const getUrl = await store.createReadUrl(key, "Track Name.mp3");
    const res = await fetch(getUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("Track Name.mp3");
  }, 20000);

  it("runs a full multipart upload and aborts spare sessions", async () => {
    const store = storage(supabaseEnv);
    const key = "users/multipart/album.mp3";
    const partA = new Uint8Array(5).fill(1);
    const partB = new Uint8Array(3).fill(2);

    const uploadId = await store.createMultipartUpload(key, "audio/mpeg");
    expect(uploadId).toBeTruthy();

    const etags: { partNumber: number; etag: string }[] = [];
    for (const [i, part] of [partA, partB].entries()) {
      const partUrl = await store.createPartUrl(key, uploadId, i + 1, "audio/mpeg");
      const res = await fetch(partUrl, {
        method: "PUT",
        headers: { "Content-Type": "audio/mpeg" },
        body: part,
      });
      expect(res.status).toBe(200);
      const etag = res.headers.get("etag");
      expect(etag).toBeTruthy();
      etags.push({ partNumber: i + 1, etag: etag! });
    }

    await store.completeMultipartUpload(key, uploadId, etags);
    await store.verifyObject(key, partA.length + partB.length);

    const read = await fetch(await store.createReadUrl(key));
    expect(new Uint8Array(await read.arrayBuffer())).toEqual(
      new Uint8Array([...partA, ...partB]),
    );

    const spare = await store.createMultipartUpload(key, "audio/mpeg");
    await expect(store.abortMultipartUpload(key, spare)).resolves.toBeUndefined();
    await expect(store.abortMultipartUpload(key, spare)).resolves.toBeUndefined();
  }, 20000);

  it("maps invalid storage credentials to a fail-closed 502", async () => {
    const badStore = new S3Storage("supabase", {
      endpoint: MOCK_S3_ENDPOINT,
      region: MOCK_S3_REGION,
      bucket: MOCK_S3_BUCKET,
      accessKeyId: "wrong-access-key",
      secretAccessKey: "wrong-secret-key",
    });
    await expect(badStore.verifyObject("users/x/y.mp3", 4)).rejects.toMatchObject({
      status: 502,
      code: "STORAGE_ERROR",
    });
    // And an upload URL from bad credentials still cannot leak the (wrong)
    // secret — no credential material beyond the key id in the query.
    const url = await badStore.createUploadUrl("users/x/y.mp3", "audio/mpeg");
    expect(url).not.toContain("wrong-secret-key");
  }, 20000);

  it("unconfigured storage fails gracefully and delete stays best-effort", async () => {
    const unconfigured = new S3Storage("supabase", null);
    await expect(unconfigured.createUploadUrl("k", "audio/mpeg")).rejects.toMatchObject({
      status: 500,
      code: "STORAGE_NOT_CONFIGURED",
    });
    await expect(unconfigured.createReadUrl("k")).rejects.toMatchObject({
      code: "STORAGE_NOT_CONFIGURED",
    });
    await expect(unconfigured.verifyObject("k", 1)).rejects.toMatchObject({
      code: "STORAGE_NOT_CONFIGURED",
    });
    await expect(unconfigured.deleteObjects(["k"])).rejects.toMatchObject({
      code: "STORAGE_NOT_CONFIGURED",
    });
    await expect(unconfigured.deleteObject("k")).resolves.toBeUndefined();
  });

  it("batch-deletes objects (purge path)", async () => {
    const store = storage(supabaseEnv);
    const keys = ["users/purge/a.mp3", "users/purge/b.mp3"];
    for (const key of keys) {
      const putUrl = await store.createUploadUrl(key, "audio/mpeg");
      await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "audio/mpeg" },
        body: new Uint8Array([1]),
      });
      await store.verifyObject(key, 1);
    }
    await store.deleteObjects(keys);
    for (const key of keys) {
      await expect(store.verifyObject(key, 1)).rejects.toMatchObject({ status: 404 });
    }
    // Idempotent: deleting again is a no-op, not an error.
    await expect(store.deleteObjects(keys)).resolves.toBeUndefined();
  }, 20000);
});

describe("upload flow with the supabase provider", () => {
  const content = "supabase-payload-0123456789";
  let putUrl: string;
  let uploadId: string;
  let objectKey: string;
  let fileId: string;

  it("issues a presigned PUT at the Supabase endpoint with provider-neutral metadata", async () => {
    uploadId = crypto.randomUUID();
    const request = jsonRequest("/api/uploads/intent", {
      uploadId,
      name: "Provider Neutral.mp3",
      size: content.length,
      mime: "audio/mpeg",
      projectId: null,
      folderId: null,
    });
    const res = await createIntentHandler(
      supabaseCtx(request, owner),
      request,
      {},
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      putUrl: string;
      objectKey: string;
      mode: string;
      contentType: string;
    };
    putUrl = body.putUrl;
    objectKey = body.objectKey;

    expect(body.mode).toBe("single");
    expect(putUrl.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/`)).toBe(true);
    expect(objectKey).toBe(`users/${owner.id}/${uploadId}.mp3`);

    // Metadata is provider-independent: only the object key is persisted.
    // The presigned URL itself is the credential (and carries the key id by
    // S3 design); the secret key never appears in any response.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(MOCK_SECRET_KEY);
    expect(serialized).toContain(`users/${owner.id}/${uploadId}.mp3`);
  });

  it("completes after a real presigned PUT and stores provider-neutral file metadata", async () => {
    const put = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "audio/mpeg" },
      body: new TextEncoder().encode(content),
    });
    expect(put.status).toBe(200);

    const request = jsonRequest(`/api/uploads/${uploadId}/complete`, {});
    const res = await completeHandler(supabaseCtx(request, owner), request, {
      id: uploadId,
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      file: { id: string; objectKey: string; size: number };
      idempotent: boolean;
    };
    fileId = body.file.id;
    expect(body.idempotent).toBe(false);
    expect(body.file.size).toBe(content.length);

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(MOCK_SECRET_KEY);
    expect(serialized).not.toContain(MOCK_S3_ENDPOINT);

    const allFiles = await createDb(env as unknown as WorkerEnv)
      .select()
      .from(files);
    const row = allFiles.find((r) => r.id === fileId);
    expect(row).toBeTruthy();
    expect(row!.objectKey).toBe(objectKey);
  });

  it("leaves no completed D1 record when the object never reached storage", async () => {
    const failedId = crypto.randomUUID();
    const intentReq = jsonRequest("/api/uploads/intent", {
      uploadId: failedId,
      name: "Never Uploaded.mp3",
      size: content.length,
      mime: "audio/mpeg",
      projectId: null,
      folderId: null,
    });
    const intentRes = await createIntentHandler(
      supabaseCtx(intentReq, owner),
      intentReq,
      {},
    );
    expect(intentRes.status).toBe(201);

    // Complete without ever PUTting the object → verification fails closed.
    const completeReq = jsonRequest(`/api/uploads/${failedId}/complete`, {});
    await expect(
      completeHandler(supabaseCtx(completeReq, owner), completeReq, {
        id: failedId,
      }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });

    const db = createDb(env as unknown as WorkerEnv);
    const allFiles = await db.select().from(files);
    expect(allFiles.some((r) => r.id === failedId)).toBe(false);

    const allIntents = await db.select().from(uploadIntents);
    const intent = allIntents.find((r) => r.id === failedId);
    expect(intent?.status).toBe("pending");
    expect(intent?.fileId).toBeNull();
  });

  it("owner playback returns a Supabase URL without leaking credentials", async () => {
    const request = jsonRequest(`/api/files/${fileId}/playback`, {});
    const res = await playbackHandler(supabaseCtx(request, owner), request, {
      id: fileId,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; expiresAt: number };
    expect(body.url.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/`)).toBe(true);
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    expect(JSON.stringify(body)).not.toContain(MOCK_SECRET_KEY);
  });

  it("owner ZIP authorization returns Supabase URLs without leaking credentials", async () => {
    const request = jsonRequest("/api/downloads/authorize", { fileIds: [fileId] });
    const res = await authorizeDownloadsHandler(
      supabaseCtx(request, owner),
      request,
      {},
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entries: { id: string; url: string; path: string }[];
      archiveName: string;
    };
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0].url.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/`)).toBe(true);
    expect(body.entries[0].path).toBe("Provider Neutral.mp3");
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(MOCK_SECRET_KEY);
  });
});

describe("share playback with the supabase provider", () => {
  it("signs visitor playback from Supabase without exposing credentials", async () => {
    // Full setup runs inside the test (same isolated-storage context as the
    // worker request): project → folder → upload → enable share.
    const project = await api<{ project: { id: string } }>(
      "POST",
      "/api/projects",
      { name: "Supabase Share Album" },
    );
    expect(project.status).toBe(201);
    const folder = await api<{ folder: { id: string } }>("POST", "/api/folders", {
      name: "Shared For Supabase",
      projectId: project.body.project.id,
    });
    expect(folder.status, `folder create: ${JSON.stringify(folder.body)}`).toBe(201);
    const folderId = folder.body.folder.id;

    const content = "shared-supabase-bytes";
    const uploadId = `supashare${Date.now()}`;
    const intent = await api<{ objectKey: string }>(
      "POST",
      "/api/uploads/intent",
      {
        uploadId,
        name: "Shared Track.mp3",
        size: content.length,
        mime: "audio/mpeg",
        projectId: project.body.project.id,
        folderId,
      },
    );
    expect(intent.status, `intent: ${JSON.stringify(intent.body)}`).toBe(201);
    await env.BUCKET.put(intent.body.objectKey, content);
    const done = await api<{ file: { id: string } }>(
      "POST",
      `/api/uploads/${uploadId}/complete`,
      {},
    );
    expect(done.status, `complete: ${JSON.stringify(done.body)}`).toBe(201);
    const shareFileId = done.body.file.id;

    const share = await api<{ url: string }>(
      "PUT",
      `/api/folders/${folderId}/share`,
      { enabled: true },
    );
    expect(share.status).toBe(200);
    const token = share.body.url.split("/s/")[1];
    expect(token).toBeTruthy();

    // Playback signing runs on the Supabase provider against the mock S3.
    const request = jsonRequest(`/api/share/${token}/playback`, {
      fileId: shareFileId,
    });
    const res = await sharePlaybackHandler(supabaseBareCtx(request), request, {
      token,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; expiresAt: number };
    expect(body.url.startsWith(`${MOCK_S3_ENDPOINT}/${MOCK_S3_BUCKET}/`)).toBe(true);
    expect(body.url).toContain("X-Amz-Expires=300");
    expect(body.url).not.toContain(MOCK_SECRET_KEY);
    expect(JSON.stringify(body)).not.toContain(MOCK_SECRET_KEY);
  }, 30000);
});
