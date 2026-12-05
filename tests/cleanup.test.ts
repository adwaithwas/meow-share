import { beforeAll, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { api, bootstrapAndSignIn } from "./helpers";
import { runCleanup } from "../src/worker/scheduled";
import type { WorkerEnv } from "../src/worker/env";

beforeAll(async () => {
  await bootstrapAndSignIn();
});

async function insertIntent(row: {
  id: string;
  ownerId: string;
  objectKey: string;
  status: "pending" | "completed" | "aborted";
  createdAt: number;
  expiresAt: number;
  completedAt: number | null;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO upload_intents (id, owner_id, object_key, file_name, mime, expected_size, reserved_bytes, project_id, folder_id, mode, multipart_id, status, file_id, created_at, expires_at, completed_at)
     VALUES (?, ?, ?, 'x.mp3', 'audio/mpeg', 10, 10, NULL, NULL, 'single', NULL, ?, NULL, ?, ?, ?)`,
  )
    .bind(
      row.id,
      row.ownerId,
      row.objectKey,
      row.status,
      row.createdAt,
      row.expiresAt,
      row.completedAt,
    )
    .run();
}

describe("scheduled cleanup", () => {
  it("aborts expired pending intents, deletes their objects and purges old rows", async () => {
    const me = await api<{ user: { id: string } }>("GET", "/api/me");
    const ownerId = me.body.user.id;
    const now = Date.now();

    // 1. Expired pending single-shot intent with a stray object in R2.
    const expiredKey = `users/${ownerId}/expired-object`;
    await env.BUCKET.put(expiredKey, "partial-bytes");
    await insertIntent({
      id: "cleanup-expired-1",
      ownerId,
      objectKey: expiredKey,
      status: "pending",
      createdAt: now - 100_000,
      expiresAt: now - 1000,
      completedAt: null,
    });

    // 2. Completed intent older than the 7-day retention window.
    const eightDays = 8 * 24 * 60 * 60 * 1000;
    await insertIntent({
      id: "cleanup-old-done-1",
      ownerId,
      objectKey: `users/${ownerId}/old-done`,
      status: "completed",
      createdAt: now - eightDays - 1000,
      expiresAt: now - eightDays + 24 * 60 * 60 * 1000,
      completedAt: now - eightDays,
    });

    // 3. A fresh completed intent must survive.
    await insertIntent({
      id: "cleanup-fresh-done-1",
      ownerId,
      objectKey: `users/${ownerId}/fresh-done`,
      status: "completed",
      createdAt: now - 1000,
      expiresAt: now + 24 * 60 * 60 * 1000,
      completedAt: now - 500,
    });

    await runCleanup(env as unknown as WorkerEnv);

    // Expired intent: object removed, row marked aborted (quota released).
    expect(await env.BUCKET.head(expiredKey)).toBeNull();
    const expired = await env.DB.prepare(
      `SELECT status FROM upload_intents WHERE id = 'cleanup-expired-1'`,
    ).all();
    expect(expired.results).toHaveLength(1);
    expect(expired.results[0]).toMatchObject({ status: "aborted" });

    // Old completed row purged entirely.
    const old = await env.DB.prepare(
      `SELECT id FROM upload_intents WHERE id = 'cleanup-old-done-1'`,
    ).all();
    expect(old.results).toHaveLength(0);

    // Fresh completed row untouched.
    const fresh = await env.DB.prepare(
      `SELECT id FROM upload_intents WHERE id = 'cleanup-fresh-done-1'`,
    ).all();
    expect(fresh.results).toHaveLength(1);

    // Storage no longer reserves the expired intent.
    const stats = await api<{ pendingBytes: number }>("GET", "/api/storage");
    expect(stats.body.pendingBytes).toBe(0);
  });
});
