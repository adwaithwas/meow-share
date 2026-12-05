import { Zip, ZipPassThrough } from "fflate";
import { api, ApiError } from "./api";

export interface ZipEntry {
  id: string;
  name: string;
  size: number;
  path: string;
  url: string;
}

interface SaveFilePickerWindow {
  showSaveFilePicker(options: {
    suggestedName?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }): Promise<{
    createWritable(): Promise<{
      write(chunk: Uint8Array): Promise<void>;
      close(): Promise<void>;
      abort(): Promise<void>;
    }>;
  }>;
}

const FALLBACK_MEMORY_CAP = 200 * 1024 * 1024; // 200 MiB

function throwIfCancelled(signal?: { cancelled: boolean }) {
  if (signal?.cancelled) {
    throw new DOMException("Download cancelled.", "AbortError");
  }
}

interface Sink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

async function openPickerSink(archiveName: string): Promise<Sink | null> {
  const w = window as unknown as Partial<SaveFilePickerWindow> & {
    isSecureContext: boolean;
  };
  if (typeof w.showSaveFilePicker !== "function" || !w.isSecureContext) {
    return null;
  }
  try {
    const handle = await w.showSaveFilePicker({
      suggestedName: `${archiveName}.zip`,
      types: [
        { description: "ZIP archive", accept: { "application/zip": [".zip"] } },
      ],
    });
    const writable = await handle.createWritable();
    return {
      write: (chunk) => writable.write(chunk),
      close: () => writable.close(),
      abort: () => writable.abort(),
    };
  } catch (err) {
    // User cancelled the picker: propagate. Unsupported/no activation:
    // fall back to the in-memory path.
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return null;
  }
}

/**
 * Stream a ZIP archive to disk (File System Access API) or, as a fallback,
 * assemble it in memory and hand it to the browser's download manager.
 * Entries are fetched from short-lived signed urls one at a time; if a url
 * expires mid-run the entries are re-authorized once.
 */
export async function downloadZip(opts: {
  entries: ZipEntry[];
  archiveName: string;
  authorize: () => Promise<ZipEntry[]>;
  onProgress: (loadedBytes: number, totalBytes: number) => void;
  signal?: { cancelled: boolean };
}): Promise<void> {
  const { archiveName, authorize, onProgress, signal } = opts;
  let entries = opts.entries;
  if (!entries.length) throw new Error("Nothing to download.");
  const totalBytes = entries.reduce((sum, e) => sum + e.size, 0);

  const sink = await openPickerSink(archiveName);
  if (!sink && totalBytes > FALLBACK_MEMORY_CAP) {
    throw new Error(
      "This download is too large for the in-memory fallback. " +
        "Use Chrome or Edge (they stream ZIPs straight to disk), or select fewer files.",
    );
  }

  const chunks: Uint8Array[] = [];
  let writeChain: Promise<void> = Promise.resolve();
  let writeError: unknown = null;

  const zip = new Zip((err, data) => {
    if (err) {
      writeError ??= err;
      return;
    }
    if (sink) {
      writeChain = writeChain
        .then(() => sink.write(data))
        .catch((e) => {
          writeError ??= e;
        });
    } else {
      chunks.push(data);
    }
  });

  let authorizedOnce = false;
  let loaded = 0;

  for (let i = 0; i < entries.length; i++) {
    throwIfCancelled(signal);
    if (writeError) throw writeError;

    let entry = entries[i];
    let res = await fetch(entry.url);
    if (res.status === 403 || res.status === 401) {
      if (authorizedOnce) {
        throw new ApiError(
          "Download links expired — please try again.",
          "URL_EXPIRED",
          res.status,
        );
      }
      authorizedOnce = true;
      entries = await authorize();
      entry = entries[i];
      if (!entry) throw new ApiError("Download list changed.", "STALE", 409);
      res = await fetch(entry.url);
    }
    if (!res.ok || !res.body) {
      throw new ApiError(
        `Could not download "${entry.name}" (${res.status}).`,
        "DOWNLOAD_FAILED",
        res.status,
      );
    }

    const file = new ZipPassThrough(entry.path);
    zip.add(file);
    const reader = res.body.getReader();
    for (;;) {
      throwIfCancelled(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength) {
        file.push(value, false);
        loaded += value.byteLength;
        onProgress(Math.min(loaded, totalBytes), totalBytes);
      }
    }
    file.push(new Uint8Array(0), true);
  }

  zip.end();
  await writeChain;
  if (writeError) throw writeError;
  throwIfCancelled(signal);

  if (sink) {
    await sink.close();
    return;
  }

  // fflate chunks are Uint8Array<ArrayBufferLike>; they are valid BlobParts
  // at runtime (the ArrayBufferLike generic only trips TS's BlobPart check).
  const blob = new Blob(chunks as unknown as BlobPart[], {
    type: "application/zip",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${archiveName}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Authorize + stream a ZIP for a folder, project or explicit file list. */
export async function downloadContainer(
  body: {
    fileIds?: string[];
    folderId?: string | null;
    projectId?: string | null;
  },
  archiveName: string | undefined,
  onProgress: (loaded: number, total: number) => void,
  signal?: { cancelled: boolean },
): Promise<void> {
  const authorized = await api.authorizeDownloads(body);
  await downloadZip({
    entries: authorized.entries,
    archiveName: archiveName ?? authorized.archiveName,
    authorize: () => api.authorizeDownloads(body).then((r) => r.entries),
    onProgress,
    signal,
  });
}
