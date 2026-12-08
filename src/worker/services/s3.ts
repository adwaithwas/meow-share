import { AwsClient } from "aws4fetch";
import { ApiError, notFound } from "../errors";

/** Signed GET urls are short-lived (~5 minutes) per security policy. */
export const GET_EXPIRY_SECONDS = 300;
/** Signed PUT urls last longer so a single upload can finish; refreshable. */
export const PUT_EXPIRY_SECONDS = 900;
/** Uniform multipart part size — S3 requires >= 5 MiB except the last part. */
export const PART_SIZE = 8 * 1024 * 1024;
/** Files larger than one part use multipart upload. */
export const MULTIPART_THRESHOLD = PART_SIZE;
/** Maximum number of parts (S3/R2 limit). */
export const MAX_PARTS = 10_000;

export interface PresignedPart {
  partNumber: number;
  etag: string;
}

/**
 * Storage backend for uploaded objects. Selected at runtime by
 * `STORAGE_PROVIDER`. D1 file metadata only stores `objectKey` (plus size/
 * mime), so switching providers never touches application data and no
 * provider-specific value is ever persisted or exposed to clients.
 */
export interface StorageProvider {
  readonly name: "r2" | "supabase";
  /** createUploadUrl — signed PUT url; Content-Type is part of the signature. */
  createUploadUrl(key: string, contentType: string): Promise<string>;
  /** createReadUrl — short-lived signed GET url; supports HTTP Range. */
  createReadUrl(key: string, downloadName?: string): Promise<string>;
  /** verifyObject — object exists with the expected size (fail closed). */
  verifyObject(key: string, expectedSize: number): Promise<void>;
  /** deleteObject — best-effort single-object delete; never throws. */
  deleteObject(key: string): Promise<void>;
  /** deleteObjects — batch delete for purge; throws on hard failure. */
  deleteObjects(keys: string[]): Promise<void>;
  createMultipartUpload(key: string, contentType: string): Promise<string>;
  createPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    contentType: string,
  ): Promise<string>;
  completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: PresignedPart[],
  ): Promise<void>;
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
}

export interface S3Config {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function encodeKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Shared S3-compatible implementation: SigV4 signing with `aws4fetch`
 * (fetch + SubtleCrypto, designed for Workers), path-style URLs, and the
 * multipart/upload operations the app needs. Credentials never leave the
 * Worker; browsers only ever see short-lived presigned URLs.
 *
 * A `null` config means "provider selected but not configured yet" — every
 * operation then throws `notConfiguredCode` on first use (lazy), so paths
 * that only touch the R2 binding (e.g. purge in R2 mode) keep working while
 * storage is unconfigured.
 */
export class S3Storage implements StorageProvider {
  readonly name: "r2" | "supabase";
  private readonly config: S3Config | null;
  private readonly client: AwsClient | null;
  private readonly notConfiguredCode: string;

  constructor(
    name: "r2" | "supabase",
    config: S3Config | null,
    notConfiguredCode = "STORAGE_NOT_CONFIGURED",
  ) {
    this.name = name;
    this.notConfiguredCode = notConfiguredCode;
    this.config = config
      ? { ...config, endpoint: config.endpoint.replace(/\/+$/, "") }
      : null;
    this.client = config
      ? new AwsClient({
          service: "s3",
          region: config.region,
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        })
      : null;
  }

  private require(): { cfg: S3Config; client: AwsClient } {
    if (!this.config || !this.client) {
      throw new ApiError(
        500,
        this.notConfiguredCode,
        "Storage is not configured on the server.",
      );
    }
    return { cfg: this.config, client: this.client };
  }

  private objectUrl(key: string): string {
    const { cfg } = this.require();
    return `${cfg.endpoint}/${cfg.bucket}/${encodeKey(key)}`;
  }

  /** Short-lived signed GET url; supports HTTP Range requests and seeking. */
  async createReadUrl(key: string, downloadName?: string): Promise<string> {
    const { client } = this.require();
    let query = `X-Amz-Expires=${GET_EXPIRY_SECONDS}`;
    if (downloadName) {
      const ascii = downloadName.replace(/[^\x20-\x7e]/g, "_");
      const disposition = `attachment; filename="${ascii.replaceAll('"', "'")}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
      query += `&response-content-disposition=${encodeURIComponent(disposition)}`;
    }
    const url = `${this.objectUrl(key)}?${query}`;
    const signed = await client.sign(new Request(url, { method: "GET" }), {
      aws: { signQuery: true },
    });
    return signed.url;
  }

  /**
   * Signed PUT url. The Content-Type is part of the signature: the browser
   * must send exactly `contentType` on the upload request.
   */
  async createUploadUrl(key: string, contentType: string): Promise<string> {
    const { client } = this.require();
    const url = `${this.objectUrl(key)}?X-Amz-Expires=${PUT_EXPIRY_SECONDS}`;
    const signed = await client.sign(
      new Request(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
      }),
      { aws: { signQuery: true, allHeaders: true } },
    );
    return signed.url;
  }

  /** Create a multipart upload; returns the S3 UploadId. */
  async createMultipartUpload(key: string, contentType: string): Promise<string> {
    const { client } = this.require();
    const url = `${this.objectUrl(key)}?uploads`;
    const res = await client.fetch(url, {
      method: "POST",
      headers: { "Content-Type": contentType },
    });
    const xml = await res.text();
    if (!res.ok) throw this.s3Error("create multipart upload", res.status, xml);
    const match = xml.match(/<UploadId>([^<]+)<\/UploadId>/);
    if (!match) throw this.s3Error("create multipart upload", res.status, xml);
    return match[1];
  }

  /** Signed PUT url for one part (Content-Type signed, same as single PUT). */
  async createPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    contentType: string,
  ): Promise<string> {
    const { client } = this.require();
    const url =
      `${this.objectUrl(key)}` +
      `?partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}` +
      `&X-Amz-Expires=${PUT_EXPIRY_SECONDS}`;
    const signed = await client.sign(
      new Request(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
      }),
      { aws: { signQuery: true, allHeaders: true } },
    );
    return signed.url;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: PresignedPart[],
  ): Promise<void> {
    const { client } = this.require();
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    const body =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<CompleteMultipartUpload>` +
      sorted
        .map(
          (p) =>
            `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`,
        )
        .join("") +
      `</CompleteMultipartUpload>`;
    const url = `${this.objectUrl(key)}?uploadId=${encodeURIComponent(uploadId)}`;
    const res = await client.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/xml" },
      body,
    });
    const text = await res.text();
    if (!res.ok || text.includes("<Error>")) {
      throw this.s3Error("complete multipart upload", res.status, text);
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    const { client } = this.require();
    const url = `${this.objectUrl(key)}?uploadId=${encodeURIComponent(uploadId)}`;
    const res = await client.fetch(url, { method: "DELETE" });
    // Aborting an upload that is already gone is fine.
    if (!res.ok && res.status !== 404) {
      const text = await res.text();
      throw this.s3Error("abort multipart upload", res.status, text);
    }
  }

  /**
   * Object size via the S3 API (the same endpoint browsers PUT to).
   * Returns null on 404; throws on other failures. Bounded so a stuck
   * endpoint cannot hang completion verification.
   */
  protected async headSize(key: string): Promise<number | null> {
    const { client } = this.require();
    try {
      const res = await client.fetch(this.objectUrl(key), {
        method: "HEAD",
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw this.s3Error("head object", res.status, `status ${res.status}`);
      }
      const size = Number(res.headers.get("content-length"));
      if (!Number.isFinite(size)) {
        throw this.s3Error("head object", res.status, "missing content-length");
      }
      return size;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      console.error("storage head object failed:", err);
      throw new ApiError(502, "STORAGE_ERROR", "Storage operation failed (head object).");
    }
  }

  /** S3-only verification: HEAD the object (no binding involved). */
  async verifyObject(key: string, expectedSize: number): Promise<void> {
    const size = await this.headSize(key);
    if (size === null) throw notFound("Uploaded object not found in storage.");
    if (size !== expectedSize) {
      throw new ApiError(
        409,
        "SIZE_MISMATCH",
        `Uploaded object size (${size}) does not match the expected size (${expectedSize}).`,
      );
    }
  }

  /**
   * Best-effort single-object delete through the S3 API. Never throws:
   * absence/failure is acceptable for cleanup (including "storage not
   * configured", which is logged and skipped).
   */
  async deleteObject(key: string): Promise<void> {
    try {
      const { cfg, client } = this.require();
      const res = await client.fetch(`${cfg.endpoint}/${cfg.bucket}/${encodeKey(key)}`, {
        method: "DELETE",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok && res.status !== 404) {
        const text = await res.text();
        console.error(`storage delete object failed (${res.status}):`, text.slice(0, 500));
      }
    } catch (err) {
      console.error("storage delete object failed:", err);
    }
  }

  /**
   * Batch delete through the S3 API (chunked; 404s are fine). Throws on
   * hard failure so a purge that cannot reach storage leaves D1 rows intact
   * instead of silently orphaning bytes.
   */
  async deleteObjects(keys: string[]): Promise<void> {
    if (!keys.length) return;
    const { cfg, client } = this.require();
    let failed = 0;
    let lastDetail = "";
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      await Promise.all(
        chunk.map(async (key) => {
          try {
            const res = await client.fetch(
              `${cfg.endpoint}/${cfg.bucket}/${encodeKey(key)}`,
              { method: "DELETE", signal: AbortSignal.timeout(5000) },
            );
            if (!res.ok && res.status !== 404) {
              failed += 1;
              lastDetail = `status ${res.status}`;
            }
          } catch {
            failed += 1;
            lastDetail = "network error";
          }
        }),
      );
    }
    if (failed > 0) {
      throw this.s3Error(
        "delete objects",
        502,
        `${failed} of ${keys.length} deletes failed (${lastDetail})`,
      );
    }
  }

  protected s3Error(op: string, status: number, detail: string): ApiError {
    console.error(`storage ${op} failed (${status}):`, detail.slice(0, 500));
    return new ApiError(502, "STORAGE_ERROR", `Storage operation failed (${op}).`);
  }
}
