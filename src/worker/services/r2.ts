import { AwsClient } from "aws4fetch";
import type { WorkerEnv } from "../env";
import { ApiError, notFound } from "../errors";

/** Signed GET urls are short-lived (~5 minutes) per security policy. */
export const GET_EXPIRY_SECONDS = 300;
/** Signed PUT urls last longer so a single upload can finish; refreshable. */
export const PUT_EXPIRY_SECONDS = 900;
/** Uniform multipart part size — R2 requires >= 5 MiB except the last part. */
export const PART_SIZE = 8 * 1024 * 1024;
/** Files larger than one part use multipart upload. */
export const MULTIPART_THRESHOLD = PART_SIZE;
/** Maximum number of parts (S3/R2 limit). */
export const MAX_PARTS = 10_000;

export interface PresignedPart {
  partNumber: number;
  etag: string;
}

function encodeKey(key: string): string {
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
 * R2 access through the S3-compatible API.
 *
 * The Workers R2 binding cannot generate presigned URLs, so signing is done
 * with `aws4fetch` (fetch + SubtleCrypto, designed for Workers). Credentials
 * never leave the Worker. Object reads/writes for verification/cleanup use the
 * R2 binding instead.
 */
export class R2Service {
  private readonly client: AwsClient;
  private readonly endpoint: string;
  private readonly bucket: string;

  constructor(env: WorkerEnv) {
    if (!env.CF_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY) {
      throw new ApiError(
        500,
        "R2_NOT_CONFIGURED",
        "Storage is not configured on the server.",
      );
    }
    this.client = new AwsClient({
      service: "s3",
      region: "auto",
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    });
    this.endpoint = `https://${env.CF_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    this.bucket = env.R2_BUCKET_NAME ?? "meow-share";
  }

  /** Short-lived signed GET url; supports HTTP Range requests and seeking. */
  async presignGet(key: string, downloadName?: string): Promise<string> {
    let query = `X-Amz-Expires=${GET_EXPIRY_SECONDS}`;
    if (downloadName) {
      const ascii = downloadName.replace(/[^\x20-\x7e]/g, "_");
      const disposition = `attachment; filename="${ascii.replaceAll('"', "'")}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
      query += `&response-content-disposition=${encodeURIComponent(disposition)}`;
    }
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}?${query}`;
    const signed = await this.client.sign(new Request(url, { method: "GET" }), {
      aws: { signQuery: true },
    });
    return signed.url;
  }

  /**
   * Signed PUT url. The Content-Type is part of the signature: the browser
   * must send exactly `contentType` on the upload request.
   */
  async presignPut(key: string, contentType: string): Promise<string> {
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}?X-Amz-Expires=${PUT_EXPIRY_SECONDS}`;
    const signed = await this.client.sign(
      new Request(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
      }),
      { aws: { signQuery: true, allHeaders: true } },
    );
    return signed.url;
  }

  /** Create a multipart upload; returns the S3 UploadId. */
  async createMultipart(key: string, contentType: string): Promise<string> {
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}?uploads`;
    const res = await this.client.fetch(url, {
      method: "POST",
      headers: { "Content-Type": contentType },
    });
    const xml = await res.text();
    if (!res.ok) throw this.r2Error("create multipart upload", res.status, xml);
    const match = xml.match(/<UploadId>([^<]+)<\/UploadId>/);
    if (!match) throw this.r2Error("create multipart upload", res.status, xml);
    return match[1];
  }

  /** Signed PUT url for one part (Content-Type signed, same as single PUT). */
  async presignPart(
    key: string,
    multipartId: string,
    partNumber: number,
    contentType: string,
  ): Promise<string> {
    const url =
      `${this.endpoint}/${this.bucket}/${encodeKey(key)}` +
      `?partNumber=${partNumber}&uploadId=${encodeURIComponent(multipartId)}` +
      `&X-Amz-Expires=${PUT_EXPIRY_SECONDS}`;
    const signed = await this.client.sign(
      new Request(url, {
        method: "PUT",
        headers: { "Content-Type": contentType },
      }),
      { aws: { signQuery: true, allHeaders: true } },
    );
    return signed.url;
  }

  async completeMultipart(
    key: string,
    multipartId: string,
    parts: PresignedPart[],
  ): Promise<void> {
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
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}?uploadId=${encodeURIComponent(multipartId)}`;
    const res = await this.client.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/xml" },
      body,
    });
    const text = await res.text();
    if (!res.ok || text.includes("<Error>")) {
      throw this.r2Error("complete multipart upload", res.status, text);
    }
  }

  async abortMultipart(key: string, multipartId: string): Promise<void> {
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}?uploadId=${encodeURIComponent(multipartId)}`;
    const res = await this.client.fetch(url, { method: "DELETE" });
    // Aborting an upload that is already gone is fine.
    if (!res.ok && res.status !== 404) {
      const text = await res.text();
      throw this.r2Error("abort multipart upload", res.status, text);
    }
  }

  /**
   * Object size via the S3 API (same endpoint the browser PUTs to).
   * Returns null on 404; throws on other failures. Bounded so a stuck
   * endpoint cannot hang completion verification.
   */
  async headSize(key: string): Promise<number | null> {
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}`;
    try {
      const res = await this.client.fetch(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(5000),
      });
      if (res.status === 404) return null;
      if (!res.ok) {
        throw this.r2Error("head object", res.status, `status ${res.status}`);
      }
      const size = Number(res.headers.get("content-length"));
      if (!Number.isFinite(size)) {
        throw this.r2Error("head object", res.status, "missing content-length");
      }
      return size;
    } catch (err) {
      if (err instanceof ApiError) throw err;
      console.error("R2 head object failed:", err);
      throw new ApiError(502, "STORAGE_ERROR", "Storage operation failed (head object).");
    }
  }

  /**
   * Best-effort object delete through the S3 API. Used alongside the
   * binding delete so local-dev uploads (presigned to real R2) are cleaned
   * up too. Never throws: absence/failure is acceptable for cleanup.
   */
  async deleteObject(key: string): Promise<void> {
    const url = `${this.endpoint}/${this.bucket}/${encodeKey(key)}`;
    try {
      const res = await this.client.fetch(url, {
        method: "DELETE",
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok && res.status !== 404) {
        const text = await res.text();
        console.error(`R2 delete object failed (${res.status}):`, text.slice(0, 500));
      }
    } catch (err) {
      console.error("R2 delete object failed:", err);
    }
  }

  private r2Error(op: string, status: number, detail: string): ApiError {
    console.error(`R2 ${op} failed (${status}):`, detail.slice(0, 500));
    return new ApiError(502, "STORAGE_ERROR", `Storage operation failed (${op}).`);
  }
}

/**
 * Verify an object exists and has the expected size.
 *
 * Binding first (fast path — matches production, where the presigned PUT
 * and the binding share one bucket). On a binding miss the check falls back
 * to the S3 API, because in local dev the browser PUTs to real R2 while the
 * BUCKET binding is an isolated emulation — a miss there does not mean the
 * upload failed. Fail closed: missing/unequal size is always an error, and
 * an unconfigured R2 (no credentials) surfaces as R2_NOT_CONFIGURED rather
 * than a misleading 404.
 */
export async function headObject(
  env: WorkerEnv,
  key: string,
  expectedSize: number,
): Promise<void> {
  let size: number | null = null;
  try {
    const obj = await env.BUCKET.head(key);
    if (obj) size = obj.size;
  } catch (err) {
    console.error("R2 binding head failed, falling back to S3:", err);
  }
  if (size === null) {
    let s3Size: number | null;
    try {
      const r2 = new R2Service(env); // throws R2_NOT_CONFIGURED when unconfigured
      s3Size = await r2.headSize(key);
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
