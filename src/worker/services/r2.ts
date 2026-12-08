import type { WorkerEnv } from "../env";
import { ApiError, notFound } from "../errors";
import { S3Storage } from "./s3";

/**
 * R2 access through the S3-compatible API.
 *
 * The Workers R2 binding cannot generate presigned URLs, so signing is done
 * with `aws4fetch`. Credentials never leave the Worker. Object verification
 * prefers the binding (fast path — production presigned PUTs and the binding
 * share one bucket) and falls back to the S3 API for local dev, where the
 * browser PUTs to real R2 while the BUCKET binding is an isolated emulation.
 *
 * Config is resolved lazily: constructing the provider never throws, so
 * binding-only paths (purge) keep working while R2 keys are unset; the first
 * S3 operation raises `R2_NOT_CONFIGURED`.
 */
export class R2Storage extends S3Storage {
  private readonly env: WorkerEnv;

  constructor(env: WorkerEnv) {
    const configured = Boolean(
      env.CF_ACCOUNT_ID && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY,
    );
    super(
      "r2",
      configured
        ? {
            endpoint: `https://${env.CF_ACCOUNT_ID}.r2.cloudflarestorage.com`,
            bucket: env.R2_BUCKET_NAME ?? "meow-share",
            region: "auto",
            accessKeyId: env.R2_ACCESS_KEY_ID,
            secretAccessKey: env.R2_SECRET_ACCESS_KEY,
          }
        : null,
      "R2_NOT_CONFIGURED",
    );
    this.env = env;
  }

  /**
   * Binding first (fast path). On a binding miss the check falls back to
   * the S3 API. Fail closed: missing/unequal size is always an error, and
   * an unconfigured R2 (no credentials) surfaces as R2_NOT_CONFIGURED rather
   * than a misleading 404.
   */
  override async verifyObject(key: string, expectedSize: number): Promise<void> {
    let size: number | null = null;
    try {
      const obj = await this.env.BUCKET.head(key);
      if (obj) size = obj.size;
    } catch (err) {
      console.error("R2 binding head failed, falling back to S3:", err);
    }
    if (size === null) {
      let s3Size: number | null;
      try {
        s3Size = await this.headSize(key); // throws R2_NOT_CONFIGURED when unconfigured
      } catch (err) {
        if (err instanceof ApiError && err.code === "R2_NOT_CONFIGURED") throw err;
        throw notFound("Uploaded object not found in storage.");
      }
      if (s3Size === null) throw notFound("Uploaded object not found in storage.");
      size = s3Size;
    }
    if (size !== expectedSize) {
      throw new ApiError(
        409,
        "SIZE_MISMATCH",
        `Uploaded object size (${size}) does not match the expected size (${expectedSize}).`,
      );
    }
  }

  /**
   * Best-effort cleanup of both stores: the S3 API (presigned strays that
   * never touched the binding, e.g. in local dev) and the binding itself.
   * Never throws.
   */
  override async deleteObject(key: string): Promise<void> {
    await super.deleteObject(key);
    try {
      await this.env.BUCKET.delete(key);
    } catch (err) {
      console.error("R2 binding delete failed:", err);
    }
  }

  /**
   * Purge: the binding is the authoritative bucket in production, so batch
   * delete goes there (up to 1000 keys per call).
   */
  override async deleteObjects(keys: string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      await this.env.BUCKET.delete(keys.slice(i, i + 1000));
    }
  }
}
