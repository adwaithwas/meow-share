import { api } from "./api";
import type { FileDTO, UploadIntentResponse } from "./types";
import { probeDurationMs } from "./audio";

export interface UploadToken {
  cancelled: boolean;
  /** Set by uploadFile once the intent exists so callers can abort it. */
  uploadId?: string;
}

const PART_REQUEST_BATCH = 100;
const PART_CONCURRENCY = 3;

interface PutResult {
  status: number;
  etag: string | null;
}

function putWithProgress(
  url: string,
  body: Blob,
  contentType: string,
  onChunk: (loaded: number) => void,
  token?: UploadToken,
): Promise<PutResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => {
      if (token?.cancelled) {
        xhr.abort();
        return;
      }
      onChunk(e.loaded);
    };
    xhr.onload = () =>
      resolve({ status: xhr.status, etag: xhr.getResponseHeader("ETag") });
    xhr.onerror = () => reject(new Error("Network error during upload."));
    xhr.onabort = () =>
      reject(new DOMException("Upload cancelled.", "AbortError"));
    xhr.send(body);
  });
}

function checkCancel(token?: UploadToken) {
  if (token?.cancelled) {
    throw new DOMException("Upload cancelled.", "AbortError");
  }
}

function assertOk(status: number, context: string) {
  if (status >= 200 && status < 300) return;
  if (status === 401 || status === 403) {
    throw new Error(`${context}: storage rejected the request (expired URL?).`);
  }
  throw new Error(`${context}: storage returned ${status}.`);
}

/**
 * Upload one file end-to-end:
 *   intent → single PUT or multipart PUTs → single idempotent complete.
 * `onProgress` receives (loadedBytes, totalBytes).
 */
export async function uploadFile(
  file: File,
  target: { projectId?: string | null; folderId?: string | null },
  onProgress: (loaded: number, total: number) => void,
  token?: UploadToken,
): Promise<FileDTO> {
  checkCancel(token);

  const uploadId = crypto.randomUUID();
  if (token) token.uploadId = uploadId;
  const [intent, durationMs] = await Promise.all([
    api.createIntent({
      uploadId,
      name: file.name,
      size: file.size,
      mime: file.type || "application/octet-stream",
      projectId: target.projectId ?? null,
      folderId: target.folderId ?? null,
    }),
    probeDurationMs(file),
  ]);

  let parts: { partNumber: number; etag: string }[] | undefined;
  if (intent.mode === "single") {
    await uploadSingle(file, intent, onProgress, token);
  } else {
    parts = await uploadMultipart(file, intent, onProgress, token);
  }

  checkCancel(token);
  const { file: done } = await api.completeUpload(uploadId, {
    parts,
    durationMs,
  });
  onProgress(file.size, file.size);
  return done;
}

/** Abort an in-flight upload (best effort; the cron sweeper is the backstop). */
export async function abortUpload(uploadId: string): Promise<void> {
  try {
    await api.abortUpload(uploadId);
  } catch {
    // Ignore — cleanup runs on the schedule if this fails.
  }
}

async function uploadSingle(
  file: File,
  intent: UploadIntentResponse,
  onProgress: (loaded: number, total: number) => void,
  token?: UploadToken,
): Promise<void> {
  if (!intent.putUrl) throw new Error("Storage did not provide an upload URL.");
  checkCancel(token);
  const res = await putWithProgress(
    intent.putUrl,
    file,
    intent.contentType,
    (loaded) => onProgress(loaded, file.size),
    token,
  );
  assertOk(res.status, `Uploading "${file.name}"`);
}

async function uploadMultipart(
  file: File,
  intent: UploadIntentResponse,
  onProgress: (loaded: number, total: number) => void,
  token?: UploadToken,
): Promise<{ partNumber: number; etag: string }[]> {
  if (!intent.multipartId) throw new Error("Missing multipart id.");
  const partSize = intent.partSize;
  const partCount = Math.ceil(file.size / partSize);
  const etags = new Array<string | null>(partCount).fill(null);
  let uploadedBytes = 0;
  let nextPart = 0;
  const urlCache = new Map<number, string>();

  async function ensureUrls(partNumber: number): Promise<string> {
    const cached = urlCache.get(partNumber);
    if (cached) return cached;
    const batchStart =
      Math.floor((partNumber - 1) / PART_REQUEST_BATCH) * PART_REQUEST_BATCH;
    const batch: number[] = [];
    for (
      let n = batchStart + 1;
      n <= Math.min(batchStart + PART_REQUEST_BATCH, partCount);
      n++
    ) {
      if (!etags[n - 1]) batch.push(n);
    }
    const { urls } = await api.requestParts(intent.uploadId, batch);
    for (const [n, url] of Object.entries(urls)) urlCache.set(Number(n), url);
    const url = urlCache.get(partNumber);
    if (!url) throw new Error(`Missing upload url for part ${partNumber}.`);
    return url;
  }

  async function uploadOnePart(partNumber: number): Promise<void> {
    checkCancel(token);
    const start = (partNumber - 1) * partSize;
    const end = Math.min(start + partSize, file.size);
    const blob = file.slice(start, end);
    const url = await ensureUrls(partNumber);
    const res = await putWithProgress(
      url,
      blob,
      intent.contentType,
      (loaded) => onProgress(Math.min(uploadedBytes + loaded, file.size), file.size),
      token,
    );
    assertOk(res.status, `Uploading part ${partNumber} of "${file.name}"`);
    if (!res.etag) throw new Error(`Part ${partNumber} returned no ETag.`);
    etags[partNumber - 1] = res.etag;
    uploadedBytes += end - start;
    onProgress(Math.min(uploadedBytes, file.size), file.size);
  }

  await Promise.all(
    Array.from({ length: Math.min(PART_CONCURRENCY, partCount) }, async () => {
      for (;;) {
        checkCancel(token);
        const partNumber = ++nextPart;
        if (partNumber > partCount) return;
        await uploadOnePart(partNumber);
      }
    }),
  );
  checkCancel(token);

  return etags.map((etag, i) => ({ partNumber: i + 1, etag: etag ?? "" }));
}
