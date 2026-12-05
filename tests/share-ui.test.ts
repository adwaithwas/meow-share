import { beforeAll, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import { api, BASE, bootstrapAndSignIn, raw } from "./helpers";
import {
  friendlyShareError,
  isGateCode,
  isLinkGoneCode,
} from "../src/lib/shareError";

/**
 * Phase C: the public share experience from the outside in.
 *
 * - The /s/:token route serves the SPA shell with no session at all.
 * - The API gate (info/list/unlock/playback/authorize/stream) is exercised
 *   exactly the way the anonymous page uses it: shareRaw() never sends the
 *   owner cookie jar, and every rate-sensitive attempt pins an explicit IP.
 * - Owner-only APIs stay 401 for visitors, even with a valid share grant.
 */

const OPEN_PASSWORDLESS = "share-ui-open-folder";
const LOCKED_FOLDER = "Locked Mix";
const SECRET_PASSWORD = "share-ui-secret-pw";
const NEW_PASSWORD = "rotated-share-pw-9";
const GATE_IP = "10.77.0.1";
const UNLOCK_IP = "10.77.0.2";
const REUNLOCK_IP = "10.77.0.3";

interface ErrBody {
  error: { code: string; message: string };
}

interface ShareRes<T> {
  status: number;
  body: T;
  headers: Headers;
}

interface ShareInfoBody {
  folder: { id: string; name: string };
  passwordRequired: boolean;
  unlocked: boolean;
  allowDownloads: boolean;
}

interface ShareListBody {
  folders: { id: string; name: string; updatedAt: number }[];
  files: {
    id: string;
    name: string;
    title: string;
    size: number;
    mime: string;
    durationMs: number | null;
  }[];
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

function getSetCookies(headers: Headers): string[] {
  const withSet = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof withSet.getSetCookie === "function") return withSet.getSetCookie();
  const single = headers.get("set-cookie");
  return single ? [single] : [];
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
): Promise<{ fileId: string; content: string }> {
  uploadSeq += 1;
  const uploadId = `shareui${uploadSeq}`;
  const content = `bytes-for-${name}-${uploadSeq}`;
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
  return { fileId: done.body.file.id, content };
}

let projectId: string;
let openFolderId: string;
let nestedFolderId: string;
let openToken: string;
let pwFolderId: string;
let pwToken: string;
let fileId: string;
let fileContent: string;
let lockedFileId: string;
let visitorCookie: string;

describe("public share page (Phase C)", () => {
  beforeAll(async () => {
    await bootstrapAndSignIn();

    const project = await api<{ project: { id: string } }>(
      "POST",
      "/api/projects",
      { name: "Share UI Album" },
    );
    expect(project.status).toBe(201);
    projectId = project.body.project.id;

    const open = await api<{
      folder: { id: string };
      share?: { token?: string };
    }>("POST", "/api/folders", {
      name: OPEN_PASSWORDLESS,
      projectId,
      share: { enabled: true, allowDownloads: false },
    });
    expect(open.status).toBe(201);
    openFolderId = open.body.folder.id;
    expect(open.body.share?.token).toBeTruthy();
    openToken = open.body.share!.token!;

    const nested = await api<{ folder: { id: string } }>(
      "POST",
      "/api/folders",
      { name: "Nested", projectId, folderId: openFolderId },
    );
    expect(nested.status).toBe(201);
    nestedFolderId = nested.body.folder.id;

    const locked = await api<{
      folder: { id: string };
      share?: { token?: string };
    }>("POST", "/api/folders", {
      name: LOCKED_FOLDER,
      projectId,
      share: { enabled: true, password: SECRET_PASSWORD },
    });
    expect(locked.status).toBe(201);
    pwFolderId = locked.body.folder.id;
    expect(locked.body.share?.token).toBeTruthy();
    pwToken = locked.body.share!.token!;

    const up = await uploadToFolder(
      "Skyline.mp3",
      openFolderId,
      projectId,
    );
    fileId = up.fileId;
    fileContent = up.content;

    const lockedUp = await uploadToFolder(
      "Hidden Track.mp3",
      pwFolderId,
      projectId,
    );
    lockedFileId = lockedUp.fileId;
  });

  describe("route & auth boundary", () => {
    it("serves the SPA shell for /s/:token with no session", async () => {
      const res = await SELF.fetch(`${BASE}/s/${openToken}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain('id="root"');
      // index.html ships noindex + no-referrer so share pages (and the
      // owner app) never leak into search engines or send referrers.
      expect(html).toContain('name="robots"');
      expect(html).toContain("noindex, nofollow, noarchive");
      expect(html).toContain('name="referrer"');
      expect(html).toContain('content="no-referrer"');
    });

    it("still serves the shell for an unknown token (gone-state is client-side)", async () => {
      const res = await SELF.fetch(`${BASE}/s/not-a-real-token`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(await res.text()).toContain('id="root"');
    });

    it("owner APIs stay 401 for unauthenticated visitors", async () => {
      expect((await raw("GET", "/api/me")).status).toBe(401);
      expect((await raw("GET", "/api/projects")).status).toBe(401);
      expect(
        (await raw("POST", "/api/folders", { name: "nope", projectId })).status,
      ).toBe(401);
    });

    it("share API responses carry the security headers", async () => {
      const info = await shareRaw<ShareInfoBody>(
        "GET",
        `/api/share/${openToken}`,
      );
      expect(info.status).toBe(200);
      expectShareSecurityHeaders(info);

      const list = await shareRaw<ShareListBody>(
        "GET",
        `/api/share/${openToken}/list`,
      );
      expect(list.status).toBe(200);
      expectShareSecurityHeaders(list);
    });
  });

  describe("password gate & visitor session", () => {
    it("info reports the lock state and folder name", async () => {
      const res = await shareRaw<ShareInfoBody>(
        "GET",
        `/api/share/${pwToken}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.folder.name).toBe(LOCKED_FOLDER);
      expect(res.body.passwordRequired).toBe(true);
      expect(res.body.unlocked).toBe(false);
      expect(res.body.allowDownloads).toBe(false);
      expectShareSecurityHeaders(res);
    });

    it("list is refused before unlocking", async () => {
      const res = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${pwToken}/list`,
      );
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("PASSWORD_REQUIRED");
      expectShareSecurityHeaders(res);
    });

    it("a wrong password is refused with INVALID_SHARE_PASSWORD", async () => {
      const res = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${pwToken}/unlock`,
        { password: "definitely-wrong-pw" },
        { ip: GATE_IP },
      );
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe("INVALID_SHARE_PASSWORD");
    });

    it("the correct password unlocks and sets a 7-day share cookie", async () => {
      const res = await shareRaw<{ ok: boolean; expiresAt: string }>(
        "POST",
        `/api/share/${pwToken}/unlock`,
        { password: SECRET_PASSWORD },
        { ip: UNLOCK_IP },
      );
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      expectShareSecurityHeaders(res);

      const setCookies = getSetCookies(res.headers);
      const grant = setCookies.find((c) => c.startsWith("share_"));
      expect(grant).toBeTruthy();
      expect(grant).toContain("Path=/api/share/");
      expect(grant).toContain("Max-Age=604800");
      expect(grant).toContain("HttpOnly");
      expect(grant).toContain("SameSite=Lax");
      // Test origin is http, so Secure must be absent (Secure only on https).
      expect(grant).not.toContain("Secure");

      visitorCookie = grant!.split(";")[0];

      const list = await shareRaw<ShareListBody>(
        "GET",
        `/api/share/${pwToken}/list`,
        undefined,
        { cookie: visitorCookie },
      );
      expect(list.status).toBe(200);

      const info = await shareRaw<ShareInfoBody>(
        "GET",
        `/api/share/${pwToken}`,
        undefined,
        { cookie: visitorCookie },
      );
      expect(info.status).toBe(200);
      expect(info.body.unlocked).toBe(true);
      expect(info.body.passwordRequired).toBe(true);
    });

    it("an open share needs no password at all", async () => {
      const info = await shareRaw<ShareInfoBody>(
        "GET",
        `/api/share/${openToken}`,
      );
      expect(info.status).toBe(200);
      expect(info.body.passwordRequired).toBe(false);
      expect(info.body.unlocked).toBe(true);

      const list = await shareRaw<ShareListBody>(
        "GET",
        `/api/share/${openToken}/list`,
      );
      expect(list.status).toBe(200);
    });

    it("the owner bypasses their own password gate", async () => {
      const info = await api<ShareInfoBody>(
        "GET",
        `/api/share/${pwToken}`,
      );
      expect(info.status).toBe(200);
      expect(info.body.passwordRequired).toBe(false);
      expect(info.body.unlocked).toBe(true);

      const list = await api<ShareListBody>(
        "GET",
        `/api/share/${pwToken}/list`,
      );
      expect(list.status).toBe(200);
    });

    it("the visitor grant never authenticates owner APIs", async () => {
      // Even replayed by hand (beyond the Path-scoped cookie the browser
      // enforces), a share grant must not open the owner surface.
      const res = await raw("GET", "/api/me", undefined, {
        cookie: visitorCookie,
      });
      expect(res.status).toBe(401);
    });
  });

  describe("queue, metadata & playback", () => {
    it("the root listing carries the queue data the page renders", async () => {
      const res = await shareRaw<ShareListBody>(
        "GET",
        `/api/share/${openToken}/list`,
      );
      expect(res.status).toBe(200);

      const nested = res.body.folders.find((f) => f.id === nestedFolderId);
      expect(nested).toBeTruthy();
      expect(nested!.name).toBe("Nested");
      expect(typeof nested!.updatedAt).toBe("number");

      const track = res.body.files.find((f) => f.id === fileId);
      expect(track).toBeTruthy();
      expect(track!.name).toBe("Skyline.mp3");
      expect(track!.title.length).toBeGreaterThan(0);
      expect(track!.mime).toBe("audio/mpeg");
      expect(track!.size).toBe(fileContent.length);
    });

    it("lists a subfolder level on demand", async () => {
      const res = await shareRaw<ShareListBody>(
        "GET",
        `/api/share/${openToken}/list?folderId=${nestedFolderId}`,
      );
      expect(res.status).toBe(200);
      expect(res.body.folders).toHaveLength(0);
      expect(res.body.files).toHaveLength(0);
    });

    it("refuses a folderId outside the shared subtree", async () => {
      const res = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${openToken}/list?folderId=${crypto.randomUUID()}`,
      );
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("playback returns a short-lived signed URL for a track", async () => {
      const res = await shareRaw<{ url: string; expiresAt: number }>(
        "POST",
        `/api/share/${openToken}/playback`,
        { fileId },
      );
      expect(res.status).toBe(200);
      expect(res.body.url).toMatch(/^https?:\/\//);
      expect(res.body.expiresAt).toBeGreaterThan(Date.now());
      expectShareSecurityHeaders(res);
    });

    it("playback 404s for a file that is not in the share", async () => {
      const res = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/playback`,
        { fileId: crypto.randomUUID() },
      );
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
    });

    it("playback on the locked share requires the visitor session", async () => {
      const denied = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${pwToken}/playback`,
        { fileId: lockedFileId },
      );
      expect(denied.status).toBe(403);
      expect(denied.body.error.code).toBe("PASSWORD_REQUIRED");

      const allowed = await shareRaw<{ url: string; expiresAt: number }>(
        "POST",
        `/api/share/${pwToken}/playback`,
        { fileId: lockedFileId },
        { cookie: visitorCookie },
      );
      expect(allowed.status).toBe(200);
      expect(allowed.body.url).toMatch(/^https?:\/\//);
    });
  });

  describe("downloads & ZIP", () => {
    it("authorize refuses while downloads are off", async () => {
      const res = await shareRaw<ErrBody>(
        "POST",
        `/api/share/${openToken}/authorize`,
        { fileIds: [fileId] },
      );
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("DOWNLOAD_NOT_ENABLED");
      expectShareSecurityHeaders(res);
    });

    it("stream ?download=1 refuses while downloads are off", async () => {
      const res = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${openToken}/stream/${fileId}?download=1`,
      );
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("DOWNLOAD_NOT_ENABLED");
    });

    it("owner flips the downloads switch; authorize then hands out signed entries", async () => {
      const put = await api<{ share: { allowDownloads: boolean } }>(
        "PUT",
        `/api/folders/${openFolderId}/share`,
        { allowDownloads: true },
      );
      expect(put.status).toBe(200);
      expect(put.body.share.allowDownloads).toBe(true);

      const info = await shareRaw<ShareInfoBody>(
        "GET",
        `/api/share/${openToken}`,
      );
      expect(info.body.allowDownloads).toBe(true);

      const auth = await shareRaw<{
        entries: { id: string; name: string; size: number; url: string }[];
        archiveName: string;
        totalBytes: number;
      }>("POST", `/api/share/${openToken}/authorize`, {
        fileIds: [fileId],
      });
      expect(auth.status).toBe(200);
      expect(auth.body.entries).toHaveLength(1);
      expect(auth.body.entries[0].id).toBe(fileId);
      expect(auth.body.entries[0].size).toBe(fileContent.length);
      expect(auth.body.entries[0].url).toMatch(/^https?:\/\//);
      expect(auth.body.archiveName.length).toBeGreaterThan(0);
      expect(auth.body.totalBytes).toBe(fileContent.length);
      expectShareSecurityHeaders(auth);
    });

    it("ZIP-all by folderId covers the shared subtree", async () => {
      const auth = await shareRaw<{
        entries: { id: string; path: string }[];
      }>("POST", `/api/share/${openToken}/authorize`, {
        folderId: openFolderId,
      });
      expect(auth.status).toBe(200);
      expect(auth.body.entries.some((e) => e.id === fileId)).toBe(true);
    });

    it("stream ?download=1 now redirects to a signed URL", async () => {
      const res = await shareRaw(
        "GET",
        `/api/share/${openToken}/stream/${fileId}?download=1`,
      );
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toMatch(/^https?:\/\//);
      // Phase B guarantees security headers even on redirects.
      expectShareSecurityHeaders(res);
    });
  });

  describe("invalid, revoked & rotated links", () => {
    it("an unknown token is a flat 404", async () => {
      const res = await shareRaw<ErrBody>(
        "GET",
        `/api/share/nope-not-a-real-token`,
      );
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("NOT_FOUND");
      expectShareSecurityHeaders(res);
    });

    it("revoking kills the link; regenerating mints a working replacement", async () => {
      const created = await api<{
        folder: { id: string };
        share?: { token?: string };
      }>("POST", "/api/folders", {
        name: "Doomed Mix",
        projectId,
        share: { enabled: true },
      });
      expect(created.status).toBe(201);
      const doomedFolderId = created.body.folder.id;
      const oldToken = created.body.share!.token!;

      const before = await shareRaw("GET", `/api/share/${oldToken}`);
      expect(before.status).toBe(200);

      const revoke = await api<{ share: { active: boolean } }>(
        "POST",
        `/api/folders/${doomedFolderId}/share/revoke`,
        {},
      );
      expect(revoke.status).toBe(200);
      expect(revoke.body.share.active).toBe(false);

      const afterRevoke = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${oldToken}`,
      );
      expect(afterRevoke.status).toBe(404);
      expect(afterRevoke.body.error.code).toBe("NOT_FOUND");

      const regen = await api<{ share: { active: boolean }; token: string }>(
        "POST",
        `/api/folders/${doomedFolderId}/share/regenerate`,
        {},
      );
      expect(regen.status).toBe(200);
      expect(regen.body.share.active).toBe(true);
      expect(regen.body.token).toBeTruthy();
      expect(regen.body.token).not.toBe(oldToken);

      const fresh = await shareRaw("GET", `/api/share/${regen.body.token}`);
      expect(fresh.status).toBe(200);
      const stillDead = await shareRaw("GET", `/api/share/${oldToken}`);
      expect(stillDead.status).toBe(404);
    });

    it("rotating the password voids existing visitor sessions", async () => {
      const change = await api<{ share: { hasPassword: boolean } }>(
        "POST",
        `/api/folders/${pwFolderId}/share/password`,
        { password: NEW_PASSWORD },
      );
      expect(change.status).toBe(200);
      expect(change.body.share.hasPassword).toBe(true);

      // The previously issued grant is gone with the old password.
      const stale = await shareRaw<ErrBody>(
        "GET",
        `/api/share/${pwToken}/list`,
        undefined,
        { cookie: visitorCookie },
      );
      expect(stale.status).toBe(403);
      expect(stale.body.error.code).toBe("PASSWORD_REQUIRED");

      // And the new password opens the gate again.
      const reopen = await shareRaw<{ ok: boolean }>(
        "POST",
        `/api/share/${pwToken}/unlock`,
        { password: NEW_PASSWORD },
        { ip: REUNLOCK_IP },
      );
      expect(reopen.status).toBe(200);
      expect(reopen.body.ok).toBe(true);
    });
  });

  describe("friendly error copy (pure)", () => {
    it("maps gate failures", () => {
      expect(friendlyShareError("PASSWORD_REQUIRED")).toContain("password");
      expect(friendlyShareError("INVALID_SHARE_PASSWORD")).toContain(
        "Incorrect password",
      );
      expect(friendlyShareError("RATE_LIMITED")).toContain("wait");
      expect(friendlyShareError("SHARE_NO_PASSWORD")).toContain(
        "isn't password protected",
      );
    });

    it("maps dead links and gate-vs-gone classification", () => {
      expect(friendlyShareError("NOT_FOUND")).toContain("share link");
      expect(isLinkGoneCode("NOT_FOUND")).toBe(true);
      expect(isLinkGoneCode("PASSWORD_REQUIRED")).toBe(false);
      expect(isGateCode("PASSWORD_REQUIRED")).toBe(true);
      expect(isGateCode("NOT_FOUND")).toBe(false);
    });

    it("maps download/network/unknown failures", () => {
      expect(friendlyShareError("DOWNLOAD_NOT_ENABLED")).toContain(
        "Downloads are turned off",
      );
      expect(friendlyShareError("SHARE_NOT_ENABLED")).toContain(
        "Sharing is turned off",
      );
      expect(friendlyShareError("NETWORK")).toContain("Network error");
      expect(friendlyShareError("UNAUTHORIZED")).toContain("Sign in");
      expect(friendlyShareError("SOMETHING_ELSE", "custom fallback")).toBe(
        "custom fallback",
      );
      expect(friendlyShareError("SOMETHING_ELSE")).toContain(
        "Something went wrong",
      );
    });
  });
});
