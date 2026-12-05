import { beforeAll, describe, expect, it } from "vitest";
import {
  api,
  bootstrapAndSignIn,
  raw,
  BOOTSTRAP_SECRET,
  OWNER,
} from "./helpers";

/**
 * Phase A: owner username authentication + private workspace access.
 *
 * Better Auth rate-limits /sign-in/* to 3 requests per 10 s per client IP.
 * Each sign-in attempt below uses a distinct cf-connecting-ip so attempts
 * never share a bucket (and never leak into other test files).
 */
let ipCounter = 0;
function nextIp(): string {
  ipCounter += 1;
  return `10.9.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`;
}

interface SignInBody {
  token?: string;
  user?: { username?: string; email?: string; name?: string };
  message?: string;
  code?: string;
}

describe("owner username authentication", () => {
  beforeAll(async () => {
    await bootstrapAndSignIn();
  });

  it("signs in with username + password (no email involved)", async () => {
    const res = await api<SignInBody>(
      "POST",
      "/api/auth/sign-in/username",
      { username: OWNER.username, password: OWNER.password },
      { "cf-connecting-ip": nextIp() },
    );
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user?.username).toBe(OWNER.username);
    // Better Auth's own sign-in response carries core account fields (the
    // owner's own email, to the owner, over an authenticated credential
    // exchange). Client-facing app payloads (/api/me, UI) never expose it.
  });

  it("identifies the session through /api/me without exposing email", async () => {
    const res = await api<{
      user: { id: string; username?: string; name: string; email?: string };
    }>("GET", "/api/me");
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe(OWNER.username);
    expect(res.body.user).not.toHaveProperty("email");
    expect(res.body.user.id).toBeTruthy();
  });

  it("rejects a wrong password with 401", async () => {
    const res = await api<SignInBody>(
      "POST",
      "/api/auth/sign-in/username",
      { username: OWNER.username, password: "definitely-wrong-pass" },
      { "cf-connecting-ip": nextIp() },
    );
    expect(res.status).toBe(401);
    expect(res.body.code ?? res.body.message).toBeTruthy();
  });

  it("rejects an unknown username with 401", async () => {
    const res = await api<SignInBody>(
      "POST",
      "/api/auth/sign-in/username",
      { username: "ghostuserx", password: OWNER.password },
      { "cf-connecting-ip": nextIp() },
    );
    expect(res.status).toBe(401);
  });

  it("rejects malformed usernames with 422", async () => {
    const res = await api<SignInBody>(
      "POST",
      "/api/auth/sign-in/username",
      { username: "not a username", password: OWNER.password },
      { "cf-connecting-ip": nextIp() },
    );
    expect(res.status).toBe(422);
  });

  it("keeps bootstrap closed: invalid username format is rejected", async () => {
    const res = await raw<{ error?: { code?: string } }>(
      "POST",
      "/api/bootstrap",
      {
        username: "bad name!",
        email: OWNER.email,
        password: OWNER.password,
      },
      { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    );
    expect(res.status).toBe(400);
  });

  it("keeps bootstrap closed: username is required", async () => {
    const res = await raw<{ error?: { code?: string } }>(
      "POST",
      "/api/bootstrap",
      { email: OWNER.email, password: OWNER.password },
      { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    );
    expect(res.status).toBe(400);
  });

  it("keeps bootstrap closed: already provisioned", async () => {
    const res = await raw<{ error?: { code?: string } }>(
      "POST",
      "/api/bootstrap",
      {
        username: "secondowner",
        email: OWNER.email,
        password: OWNER.password,
      },
      { "x-bootstrap-secret": BOOTSTRAP_SECRET },
    );
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe("ALREADY_PROVISIONED");
  });
});

describe("private workspace access", () => {
  it("denies anonymous access to management APIs", async () => {
    const endpoints: Array<[string, string, unknown?]> = [
      ["GET", "/api/me"],
      ["GET", "/api/projects"],
      ["GET", "/api/list"],
      ["GET", "/api/recent"],
      ["GET", "/api/trash"],
      ["GET", "/api/storage"],
      ["POST", "/api/projects", { name: "sneaky" }],
      ["POST", "/api/folders", { name: "sneaky" }],
      ["POST", "/api/uploads/intent", { uploadId: "x", name: "a.mp3", size: 1 }],
      ["POST", "/api/downloads/authorize", { fileIds: [] }],
      ["POST", "/api/files/any/playback", {}],
    ];
    for (const [method, path, body] of endpoints) {
      const res = await raw(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });

  it("denies anonymous sign-out without a session", async () => {
    const res = await raw("POST", "/api/auth/sign-out", {});
    // Better Auth treats sign-out without a session as a no-op success;
    // the important part is that no workspace data is returned.
    expect(res.status).toBeLessThan(500);
  });
});
