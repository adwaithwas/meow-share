import { beforeAll, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";
import { hashPassword } from "better-auth/crypto";
import { api, BASE, bootstrapAndSignIn } from "./helpers";
import { sha256Hex } from "../src/worker/services/tokens";

/**
 * Stable share links & owner recovery.
 *
 * Invariants under test:
 *  - password set/change/remove never rotates the share token
 *  - the owner can recover the URL (AES-256-GCM ciphertext at rest)
 *  - anonymous and other signed-in users never see tokens or ciphertext
 *  - revoke / regenerate / legacy (pre-recovery) rows behave as specified
 *  - upload completion verifies object existence and size fail-closed
 *
 * Visitor requests go through shareRaw() (never the owner cookie jar).
 * Every rate-sensitive attempt pins a distinct IP (10.66.x) so Better Auth
 * and the durable unlock limiter never collide across files.
 */

interface ErrBody {
  error: { code: string; message: string };
}

interface ShareState {
  enabled: boolean;
  active: boolean;
  hasToken: boolean;
  hasPassword: boolean;
  allowDownloads: boolean;
  revoked: boolean;
  updatedAt: number;
}

interface ShareRes<T> {
  status: number;
  body: T;
  headers: Headers;
}

let ipSeq = 0;
function nextIp(): string {
  ipSeq += 1;
  return `10.66.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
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

let projectId: string;

async function createFolder(name: string, share?: unknown): Promise<string> {
  const res = await api<{ folder: { id: string } }>("POST", "/api/folders", {
    name,
    projectId,
    ...(share !== undefined ? { share } : {}),
  });
  expect(res.status).toBe(201);
  return res.body.folder.id;
}

async function getShare(folderId: string) {
  return api<{ share: ShareState | null; url: string | null }>(
    "GET",
    `/api/folders/${folderId}/share`,
  );
}

async function enableShare(
  folderId: string,
): Promise<{ token: string; url: string }> {
  const res = await api<{
    token: string;
    url: string;
    share: ShareState;
  }>("PUT", `/api/folders/${folderId}/share`, { enabled: true });
  expect(res.status).toBe(200);
  expect(res.body.token).toBeTruthy();
  expect(res.body.share.active).toBe(true);
  expect(res.body.share.hasToken).toBe(true);
  return { token: res.body.token, url: res.body.url };
}

async function shareRow(folderId: string) {
  return env.DB.prepare(
    `SELECT token_hash AS tokenHash, token_encrypted AS tokenEncrypted
     FROM folder_shares WHERE folder_id = ?`,
  )
    .bind(folderId)
    .first<{ tokenHash: string | null; tokenEncrypted: string | null }>();
}

async function unlock(token: string, password: string): Promise<string> {
  const res = await shareRaw<{ ok: boolean }>(
    "POST",
    `/api/share/${token}/unlock`,
    { password },
    { ip: nextIp() },
  );
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie");
  expect(cookie).toBeTruthy();
  return cookie!.split(";")[0];
}

beforeAll(async () => {
  await bootstrapAndSignIn();
  const project = await api<{ project: { id: string } }>(
    "POST",
    "/api/projects",
    { name: "Link Verification" },
  );
  expect(project.status).toBe(201);
  projectId = project.body.project.id;
});

describe("owner link recovery", () => {
  it("starts in the setup state before any link exists", async () => {
    const plain = await createFolder("Plain Folder");
    const g1 = await getShare(plain);
    expect(g1.status).toBe(200);
    expect(g1.body.share).toBeNull();
    expect(g1.body.url).toBeNull();

    const off = await createFolder("Disabled At Create", { enabled: false });
    const g2 = await getShare(off);
    expect(g2.status).toBe(200);
    expect(g2.body.share?.hasToken).toBe(false);
    expect(g2.body.share?.active).toBe(false);
    expect(g2.body.url).toBeNull();
  });

  it("first enable mints a working, recoverable link", async () => {
    const folderId = await createFolder("Enable Me");
    const put = await api<{ token: string; url: string; share: ShareState }>(
      "PUT",
      `/api/folders/${folderId}/share`,
      { enabled: true },
    );
    expect(put.status).toBe(200);
    expect(put.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(put.body.url.endsWith(`/s/${put.body.token}`)).toBe(true);

    // Owner GET recovers the exact same URL.
    const get = await getShare(folderId);
    expect(get.body.share?.active).toBe(true);
    expect(get.body.share?.hasToken).toBe(true);
    expect(get.body.url).toBe(put.body.url);

    // Hash is the lookup key; ciphertext is the recovery copy.
    const row = await shareRow(folderId);
    expect(row?.tokenHash).toBe(await sha256Hex(put.body.token));
    expect(row?.tokenEncrypted).toBeTruthy();

    // The public link works.
    const info = await shareRaw<{ folder: { name: string } }>(
      "GET",
      `/api/share/${put.body.token}`,
    );
    expect(info.status).toBe(200);
    expect(info.body.folder.name).toBe("Enable Me");
  });

  it("create-with-share returns a recoverable link", async () => {
    const res = await api<{
      folder: { id: string };
      share: ShareState & { token?: string; url?: string };
    }>("POST", "/api/folders", {
      name: "Shared At Birth",
      projectId,
      share: { enabled: true },
    });
    expect(res.status).toBe(201);
    expect(res.body.share.hasToken).toBe(true);
    expect(res.body.share.active).toBe(true);
    expect(res.body.share.token).toBeTruthy();

    const get = await getShare(res.body.folder.id);
    expect(get.body.url).toBe(res.body.share.url);

    const info = await shareRaw("GET", `/api/share/${res.body.share.token}`);
    expect(info.status).toBe(200);
  });

  it("password set/change/remove never rotates the token", async () => {
    const folderId = await createFolder("Password Stable");
    const { token, url } = await enableShare(folderId);
    const row0 = await shareRow(folderId);
    expect(row0?.tokenEncrypted).toBeTruthy();

    // --- set password ---
    const set = await api<{ share: ShareState }>(
      "POST",
      `/api/folders/${folderId}/share/password`,
      { password: "first-secret-pw" },
    );
    expect(set.status).toBe(200);
    expect(set.body.share.hasPassword).toBe(true);
    const row1 = await shareRow(folderId);
    expect(row1?.tokenHash).toBe(row0!.tokenHash);
    expect(row1?.tokenEncrypted).toBe(row0!.tokenEncrypted);
    expect((await getShare(folderId)).body.url).toBe(url);

    // Public link now gates on the password.
    const gated = await shareRaw<{ passwordRequired: boolean }>(
      "GET",
      `/api/share/${token}`,
    );
    expect(gated.status).toBe(200);
    expect(gated.body.passwordRequired).toBe(true);
    const blocked = await shareRaw<ErrBody>(
      "GET",
      `/api/share/${token}/list`,
    );
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("PASSWORD_REQUIRED");

    // A visitor grant works until the password changes.
    const cookie = await unlock(token, "first-secret-pw");
    const open = await shareRaw("GET", `/api/share/${token}/list`, undefined, {
      cookie,
    });
    expect(open.status).toBe(200);

    // --- change password: URL and token untouched, old grant dead ---
    const change = await api<{ share: ShareState }>(
      "POST",
      `/api/folders/${folderId}/share/password`,
      { password: "second-secret-pw" },
    );
    expect(change.status).toBe(200);
    const row2 = await shareRow(folderId);
    expect(row2?.tokenHash).toBe(row0!.tokenHash);
    expect(row2?.tokenEncrypted).toBe(row0!.tokenEncrypted);
    expect((await getShare(folderId)).body.url).toBe(url);
    const dead = await shareRaw<ErrBody>(
      "GET",
      `/api/share/${token}/list`,
      undefined,
      { cookie },
    );
    expect(dead.status).toBe(403);
    const relock = await unlock(token, "second-secret-pw");
    expect(
      (await shareRaw("GET", `/api/share/${token}/list`, undefined, {
        cookie: relock,
      })).status,
    ).toBe(200);

    // --- remove password: URL and token still untouched, link open ---
    const remove = await api<{ share: ShareState }>(
      "POST",
      `/api/folders/${folderId}/share/password`,
      { password: null },
    );
    expect(remove.status).toBe(200);
    expect(remove.body.share.hasPassword).toBe(false);
    const row3 = await shareRow(folderId);
    expect(row3?.tokenHash).toBe(row0!.tokenHash);
    expect(row3?.tokenEncrypted).toBe(row0!.tokenEncrypted);
    expect((await getShare(folderId)).body.url).toBe(url);
    expect(
      (await shareRaw("GET", `/api/share/${token}/list`)).status,
    ).toBe(200);
  });

  it("recovery is owner-only and never leaks tokens or ciphertext", async () => {
    const folderId = await createFolder("Private Recovery");
    const { token, url } = await enableShare(folderId);
    const row = await shareRow(folderId);

    // Anonymous owner-endpoint access is rejected outright.
    const anon = await shareRaw<ErrBody>(
      "GET",
      `/api/folders/${folderId}/share`,
    );
    expect(anon.status).toBe(401);

    // Owner sees the URL but no token/ciphertext fields.
    const owner = await getShare(folderId);
    expect(owner.body.url).toBe(url);
    expect("token" in owner.body).toBe(false);
    const ownerRaw = JSON.stringify(owner.body);
    expect(ownerRaw).not.toContain("tokenEncrypted");
    expect(ownerRaw).not.toContain(row!.tokenEncrypted!);

    // Public bodies never carry the raw token or any stored secret.
    const info = await shareRaw("GET", `/api/share/${token}`);
    const list = await shareRaw("GET", `/api/share/${token}/list`);
    expect(info.status).toBe(200);
    expect(list.status).toBe(200);
    for (const body of [info.body, list.body]) {
      const s = JSON.stringify(body);
      expect(s).not.toContain(token);
      expect(s).not.toContain(row!.tokenEncrypted!);
      expect(s).not.toContain(row!.tokenHash!);
      expect(s).not.toContain("tokenEncrypted");
    }
  });

  it("another signed-in user gets 404 for the owner's share", async () => {
    const folderId = await createFolder("Owner Only");
    await enableShare(folderId);

    // Second user provisioned directly: public sign-up stays disabled.
    const otherId = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO user (id, name, email, username, email_verified)
       VALUES (?, ?, ?, ?, 1)`,
    )
      .bind(otherId, "Other User", `other-${otherId}@example.com`, "otheruser")
      .run();
    await env.DB.prepare(
      `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
       VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        otherId,
        otherId,
        await hashPassword("other-pass-12345"),
        Date.now(),
        Date.now(),
      )
      .run();

    const signIn = await SELF.fetch(BASE + "/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: BASE,
        "cf-connecting-ip": "10.66.8.8",
      },
      body: JSON.stringify({
        username: "otheruser",
        password: "other-pass-12345",
      }),
    });
    expect(signIn.status).toBe(200);
    const withCookies = signIn.headers as Headers & {
      getSetCookie?: () => string[];
    };
    const setCookies =
      typeof withCookies.getSetCookie === "function"
        ? withCookies.getSetCookie()
        : [signIn.headers.get("set-cookie") ?? ""];
    const cookie = setCookies
      .filter(Boolean)
      .map((c) => c.split(";")[0])
      .join("; ");
    expect(cookie).toBeTruthy();

    const get = await shareRaw<ErrBody>(
      "GET",
      `/api/folders/${folderId}/share`,
      undefined,
      { cookie },
    );
    expect(get.status).toBe(404);
    const put = await shareRaw<ErrBody>(
      "PUT",
      `/api/folders/${folderId}/share`,
      { enabled: false },
      { cookie },
    );
    expect(put.status).toBe(404);
  });

  it("regenerating rotates the link, kills the old URL and old grants", async () => {
    const folderId = await createFolder("Regenerate");
    const { token: oldToken } = await enableShare(folderId);
    await api("POST", `/api/folders/${folderId}/share/password`, {
      password: "regen-secret-pw",
    });
    const oldCookie = await unlock(oldToken, "regen-secret-pw");
    expect(
      (await shareRaw("GET", `/api/share/${oldToken}/list`, undefined, {
        cookie: oldCookie,
      })).status,
    ).toBe(200);

    const regen = await api<{ token: string; url: string; share: ShareState }>(
      "POST",
      `/api/folders/${folderId}/share/regenerate`,
    );
    expect(regen.status).toBe(200);
    expect(regen.body.token).not.toBe(oldToken);
    expect(regen.body.share.active).toBe(true);

    // Old URL dead, new URL live.
    expect((await shareRaw("GET", `/api/share/${oldToken}`)).status).toBe(404);
    expect((await shareRaw("GET", `/api/share/${regen.body.token}`)).status).toBe(
      200,
    );

    // Recovery shows the new URL; old visitor grant is gone.
    const get = await getShare(folderId);
    expect(get.body.url).toBe(regen.body.url);
    const dead = await shareRaw<ErrBody>(
      "GET",
      `/api/share/${regen.body.token}/list`,
      undefined,
      { cookie: oldCookie },
    );
    expect(dead.status).toBe(403);
    expect(dead.body.error.code).toBe("PASSWORD_REQUIRED");
  });

  it("revoking kills the URL and clears recovery until regenerated", async () => {
    const folderId = await createFolder("Revoke");
    const { token } = await enableShare(folderId);

    const rev = await api<{ share: ShareState }>(
      "POST",
      `/api/folders/${folderId}/share/revoke`,
    );
    expect(rev.status).toBe(200);
    expect(rev.body.share.revoked).toBe(true);
    expect(rev.body.share.hasToken).toBe(false);

    const get = await getShare(folderId);
    expect(get.body.share?.revoked).toBe(true);
    expect(get.body.share?.hasToken).toBe(false);
    expect(get.body.url).toBeNull();
    expect((await shareRaw("GET", `/api/share/${token}`)).status).toBe(404);

    // Regeneration creates a fresh, recoverable link.
    const regen = await api<{ token: string; url: string }>(
      "POST",
      `/api/folders/${folderId}/share/regenerate`,
    );
    expect(regen.status).toBe(200);
    expect(regen.body.url).toBeTruthy();
    expect(regen.body.token).not.toBe(token);
    expect((await getShare(folderId)).body.url).toBe(regen.body.url);
    expect((await shareRaw("GET", `/api/share/${regen.body.token}`)).status).toBe(
      200,
    );
  });

  it("legacy rows keep working but show no URL until regenerated", async () => {
    const folderId = await createFolder("Legacy");
    const { token } = await enableShare(folderId);

    // Simulate a row minted before token recovery existed.
    await env.DB.prepare(
      `UPDATE folder_shares SET token_encrypted = NULL WHERE folder_id = ?`,
    )
      .bind(folderId)
      .run();

    const get = await getShare(folderId);
    expect(get.body.share?.active).toBe(true);
    expect(get.body.share?.hasToken).toBe(true);
    expect(get.body.url).toBeNull();

    // The pre-existing public link is untouched.
    expect((await shareRaw("GET", `/api/share/${token}`)).status).toBe(200);

    // Regeneration recovers owner visibility (and rotates the URL).
    const regen = await api<{ token: string; url: string }>(
      "POST",
      `/api/folders/${folderId}/share/regenerate`,
    );
    expect(regen.status).toBe(200);
    expect(regen.body.token).not.toBe(token);
    expect((await getShare(folderId)).body.url).toBe(regen.body.url);
    expect((await shareRaw("GET", `/api/share/${token}`)).status).toBe(404);
    expect((await shareRaw("GET", `/api/share/${regen.body.token}`)).status).toBe(
      200,
    );
  });
});

describe("upload completion verification", () => {
  let uploadSeq = 0;

  async function intent(
    name: string,
    size: number,
  ): Promise<{ uploadId: string; objectKey: string }> {
    uploadSeq += 1;
    const uploadId = `linkver${uploadSeq}`;
    const res = await api<{ objectKey: string }>(
      "POST",
      "/api/uploads/intent",
      { uploadId, name, size, mime: "audio/mpeg", projectId },
    );
    expect(res.status).toBe(201);
    return { uploadId, objectKey: res.body.objectKey };
  }

  it("completes when the stored object matches the expected size", async () => {
    const { uploadId, objectKey } = await intent("ok.mp3", 12);
    await env.BUCKET.put(objectKey, "0123456789ab");
    const done = await api<{ file: { id: string } }>(
      "POST",
      `/api/uploads/${uploadId}/complete`,
      {},
    );
    expect(done.status).toBe(201);
    expect(done.body.file.id).toBeTruthy();
  });

  it("404s when the uploaded object is missing from storage", async () => {
    const { uploadId } = await intent("missing.mp3", 10);
    const done = await api<ErrBody>(
      "POST",
      `/api/uploads/${uploadId}/complete`,
      {},
    );
    expect(done.status).toBe(404);
    expect(done.body.error.code).toBe("NOT_FOUND");
    expect(done.body.error.message).toContain("not found in storage");
  });

  it("409s when the stored size does not match", async () => {
    const { uploadId, objectKey } = await intent("short.mp3", 20);
    await env.BUCKET.put(objectKey, "too-short");
    const done = await api<ErrBody>(
      "POST",
      `/api/uploads/${uploadId}/complete`,
      {},
    );
    expect(done.status).toBe(409);
    expect(done.body.error.code).toBe("SIZE_MISMATCH");
  });
});
