import { beforeAll, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import { api, BASE, bootstrapAndSignIn, currentCookies } from "./helpers";

/**
 * Phase B: anonymous password-protected folder sharing.
 *
 * Visitor requests go through shareRaw() (never the shared cookie jar) so
 * owner sessions and share grants stay strictly separated. Better Auth's
 * per-IP sign-in limiter does not apply here, but the durable unlock
 * limiter does: every rate-sensitive attempt pins an explicit IP.
 */

const SECRET_PASSWORD = "correct-horse-battery";
const NEW_PASSWORD = "brand-new-secret-pw";
const LOCKOUT_IP = "10.99.0.1";
const UNLOCK_IP = "10.99.0.2";
const NEWPW_IP = "10.99.0.3";
const REGEN_IP = "10.99.0.4";

interface ErrBody {
  error: { code: string; message: string };
}

interface ShareRes<T> {
  status: number;
  body: T;
  headers: Headers;
}

let ipSeq = 0;
function nextIp(): string {
  ipSeq += 1;
  return `10.88.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
}

/** Share-visitor request: explicit cookie/IP, never the owner jar. */
async function shareRaw<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  opts: { cookie?: string; ip?: string } = {},
): Promise<ShareRes<T>> {
  const headers: Record<string, string> = { origin: BASE };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (opts.cookie) headers["cookie"] = opts.cookie;
  if (opts.ip) headers["cf-connecting-ip"] = opts.ip;
  const res = await SELF.fetch(BASE + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, body: parsed as T, headers: res.headers };
}

function expectShareSecurityHeaders(res: ShareRes<unknown>): void {
  expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.headers.get("cache-control")).toBe("no-store");
}

let uploadSeq = 0;
async function uploadToFolder(
  name: string,
  folderId: string,
  projectId: string,
): Promise<string> {
  uploadSeq += 1;
  const uploadId = `shareup${uploadSeq}`;
  const content = `bytes-for-${name}`;
  const intent = await api<{ mode: string; objectKey: string }>(
    "POST",
    "/api/uploads/intent",
    {
      uploadId,
      name,
      size: content.length,
      mime: "audio/mpeg",
      projectId,
      folderId,
    },
  );
  expect(intent.status).toBe(201);
  await env.BUCKET.put(intent.body.objectKey, content);
  const done = await api<{ file: { id: string } }>(
    "POST",
    `/api/uploads/${uploadId}/complete`,
    {},
  );
  expect(done.status).toBe(201);
  return done.body.file.id;
}

let projectId: string;
let openFolderId: string;
let nestedFolderId: string;
let secretFolderId: string;
let outsideFolderId: string;
let openFileId: string;
let nestedFileId: string;
let secretFileId: string;
let outsideFileId: string;
let openToken: string;
let secretToken: string;
let secretCookie: string;

describe("folder sharing (Phase B)", () => {
  beforeAll(async () => {
    await bootstrapAndSignIn();

    const project = await api<{ project: { id: string } }>(
      "POST",
      "/api/projects",
      { name: "Share Album" },
    );
    expect(project.status).toBe(201);
    projectId = project.body.project.id;

    const open = await api<{ folder: { id: string } }>(
      "POST",
      "/api/folders",
      { name: "Open Folder", projectId },
    );
    expect(open.status).toBe(201);
    openFolderId = open.body.folder.id;

    const nested = await api<{ folder: { id: string } }>(
      "POST",
      "/api/folders",
      { name: "Disc 1", folderId: openFolderId },
    );
    expect(nested.status).toBe(201);
    nestedFolderId = nested.body.folder.id;

    const secret = await api<{ folder: { id: string } }>(
      "POST",
      "/api/folders",
      { name: "Secret Folder", projectId },
    );
    expect(secret.status).toBe(201);
    secretFolderId = secret.body.folder.id;

    const outside = await api<{ folder: { id: string } }>(
      "POST",
      "/api/folders",
      { name: "Outside Folder", projectId },
    );
    expect(outside.status).toBe(201);
    outsideFolderId = outside.body.folder.id;

    openFileId = await uploadToFolder("open-song.mp3", openFolderId, projectId);
    nestedFileId = await uploadToFolder(
      "nested-song.mp3",
      nestedFolderId,
      projectId,
    );
    secretFileId = await uploadToFolder(
      "secret-song.mp3",
      secretFolderId,
      projectId,
    );
    outsideFileId = await uploadToFolder(
      "outside-song.mp3",
      outsideFolderId,
      projectId,
    );
  });

  describe("owner share management", () => {
    it("reports an unshared folder as share: null", async () => {
      const res = await api<{ share: unknown }>(
        "GET",
        `/api/folders/${openFolderId}/share`,
      );
      expect(res.status).toBe(200);
      expect(res.body.share).toBeNull();
    });

    it("returns the raw token exactly once on first enable", async () => {
      const res = await api<{
        share: { active: boolean; hasPassword: boolean; allowDownloads: boolean; revoked: boolean };
        token: string;
        url: string;
      }>("PUT", `/api/folders/${openFolderId}/share`, { enabled: true });
      expect(res.status).toBe(200);
      expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      expect(res.body.url.endsWith(`/s/${res.body.token}`)).toBe(true);
      expect(res.body.share.active).toBe(true);
      expect(res.body.share.hasPassword).toBe(false);
      expect(res.body.share.allowDownloads).toBe(false);
      expect(res.body.share.revoked).toBe(false);
      openToken = res.body.token;
      expect(openToken).toBeTruthy();
    });

    it("never returns a raw token field from GET settings", async () => {
      const res = await api<Record<string, unknown>>(
        "GET",
        `/api/folders/${openFolderId}/share`,
      );
      expect(res.status).toBe(200);
      // No raw-token field, ever — but the owner can recover the URL.
      expect("token" in res.body).toBe(false);
      expect(typeof res.body.url).toBe("string");
      expect(String(res.body.url).endsWith(`/s/${openToken}`)).toBe(true);
      expect("token" in (res.body.share as object)).toBe(false);
    });

    it("denies anonymous share management", async () => {
      const put = await shareRaw<ErrBody>(
        "PUT",
        `/api/folders/${openFolderId}/share`,
        { enabled: false },
      );
      expect(put.status).toBe(401);
      const get = await shareRaw<ErrBody>(
        "GET",
        `/api/folders/${openFolderId}/share`,
      );
      expect(get.status).toBe(401);
    });
  });

  describe("open share anonymous access", () => {
    it("exposes folder metadata without a login", async () => {
      const res = await shareRaw<{
        folder: { name: string };
        passwordRequired: boolean;
        unlocked: boolean;
        allowDownloads: boolean;
      }>("GET", `/api/share/${openToken}`);
      expect(res.status).toBe(200);
      expect(res.body.folder.name).toBe("Open Folder");
      expect(res.body.passwordRequired).toBe(false);
      expect(res.body.unlocked).toBe(true);
      expect(res.body.allowDownloads).toBe(false);
    });

    it("lists only files inside the shared folder", async () => {
      const res = await shareRaw<{
        folders: Array<{ id: string; name: string }>;
        files: Array<{ id: string; name: string; durationMs: number | null }>;
      }>("GET", `/api/share/${openToken}/list`);
      expect(res.status).toBe(200);
      expect(res.body.folders.map((f) => f.name)).toEqual(["Disc 1"]);
      expect(res.body.files.map((f) => f.name)).toEqual(["open-song.mp3"]);
      expect(res.body.files[0].durationMs).toBeNull();
    });

    it("lists a nested folder inside the share", async () => {
      const res = await shareRaw<{ files: Array<{ name: string }> }>(
        "GET",
        `/api/share/${openToken}/list?folderId=${nestedFolderId}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.files.map((f) => f.name)).toEqual(["nested-song.mp3"]);
    });

    it("presigns playback without a login", async () => {
      const res = await shareRaw<{ url: string; expiresAt: number }>(
        "POST",
        `/api/share/${openToken}/playback`,
        { fileId: openFileId },
      );
      expect(res.status).toBe(200);
      expect(res.body.url).toContain("X-Amz-Signature");
      const ttl = res.body.expiresAt - Date.now();
      expect(ttl).toBeGreaterThan(290_000);
      expect(ttl).toBeLessThanOrEqual(301_000);
    });

    it("redirects stream requests", async () => {
      const res = await shareRaw(
        "GET",
        `/api/share/${openToken}/stream/${openFileId}`,
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toContain("X-Amz-Signature");
      expectShareSecurityHeaders(res);
    });

    it("blocks downloads until the owner enables them", async () => {
      const stream = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${openToken}/stream/${openFileId}?download=1`,
      );
      expect(stream.status).toBe(403);
      expect(stream.body.error.code).toBe("DOWNLOAD_NOT_ENABLED");
      const authorize = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/authorize`,
        { folderId: openFolderId },
      );
      expect(authorize.status).toBe(403);
      expect(authorize.body.error.code).toBe("DOWNLOAD_NOT_ENABLED");
    });

    it("rejects unlock on a passwordless share", async () => {
      const res = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/unlock`,
        { password: "irrelevant" },
      );
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("SHARE_NO_PASSWORD");
    });

    it("sets noindex security headers on share responses", async () => {
      const info = await shareRaw("GET", `/api/share/${openToken}`);
      expectShareSecurityHeaders(info);
    });

    it("returns a uniform 404 for guessed or malformed tokens", async () => {
      const guessed = await shareRaw<ErrBody>(
        "GET",
        "/api/share/guessed-token-123",
      );
      expect(guessed.status).toBe(404);
      expect(guessed.body.error.code).toBe("NOT_FOUND");
      expectShareSecurityHeaders(guessed);

      const long = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${"a".repeat(200)}`,
      );
      expect(long.status).toBe(404);
    });
  });

  describe("password-protected share", () => {
    it("creates a folder with a share in one request", async () => {
      const res = await api<{
        folder: { id: string };
        share: {
          active: boolean;
          hasPassword: boolean;
          allowDownloads: boolean;
          token: string;
          url: string;
        };
      }>("POST", "/api/folders", {
        name: "Secret Folder 2",
        projectId,
        share: { enabled: true, password: SECRET_PASSWORD },
      });
      expect(res.status).toBe(201);
      expect(res.body.share.active).toBe(true);
      expect(res.body.share.hasPassword).toBe(true);
      expect(res.body.share.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
      // Reuse the already-provisioned secret folder for the remaining tests;
      // drop the extra one from the tree.
      secretToken = res.body.share.token;
      const cleanup = await api(
        "DELETE",
        `/api/folders/${res.body.folder.id}`,
      );
      expect(cleanup.status).toBe(200);
    });

    it("enables password protection on the secret folder", async () => {
      const res = await api<{
        share: { hasPassword: boolean; active: boolean };
        token: string;
      }>("PUT", `/api/folders/${secretFolderId}/share`, { enabled: true });
      expect(res.status).toBe(200);
      expect(res.body.share.active).toBe(true);
      expect(res.body.share.hasPassword).toBe(false);
      secretToken = res.body.token;
      expect(secretToken).toBeTruthy();

      const pw = await api<{ share: { hasPassword: boolean } }>(
        "POST",
        `/api/folders/${secretFolderId}/share/password`,
        { password: SECRET_PASSWORD },
      );
      expect(pw.status).toBe(200);
      expect(pw.body.share.hasPassword).toBe(true);
    });

    it("asks visitors for the password", async () => {
      const info = await shareRaw<{
        folder: { name: string };
        passwordRequired: boolean;
        unlocked: boolean;
      }>("GET", `/api/share/${secretToken}`);
      expect(info.status).toBe(200);
      expect(info.body.folder.name).toBe("Secret Folder");
      expect(info.body.passwordRequired).toBe(true);
      expect(info.body.unlocked).toBe(false);
    });

    it("denies listing and playback before unlock", async () => {
      const list = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${secretToken}/list`,
      );
      expect(list.status).toBe(403);
      expect(list.body.error.code).toBe("PASSWORD_REQUIRED");
      const playback = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${secretToken}/playback`,
        { fileId: secretFileId },
      );
      expect(playback.status).toBe(403);
      expect(playback.body.error.code).toBe("PASSWORD_REQUIRED");
      expect(playback.headers.get("set-cookie")).toBeNull();
    });

    it("rejects a wrong password with 401", async () => {
      const res = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${secretToken}/unlock`,
        { password: "not-the-password" },
        { ip: nextIp() },
      );
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("INVALID_SHARE_PASSWORD");
      expect(res.headers.get("set-cookie")).toBeNull();
    });

    it("locks out after 10 failed unlocks from one IP", async () => {
      for (let i = 0; i < 10; i++) {
        const res = await shareRaw<ErrBody>(
          "POST",
          `/api/share/${secretToken}/unlock`,
          { password: "wrong-password-x" },
          { ip: LOCKOUT_IP },
        );
        expect(res.status).toBe(401);
      }
      // The 11th attempt is blocked before verification — even with the
      // correct password.
      const blocked = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${secretToken}/unlock`,
        { password: SECRET_PASSWORD },
        { ip: LOCKOUT_IP },
      );
      expect(blocked.status).toBe(429);
      expect(blocked.body.error.code).toBe("RATE_LIMITED");
      expect(blocked.headers.get("retry-after")).toBeTruthy();
    });

    it("unlocks with the correct password and scopes the cookie", async () => {
      const res = await shareRaw<{
        ok: boolean;
        expiresAt: string;
      }>(
        "POST",
        `/api/share/${secretToken}/unlock`,
        { password: SECRET_PASSWORD },
        { ip: UNLOCK_IP },
      );
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);

      const setCookie = res.headers.get("set-cookie") ?? "";
      expect(setCookie.startsWith("share_")).toBe(true);
      expect(setCookie).toContain("Path=/api/share/");
      expect(setCookie).toContain("Max-Age=604800");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("SameSite=Lax");
      expect(setCookie).not.toContain("Secure");

      const delta = Date.parse(res.body.expiresAt) - Date.now();
      const week = 7 * 24 * 60 * 60 * 1000;
      expect(delta).toBeGreaterThan(week - 120_000);
      expect(delta).toBeLessThanOrEqual(week + 60_000);

      // Cookie value captured for later tests (share-visitor only).
      secretCookie = setCookie.split(";")[0].trim();
      expect(secretCookie).toContain("=");
    });

    it("accepts the grant cookie for listing and playback", async () => {
      const info = await shareRaw<{
        passwordRequired: boolean;
        unlocked: boolean;
      }>("GET", `/api/share/${secretToken}`, undefined, {
        cookie: secretCookie,
      });
      expect(info.status).toBe(200);
      expect(info.body.passwordRequired).toBe(true);
      expect(info.body.unlocked).toBe(true);

      const list = await shareRaw<{ files: Array<{ name: string }> }>(
        "GET",
        `/api/share/${secretToken}/list`,
        undefined,
        { cookie: secretCookie },
      );
      expect(list.status).toBe(200);
      expect(list.body.files.map((f) => f.name)).toEqual(["secret-song.mp3"]);

      const playback = await shareRaw<{ url: string }>(
        "POST",
        `/api/share/${secretToken}/playback`,
        { fileId: secretFileId },
        { cookie: secretCookie },
      );
      expect(playback.status).toBe(200);
      expect(playback.body.url).toContain("X-Amz-Signature");
    });
  });

  describe("password change revokes existing grants", () => {
    it("changes the share password", async () => {
      const res = await api<{ share: { hasPassword: boolean } }>(
        "POST",
        `/api/folders/${secretFolderId}/share/password`,
        { password: NEW_PASSWORD },
      );
      expect(res.status).toBe(200);
      expect(res.body.share.hasPassword).toBe(true);
    });

    it("invalidates the old grant cookie immediately", async () => {
      const res = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${secretToken}/list`,
        undefined,
        { cookie: secretCookie },
      );
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("PASSWORD_REQUIRED");
    });

    it("unlocks again with the new password", async () => {
      const res = await shareRaw<{ ok: boolean }>(
        "POST",
        `/api/share/${secretToken}/unlock`,
        { password: NEW_PASSWORD },
        { ip: NEWPW_IP },
      );
      expect(res.status).toBe(200);
      secretCookie = (res.headers.get("set-cookie") ?? "").split(";")[0].trim();

      const list = await shareRaw("GET", `/api/share/${secretToken}/list`, undefined, {
        cookie: secretCookie,
      });
      expect(list.status).toBe(200);
    });
  });

  describe("owner bypass", () => {
    it("lets the owner read their own share without unlocking", async () => {
      const ownerCookie = currentCookies();
      expect(ownerCookie).toContain("=");

      const info = await shareRaw<{
        passwordRequired: boolean;
        unlocked: boolean;
      }>("GET", `/api/share/${secretToken}`, undefined, {
        cookie: ownerCookie,
      });
      expect(info.status).toBe(200);
      expect(info.body.passwordRequired).toBe(false);
      expect(info.body.unlocked).toBe(true);

      const list = await shareRaw<{ files: Array<{ name: string }> }>(
        "GET",
        `/api/share/${secretToken}/list`,
        undefined,
        { cookie: ownerCookie },
      );
      expect(list.status).toBe(200);
      expect(list.body.files.map((f) => f.name)).toEqual(["secret-song.mp3"]);
    });
  });

  describe("revoke and regenerate", () => {
    it("revokes the link and kills all sessions", async () => {
      const res = await api<{
        share: { revoked: boolean; active: boolean };
      }>("POST", `/api/folders/${secretFolderId}/share/revoke`, {});
      expect(res.status).toBe(200);
      expect(res.body.share.revoked).toBe(true);
      expect(res.body.share.active).toBe(false);
    });

    it("returns 404 for the revoked token and old grants", async () => {
      const info = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${secretToken}`,
      );
      expect(info.status).toBe(404);
      const list = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${secretToken}/list`,
        undefined,
        { cookie: secretCookie },
      );
      expect(list.status).toBe(404);
    });

    it("regenerate mints a fresh token and revokes the old one", async () => {
      const previousToken = secretToken;
      const res = await api<{
        share: { active: boolean; revoked: boolean };
        token: string;
        url: string;
      }>("POST", `/api/folders/${secretFolderId}/share/regenerate`, {});
      expect(res.status).toBe(200);
      expect(res.body.token).not.toBe(previousToken);
      expect(res.body.share.active).toBe(true);
      expect(res.body.share.revoked).toBe(false);
      expect(res.body.url.endsWith(`/s/${res.body.token}`)).toBe(true);
      secretToken = res.body.token;

      const old = await shareRaw<ErrBody>("GET", `/api/share/${previousToken}`);
      expect(old.status).toBe(404);

      const fresh = await shareRaw<{
        passwordRequired: boolean;
      }>("GET", `/api/share/${secretToken}`);
      expect(fresh.status).toBe(200);
      expect(fresh.body.passwordRequired).toBe(true);
    });

    it("requires a fresh unlock after regeneration", async () => {
      const stale = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${secretToken}/list`,
        undefined,
        { cookie: secretCookie },
      );
      expect(stale.status).toBe(403);
      expect(stale.body.error.code).toBe("PASSWORD_REQUIRED");

      const res = await shareRaw<{ ok: boolean }>(
        "POST",
        `/api/share/${secretToken}/unlock`,
        { password: NEW_PASSWORD },
        { ip: REGEN_IP },
      );
      expect(res.status).toBe(200);
      secretCookie = (res.headers.get("set-cookie") ?? "").split(";")[0].trim();

      const list = await shareRaw("GET", `/api/share/${secretToken}/list`, undefined, {
        cookie: secretCookie,
      });
      expect(list.status).toBe(200);
    });
  });

  describe("subtree enforcement", () => {
    it("never exposes files outside the shared subtree", async () => {
      const playback = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/playback`,
        { fileId: outsideFileId },
      );
      expect(playback.status).toBe(404);

      const list = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${openToken}/list?folderId=${outsideFolderId}`,
      );
      expect(list.status).toBe(404);
    });

    it("ends access the moment a file leaves the subtree", async () => {
      const moved = await api(
        "PATCH",
        `/api/files/${openFileId}`,
        { folderId: outsideFolderId },
      );
      expect(moved.status).toBe(200);

      const gone = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/playback`,
        { fileId: openFileId },
      );
      expect(gone.status).toBe(404);

      const list = await shareRaw<{ files: Array<{ name: string }> }>(
        "GET",
        `/api/share/${openToken}/list`,
      );
      expect(list.status).toBe(200);
      expect(list.body.files.map((f) => f.name)).toEqual([]);

      const back = await api(
        "PATCH",
        `/api/files/${openFileId}`,
        { folderId: openFolderId },
      );
      expect(back.status).toBe(200);

      const again = await shareRaw<{ url: string }>(
        "POST",
        `/api/share/${openToken}/playback`,
        { fileId: openFileId },
      );
      expect(again.status).toBe(200);
      expect(again.body.url).toContain("X-Amz-Signature");
    });
  });

  describe("downloads", () => {
    it("enables downloads on the open share", async () => {
      const res = await api<{ share: { allowDownloads: boolean } }>(
        "PUT",
        `/api/folders/${openFolderId}/share`,
        { allowDownloads: true },
      );
      expect(res.status).toBe(200);
      expect(res.body.share.allowDownloads).toBe(true);

      const info = await shareRaw<{ allowDownloads: boolean }>(
        "GET",
        `/api/share/${openToken}`,
      );
      expect(info.body.allowDownloads).toBe(true);
    });

    it("serves download streams with a disposition", async () => {
      const res = await shareRaw(
        "GET",
        `/api/share/${openToken}/stream/${openFileId}?download=1`,
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toContain("response-content-disposition");
    });

    it("authorizes a folder ZIP with root-relative paths", async () => {
      const res = await shareRaw<{
        entries: Array<{ id: string; path: string; url: string; size: number }>;
        archiveName: string;
        totalBytes: number;
      }>("POST", `/api/share/${openToken}/authorize`, {
        folderId: openFolderId,
      });
      expect(res.status).toBe(200);
      expect(res.body.archiveName).toBe("Open Folder");
      expect(res.body.entries).toHaveLength(2);
      const paths = res.body.entries.map((e) => e.path).sort();
      expect(paths).toEqual([
        "Open Folder/Disc 1/nested-song.mp3",
        "Open Folder/open-song.mp3",
      ]);
      for (const entry of res.body.entries) {
        expect(entry.url).toContain("X-Amz-Signature");
      }
      expect(res.body.totalBytes).toBe(
        res.body.entries.reduce((sum, e) => sum + e.size, 0),
      );
      expect(res.body.totalBytes).toBeGreaterThan(0);
    });

    it("authorizes explicit file ids inside the share", async () => {
      const res = await shareRaw<{
        entries: Array<{ path: string }>;
      }>("POST", `/api/share/${openToken}/authorize`, {
        fileIds: [openFileId, nestedFileId],
      });
      expect(res.status).toBe(200);
      expect(res.body.entries).toHaveLength(2);
      expect(res.body.entries.map((e) => e.path).sort()).toEqual([
        "Open Folder/Disc 1/nested-song.mp3",
        "Open Folder/open-song.mp3",
      ]);
    });

    it("refuses ZIP authorization for out-of-share selections", async () => {
      const byFolder = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/authorize`,
        { folderId: outsideFolderId },
      );
      expect(byFolder.status).toBe(404);

      const byIds = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/authorize`,
        { fileIds: [outsideFileId] },
      );
      expect(byIds.status).toBe(404);
      expect(JSON.stringify(byIds.body)).not.toContain("X-Amz-Signature");
    });
  });

  describe("disable and re-enable", () => {
    it("disabling kills the link without destroying the token", async () => {
      const res = await api<{ share: { enabled: boolean; active: boolean } }>(
        "PUT",
        `/api/folders/${openFolderId}/share`,
        { enabled: false },
      );
      expect(res.status).toBe(200);
      expect(res.body.share.enabled).toBe(false);
      expect(res.body.share.active).toBe(false);

      const info = await shareRaw<ErrBody>("GET", `/api/share/${openToken}`);
      expect(info.status).toBe(404);
    });

    it("re-enabling revives the same token", async () => {
      const res = await api<Record<string, unknown>>(
        "PUT",
        `/api/folders/${openFolderId}/share`,
        { enabled: true },
      );
      expect(res.status).toBe(200);
      // Row already has a live token — no silent rotation.
      expect("token" in res.body).toBe(false);

      const info = await shareRaw<{ folder: { name: string } }>(
        "GET",
        `/api/share/${openToken}`,
      );
      expect(info.status).toBe(200);
      expect(info.body.folder.name).toBe("Open Folder");
    });
  });

  describe("anonymous write denial", () => {
    it("rejects anonymous share management and folder writes", async () => {
      const settings = await shareRaw<ErrBody>(
        "PUT",
        `/api/folders/${openFolderId}/share`,
        { enabled: false },
      );
      expect(settings.status).toBe(401);

      const password = await shareRaw<ErrBody>(
        "POST",
        `/api/folders/${openFolderId}/share/password`,
        { password: "sneaky-password-1" },
      );
      expect(password.status).toBe(401);

      const folder = await shareRaw<ErrBody>("POST", "/api/folders", {
        name: "sneaky",
        projectId,
      });
      expect(folder.status).toBe(401);
    });
  });
});
