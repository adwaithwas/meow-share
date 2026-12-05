import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { api, bootstrapAndSignIn, fetchWithSession, raw } from "./helpers";
import type {
  AuthorizeDownloadsResponse,
  ListResponse,
  PlaybackResponse,
  ProjectDTO,
  StorageStats,
  TrashResponse,
  UploadIntentResponse,
  UploadCompleteResponse,
} from "../src/lib/types";

interface ErrorBody {
  error: { code: string; message: string };
}

let projectId = "";
let rootFolderId = "";
let nestedFolderId = "";
let fileId = "";
let objectKey = "";
let ownerId = "";

const CONTENT = "meow-meow-audio-bytes-0123456789";
const UPLOAD_ID = "test-upload-001";

beforeAll(async () => {
  await bootstrapAndSignIn();
  const me = await api<{ user: { id: string } }>("GET", "/api/me");
  expect(me.status).toBe(200);
  ownerId = me.body.user.id;
});

describe("session & bootstrap", () => {
  it("serves health without auth", async () => {
    const res = await raw<{ ok: boolean }>("GET", "/api/health");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it("rejects unauthenticated API access", async () => {
    const res = await raw<ErrorBody>("GET", "/api/list");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("refuses a wrong bootstrap secret", async () => {
    const res = await raw<ErrorBody>(
      "POST",
      "/api/bootstrap",
      { email: "x@example.com", password: "long-enough-pass" },
      { "x-bootstrap-secret": "wrong" },
    );
    expect(res.status).toBe(403);
  });

  it("refuses bootstrap once an owner exists", async () => {
    const res = await api<ErrorBody>(
      "POST",
      "/api/bootstrap",
      {
        username: "secondowner",
        email: "owner@example.com",
        password: "long-enough-pass",
      },
      { "x-bootstrap-secret": "test-bootstrap-secret" },
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ALREADY_PROVISIONED");
  });
});

describe("projects & folders", () => {
  it("creates a project", async () => {
    const res = await api<{ project: ProjectDTO }>("POST", "/api/projects", {
      name: "Album One",
      description: "first",
    });
    expect(res.status).toBe(201);
    expect(res.body.project.name).toBe("Album One");
    projectId = res.body.project.id;
  });

  it("lists the project with counts", async () => {
    const res = await api<{ projects: ProjectDTO[] }>("GET", "/api/projects");
    const found = res.body.projects.find((p) => p.id === projectId);
    expect(found).toBeTruthy();
    expect(found?.fileCount).toBe(0);
  });

  it("creates nested folders", async () => {
    const root = await api<{ folder: { id: string } }>("POST", "/api/folders", {
      name: "Tracks",
      projectId,
    });
    expect(root.status).toBe(201);
    rootFolderId = root.body.folder.id;

    const nested = await api<{ folder: { id: string } }>(
      "POST",
      "/api/folders",
      { name: "Take 1", folderId: rootFolderId },
    );
    expect(nested.status).toBe(201);
    nestedFolderId = nested.body.folder.id;
  });

  it("rejects moving a folder into its own descendant", async () => {
    const res = await api<ErrorBody>("PATCH", `/api/folders/${rootFolderId}`, {
      folderId: nestedFolderId,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/descendant/);
  });

  it("lists the project root with breadcrumbs", async () => {
    const res = await api<ListResponse>(
      "GET",
      `/api/list?projectId=${projectId}`,
    );
    expect(res.body.breadcrumbs.map((b) => b.name)).toEqual([
      "Home",
      "Album One",
    ]);
    expect(res.body.folders.map((f) => f.name)).toContain("Tracks");
  });
});

describe("upload lifecycle", () => {
  it("issues a single-shot intent", async () => {
    const res = await api<UploadIntentResponse>("POST", "/api/uploads/intent", {
      uploadId: UPLOAD_ID,
      name: "song one.mp3",
      size: CONTENT.length,
      mime: "audio/mpeg",
      projectId,
    });
    expect(res.status).toBe(201);
    expect(res.body.mode).toBe("single");
    expect(res.body.putUrl).toContain("r2.cloudflarestorage.com");
    expect(res.body.putUrl).toContain("X-Amz-Signature");
    expect(res.body.objectKey).toContain(`users/${ownerId}/`);
    objectKey = res.body.objectKey;
  });

  it("re-issues the same intent idempotently", async () => {
    const res = await api<UploadIntentResponse>("POST", "/api/uploads/intent", {
      uploadId: UPLOAD_ID,
      name: "song one.mp3",
      size: CONTENT.length,
      mime: "audio/mpeg",
      projectId,
    });
    expect(res.status).toBe(200);
    expect(res.body.objectKey).toBe(objectKey);
  });

  it("completes after the bytes land in R2", async () => {
    // Simulate the browser's presigned PUT with a direct binding write —
    // the real signed-URL path needs live R2 credentials (see report).
    await env.BUCKET.put(objectKey, CONTENT);

    const res = await api<UploadCompleteResponse>(
      "POST",
      `/api/uploads/${UPLOAD_ID}/complete`,
      {},
    );
    expect(res.status).toBe(201);
    expect(res.body.idempotent).toBe(false);
    expect(res.body.file.name).toBe("song one.mp3");
    expect(res.body.file.size).toBe(CONTENT.length);
    expect(res.body.file.projectId).toBe(projectId);
    fileId = res.body.file.id;
  });

  it("is idempotent on completion retries", async () => {
    const res = await api<UploadCompleteResponse>(
      "POST",
      `/api/uploads/${UPLOAD_ID}/complete`,
      {},
    );
    expect(res.status).toBe(200);
    expect(res.body.idempotent).toBe(true);
    expect(res.body.file.id).toBe(fileId);
  });

  it("rejects unknown intents", async () => {
    const res = await api<ErrorBody>(
      "POST",
      "/api/uploads/no-such-id-xx/complete",
      {},
    );
    expect(res.status).toBe(404);
  });
});

describe("listing, search & recent", () => {
  it("shows the file in the project root", async () => {
    const res = await api<ListResponse>(
      "GET",
      `/api/list?projectId=${projectId}`,
    );
    expect(res.body.files.map((f) => f.name)).toEqual(["song one.mp3"]);
  });

  it("finds the file by search", async () => {
    const res = await api<{
      files: { id: string }[];
      locations: Record<string, string>;
    }>("GET", "/api/search?q=song");
    expect(res.body.files.map((f) => f.id)).toContain(fileId);
    expect(res.body.locations[`file:${fileId}`]).toBe("Home / Album One");
  });

  it("includes the file in recents", async () => {
    const res = await api<{ files: { id: string }[] }>("GET", "/api/recent");
    expect(res.body.files.map((f) => f.id)).toContain(fileId);
  });

  it("renames a file and keeps the title in sync", async () => {
    const res = await api<{ file: { name: string; title: string } }>(
      "PATCH",
      `/api/files/${fileId}`,
      { name: "song one (master).mp3" },
    );
    expect(res.status).toBe(200);
    expect(res.body.file.title).toBe("song one (master).mp3");
    // restore the original name for later assertions
    await api("PATCH", `/api/files/${fileId}`, { name: "song one.mp3" });
  });
});

describe("playback & downloads", () => {
  it("returns a short-lived signed playback url", async () => {
    const res = await api<PlaybackResponse>(
      "POST",
      `/api/files/${fileId}/playback`,
    );
    expect(res.status).toBe(200);
    expect(res.body.url).toContain("X-Amz-Signature");
    expect(res.body.url).toContain("X-Amz-Expires=300");
    expect(res.body.expiresAt).toBeGreaterThan(Date.now());
    expect(res.body.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000 + 1000);
  });

  it("redirects stream requests with download disposition", async () => {
    const res = await fetchWithSession(
      `/api/files/${fileId}/stream?download=1`,
      { redirect: "manual" },
    );
    expect(res.status).toBe(302);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("X-Amz-Signature");
    expect(location).toContain("response-content-disposition");
    // The original file name is carried in the disposition (aws4fetch may
    // encode the space as "+" or "%20" depending on the query builder).
    expect(location).toContain("one.mp3");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("authorizes container ZIP downloads with relative paths", async () => {
    const res = await api<AuthorizeDownloadsResponse>(
      "POST",
      "/api/downloads/authorize",
      { folderId: rootFolderId },
    );
    // The file still lives in the project root, not the folder: nothing there.
    expect(res.status).toBe(400);

    const withFile = await api<AuthorizeDownloadsResponse>(
      "POST",
      "/api/downloads/authorize",
      { fileIds: [fileId] },
    );
    expect(withFile.status).toBe(200);
    expect(withFile.body.entries).toHaveLength(1);
    expect(withFile.body.entries[0].path).toBe("song one.mp3");
    expect(withFile.body.entries[0].url).toContain("X-Amz-Signature");
    expect(withFile.body.totalBytes).toBe(CONTENT.length);
  });
});

describe("storage quota", () => {
  it("counts live files", async () => {
    const res = await api<StorageStats>("GET", "/api/storage");
    expect(res.status).toBe(200);
    expect(res.body.activeBytes).toBe(CONTENT.length);
    expect(res.body.activeFileCount).toBe(1);
    expect(res.body.source).toBe("app-estimate");
  });

  it("rejects new uploads past the ceiling", async () => {
    const phantomKey = `users/${ownerId}/phantom`;
    await env.DB.prepare(
      `INSERT INTO files (id, owner_id, upload_id, project_id, folder_id, name, title, object_key, size, mime, created_at, updated_at, deleted_at)
       VALUES ('phantom-file-1', ?, NULL, NULL, NULL, 'huge.bin', 'huge.bin', ?, 9000000000, 'application/octet-stream', ?, ?, NULL)`,
    )
      .bind(ownerId, phantomKey, Date.now(), Date.now())
      .run();

    const res = await api<ErrorBody>("POST", "/api/uploads/intent", {
      uploadId: "blocked-upload-1",
      name: "blocked.mp3",
      size: 1024,
      mime: "audio/mpeg",
    });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("QUOTA_EXCEEDED");

    await env.DB.prepare(`DELETE FROM files WHERE id = 'phantom-file-1'`).run();
  });

  it("ignores expired pending intents when counting", async () => {
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO upload_intents (id, owner_id, object_key, file_name, mime, expected_size, reserved_bytes, project_id, folder_id, mode, multipart_id, status, file_id, created_at, expires_at, completed_at)
       VALUES ('expired-pending-1', ?, ?, 'old.mp3', 'audio/mpeg', 5000, 5000, NULL, NULL, 'single', NULL, 'pending', NULL, ?, ?, NULL)`,
    )
      .bind(ownerId, `users/${ownerId}/expired`, now - 100_000, now - 60_000).run();

    const res = await api<StorageStats>("GET", "/api/storage");
    expect(res.body.pendingBytes).toBe(0);
    expect(res.body.countedBytes).toBe(CONTENT.length);

    await env.DB.prepare(
      `DELETE FROM upload_intents WHERE id = 'expired-pending-1'`,
    ).run();
  });
});

describe("file moves", () => {
  it("moves the file into a folder and back", async () => {
    const into = await api<{ file: { folderId: string | null } }>(
      "PATCH",
      `/api/files/${fileId}`,
      { folderId: rootFolderId },
    );
    expect(into.status).toBe(200);
    expect(into.body.file.folderId).toBe(rootFolderId);

    const inFolder = await api<ListResponse>(
      "GET",
      `/api/list?folderId=${rootFolderId}`,
    );
    expect(inFolder.body.files.map((f) => f.id)).toContain(fileId);
    expect(inFolder.body.breadcrumbs.map((b) => b.name)).toEqual([
      "Home",
      "Album One",
      "Tracks",
    ]);

    const back = await api<{ file: { folderId: string | null } }>(
      "PATCH",
      `/api/files/${fileId}`,
      { projectId, folderId: null },
    );
    expect(back.status).toBe(200);
    expect(back.body.file.folderId).toBeNull();
  });
});

describe("trash & purge", () => {
  it("soft-deletes the file (still counted)", async () => {
    const del = await api("DELETE", `/api/files/${fileId}`);
    expect(del.status).toBe(200);

    const list = await api<ListResponse>(
      "GET",
      `/api/list?projectId=${projectId}`,
    );
    expect(list.body.files).toHaveLength(0);

    const trash = await api<TrashResponse>("GET", "/api/trash");
    expect(trash.body.files.map((f) => f.id)).toContain(fileId);

    const stats = await api<StorageStats>("GET", "/api/storage");
    expect(stats.body.trashedBytes).toBe(CONTENT.length);
    expect(stats.body.activeBytes).toBe(0);
  });

  it("restores the file", async () => {
    const res = await api("POST", "/api/trash/restore", {
      type: "file",
      id: fileId,
    });
    expect(res.status).toBe(200);
    const list = await api<ListResponse>(
      "GET",
      `/api/list?projectId=${projectId}`,
    );
    expect(list.body.files.map((f) => f.id)).toContain(fileId);
  });

  it("permanently deletes the file and its object", async () => {
    await api("DELETE", `/api/files/${fileId}`);
    const res = await api("DELETE", `/api/trash/file/${fileId}`);
    expect(res.status).toBe(200);

    expect(await env.BUCKET.head(objectKey)).toBeNull();

    const trash = await api<TrashResponse>("GET", "/api/trash");
    expect(trash.body.files.map((f) => f.id)).not.toContain(fileId);

    const gone = await api<ErrorBody>("DELETE", `/api/files/${fileId}`);
    expect(gone.status).toBe(404);
  });
});

describe("project trash & restore", () => {
  it("soft-deletes the project with its folders", async () => {
    const res = await api("DELETE", `/api/projects/${projectId}`);
    expect(res.status).toBe(200);

    const list = await api<{ projects: ProjectDTO[] }>("GET", "/api/projects");
    expect(list.body.projects.map((p) => p.id)).not.toContain(projectId);

    const trash = await api<TrashResponse>("GET", "/api/trash");
    expect(trash.body.projects.map((p) => p.id)).toContain(projectId);
    // Trash shows top-level trashed items only: the nested folder is inside
    // the trashed root folder, so it is restored/purged along with it.
    expect(trash.body.folders.map((f) => f.id)).toContain(rootFolderId);
    expect(trash.body.folders.map((f) => f.id)).not.toContain(nestedFolderId);
  });

  it("restores the project subtree", async () => {
    const res = await api("POST", "/api/trash/restore", {
      type: "project",
      id: projectId,
    });
    expect(res.status).toBe(200);

    const list = await api<{ projects: ProjectDTO[] }>("GET", "/api/projects");
    expect(list.body.projects.map((p) => p.id)).toContain(projectId);

    const folders = await api<ListResponse>(
      "GET",
      `/api/list?projectId=${projectId}`,
    );
    expect(folders.body.folders.map((f) => f.name)).toContain("Tracks");
  });

  it("purges the project and cascades rows", async () => {
    await api("DELETE", `/api/projects/${projectId}`);
    const res = await api("DELETE", `/api/trash/project/${projectId}`);
    expect(res.status).toBe(200);

    const rows = await env.DB.prepare(
      `SELECT id FROM folders WHERE id = ?`,
    )
      .bind(rootFolderId)
      .all();
    expect(rows.results).toHaveLength(0);
  });
});
