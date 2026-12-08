import { and, eq, inArray, lt } from "drizzle-orm";
import type { WorkerEnv } from "./env";
import { createDb } from "./db";
import { shareSessions, uploadIntents } from "./db/schema";
import { storage } from "./services/storage";
import { cleanupExpiredRateLimits } from "./services/rateLimit";
import { COMPLETED_INTENT_RETENTION_MS } from "./services/workspace";

/**
 * Cron housekeeping:
 *  1. Abort expired pending upload intents (releases quota, removes partial
 *     multipart uploads / stray single-shot objects).
 *  2. Purge completed/aborted intent rows older than the retention window.
 *  3. Delete expired visitor share grants (they also die on password change
 *     or revocation, but never linger past expiry).
 *  4. Delete expired durable rate-limit windows.
 *
 * Storage itself also reaps incomplete multipart uploads after ~7 days
 * (R2/Supabase), so this is an optimization and the safety net for
 * single-shot objects, not the only line of defence.
 */
export async function runCleanup(env: WorkerEnv): Promise<void> {
  const db = createDb(env);
  const now = Date.now();

  const expired = await db
    .select()
    .from(uploadIntents)
    .where(
      and(
        eq(uploadIntents.status, "pending"),
        lt(uploadIntents.expiresAt, new Date(now)),
      ),
    );

  for (const intent of expired) {
    if (intent.mode === "multipart" && intent.multipartId) {
      try {
        await storage(env).abortMultipartUpload(
          intent.objectKey,
          intent.multipartId,
        );
      } catch (err) {
        console.error(`Cleanup: intent ${intent.id} storage abort failed:`, err);
      }
    } else if (intent.mode === "single") {
      // Browser PUTs go to the provider directly (presigned); in local dev
      // the binding is a separate store — providers clear both, best-effort.
      try {
        await storage(env).deleteObject(intent.objectKey);
      } catch (err) {
        console.error(`Cleanup: intent ${intent.id} delete failed:`, err);
      }
    }
    try {
      await db
        .update(uploadIntents)
        .set({ status: "aborted", completedAt: new Date(now) })
        .where(eq(uploadIntents.id, intent.id));
    } catch (err) {
      console.error(`Cleanup: intent ${intent.id} row update failed:`, err);
    }
  }

  const cutoff = now - COMPLETED_INTENT_RETENTION_MS;
  try {
    await db
      .delete(uploadIntents)
      .where(
        and(
          inArray(uploadIntents.status, ["completed", "aborted"]),
          lt(uploadIntents.completedAt, new Date(cutoff)),
        ),
      );
  } catch (err) {
    console.error("Cleanup: intent retention purge failed:", err);
  }

  try {
    await db
      .delete(shareSessions)
      .where(lt(shareSessions.expiresAt, new Date(now)));
  } catch (err) {
    console.error("Cleanup: share session purge failed:", err);
  }

  try {
    await cleanupExpiredRateLimits(db);
  } catch (err) {
    console.error("Cleanup: rate limit purge failed:", err);
  }
}

export async function scheduled(
  _event: ScheduledController,
  env: WorkerEnv,
  ctx: ExecutionContext,
): Promise<void> {
  ctx.waitUntil(
    runCleanup(env).catch((err) => console.error("Scheduled cleanup failed:", err)),
  );
}
