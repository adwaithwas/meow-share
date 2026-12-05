import { and, eq, lt } from "drizzle-orm";
import { rateLimits } from "../db/schema";
import { createDb, type Db } from "../db";
import type { WorkerEnv } from "../env";
import { hmacHex } from "./tokens";

/** Rolling window for all durable attempt counters (15 minutes). */
export const RATE_WINDOW_MS = 15 * 60 * 1000;
/** Owner sign-in attempts allowed per window per pseudonymized IP. */
export const OWNER_SIGNIN_LIMIT = 10;
/** Share-unlock attempts allowed per share + pseudonymized IP per window. */
export const SHARE_UNLOCK_LIMIT = 10;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSec: number;
}

export function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip")?.trim() || "unknown";
}

/** One-way HMAC of the client IP with a server secret — never store raw IPs. */
export async function pseudonymizeIp(
  env: WorkerEnv,
  ip: string,
): Promise<string> {
  return hmacHex(env.BETTER_AUTH_SECRET, `ip:${ip}`);
}

/**
 * Check a bucket without consuming. Blocks once `limit` attempts have been
 * recorded inside the current window; expired windows always pass.
 */
export async function checkRateLimit(
  env: WorkerEnv,
  bucket: string,
  limit: number,
): Promise<RateLimitResult> {
  const db = createDb(env);
  const now = Date.now();
  const [row] = await db
    .select()
    .from(rateLimits)
    .where(eq(rateLimits.key, bucket))
    .limit(1);
  if (!row || now - row.windowStart >= RATE_WINDOW_MS) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (row.count >= limit) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((row.windowStart + RATE_WINDOW_MS - now) / 1000),
    );
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/** Record one failed/extra attempt, starting a fresh window when needed. */
export async function recordRateLimitFailure(
  env: WorkerEnv,
  bucket: string,
): Promise<void> {
  const db = createDb(env);
  const now = Date.now();
  const [row] = await db
    .select()
    .from(rateLimits)
    .where(eq(rateLimits.key, bucket))
    .limit(1);
  if (!row || now - row.windowStart >= RATE_WINDOW_MS) {
    if (row) {
      await db
        .update(rateLimits)
        .set({ windowStart: now, count: 1 })
        .where(eq(rateLimits.key, bucket));
    } else {
      await db
        .insert(rateLimits)
        .values({ key: bucket, windowStart: now, count: 1 })
        .onConflictDoUpdate({
          target: rateLimits.key,
          set: { windowStart: now, count: 1 },
        });
    }
    return;
  }
  await db
    .update(rateLimits)
    .set({ count: row.count + 1 })
    .where(eq(rateLimits.key, bucket));
}

/** Clear a bucket (e.g. after a successful sign-in or unlock). */
export async function resetRateLimit(
  env: WorkerEnv,
  bucket: string,
): Promise<void> {
  const db = createDb(env);
  await db.delete(rateLimits).where(eq(rateLimits.key, bucket));
}

/** 429 with Retry-After — used by both owner sign-in and share unlock. */
export function rateLimitedResponse(retryAfterSec: number): Response {
  return Response.json(
    {
      error: {
        code: "RATE_LIMITED",
        message: "Too many attempts. Please try again later.",
      },
    },
    {
      status: 429,
      headers: {
        "retry-after": String(retryAfterSec),
        "cache-control": "no-store",
      },
    },
  );
}

/** Housekeeping: drop rate-limit rows whose window can no longer matter. */
export async function cleanupExpiredRateLimits(db: Db): Promise<void> {
  const cutoff = Date.now() - RATE_WINDOW_MS;
  await db.delete(rateLimits).where(lt(rateLimits.windowStart, cutoff));
}

/** Housekeeping helper for tests/cleanup: read a bucket's attempt count. */
export async function getRateLimitCount(
  db: Db,
  bucket: string,
): Promise<number | null> {
  const [row] = await db
    .select()
    .from(rateLimits)
    .where(and(eq(rateLimits.key, bucket)))
    .limit(1);
  return row ? row.count : null;
}
