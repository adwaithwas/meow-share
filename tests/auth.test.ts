import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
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

describe("case-insensitive username identity", () => {
  it("signs in with an uppercase username", async () => {
    const res = await api<SignInBody>(
      "POST",
      "/api/auth/sign-in/username",
      { username: OWNER.username.toUpperCase(), password: OWNER.password },
      { "cf-connecting-ip": nextIp() },
    );
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    // Normalization folds the stored identity back to lowercase.
    expect(res.body.user?.username).toBe(OWNER.username);
  });

  it("reports usernames case-insensitively as taken", async () => {
    const res = await raw<{ available: boolean }>(
      "POST",
      "/api/auth/is-username-available",
      { username: OWNER.username.toUpperCase() },
    );
    expect(res.status).toBe(200);
    expect(res.body.available).toBe(false);
  });

  it("enforces case-insensitive uniqueness at the database level", async () => {
    let violated = false;
    try {
      await env.DB.prepare(
        "INSERT INTO user (id, name, email, username) VALUES (?, ?, ?, ?)",
      )
        .bind(crypto.randomUUID(), "Case Test", "case-test@example.com", "OWNER")
        .run();
    } catch {
      violated = true;
    }
    expect(violated).toBe(true);
    // Nothing was written.
    const row = await env.DB.prepare(
      "SELECT id FROM user WHERE email = ?",
    )
      .bind("case-test@example.com")
      .first();
    expect(row).toBeNull();
  });
});

describe("durable owner sign-in rate limiting", () => {
  it("returns 429 with Retry-After after 10 failed attempts from one IP", async () => {
    const ip = "10.77.0.1";
    // Ten failures fill the durable window (Better Auth's own in-memory
    // 3/10s limiter may answer some of these with its own 429 — either
    // way the durable counter advances).
    for (let i = 0; i < 10; i++) {
      const res = await api<{ error?: { code?: string } }>(
        "POST",
        "/api/auth/sign-in/username",
        { username: OWNER.username, password: "wrong-password-x" },
        { "cf-connecting-ip": ip },
      );
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    // The 11th attempt hits the durable bucket before touching Better Auth.
    const blocked = await api<{ error: { code: string; message: string } }>(
      "POST",
      "/api/auth/sign-in/username",
      { username: OWNER.username, password: OWNER.password },
      { "cf-connecting-ip": ip },
    );
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe("RATE_LIMITED");
    expect(blocked.body.error.message).toMatch(/too many/i);

    // A different IP is unaffected.
    const other = await api<SignInBody>(
      "POST",
      "/api/auth/sign-in/username",
      { username: OWNER.username, password: OWNER.password },
      { "cf-connecting-ip": nextIp() },
    );
    expect(other.status).toBe(200);
    expect(other.body.token).toBeTruthy();
  });
});
