import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Upload, X, CheckCircle2, AlertCircle } from "lucide-react";
import { uploadFile, abortUpload, type UploadToken } from "../lib/uploads";
import { formatBytes } from "../lib/format";

type UploadStatus = "queued" | "uploading" | "done" | "error" | "cancelled";

interface UploadItem {
  id: string;
  file: File;
  fileName: string;
  total: number;
  loaded: number;
  status: UploadStatus;
  error?: string;
  token: UploadToken;
  target: { projectId?: string | null; folderId?: string | null };
}

interface UploadsContextValue {
  enqueue: (
    files: FileList | File[],
    target: { projectId?: string | null; folderId?: string | null },
  ) => void;
  items: UploadItem[];
  cancel: (id: string) => void;
  dismiss: (id: string) => void;
  clearDone: () => void;
}

const UploadsContext = createContext<UploadsContextValue | null>(null);

export function UploadsProvider({ children }: { children: ReactNode }) {
  // The ref is the source of truth for the runner; state mirrors it for UI.
  const itemsRef = useRef<UploadItem[]>([]);
  const [items, setItems] = useState<UploadItem[]>([]);
  const runningRef = useRef(false);

  const sync = useCallback(() => {
    setItems([...itemsRef.current]);
  }, []);

  const patch = useCallback(
    (id: string, next: Partial<UploadItem>) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item) return;
      Object.assign(item, next);
      sync();
    },
    [sync],
  );

  const runQueue = useCallback(async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      for (;;) {
        const next = itemsRef.current.find((i) => i.status === "queued");
        if (!next) break;
        patch(next.id, { status: "uploading" });
        try {
          await uploadFile(
            next.file,
            next.target,
            (loaded, total) => patch(next.id, { loaded, total }),
            next.token,
          );
          if (next.token.cancelled) {
            patch(next.id, { status: "cancelled" });
          } else {
            patch(next.id, { status: "done", loaded: next.total });
            window.dispatchEvent(new CustomEvent("meow:workspace-changed"));
          }
        } catch (err) {
          const cancelled =
            (err instanceof DOMException && err.name === "AbortError") ||
            next.token.cancelled;
          patch(next.id, {
            status: cancelled ? "cancelled" : "error",
            error: cancelled
              ? undefined
              : err instanceof Error
                ? err.message
                : "Upload failed.",
          });
        }
      }
    } finally {
      runningRef.current = false;
    }
  }, [patch]);

  const enqueue = useCallback(
    (
      files: FileList | File[],
      target: { projectId?: string | null; folderId?: string | null },
    ) => {
      const list = Array.from(files);
      if (!list.length) return;
      for (const file of list) {
        itemsRef.current.push({
          id: crypto.randomUUID(),
          file,
          fileName: file.name,
          total: file.size,
          loaded: 0,
          status: "queued",
          token: { cancelled: false },
          target,
        });
      }
      sync();
      void runQueue();
    },
    [runQueue, sync],
  );

  const cancel = useCallback(
    (id: string) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item) return;
      item.token.cancelled = true;
      if (item.token.uploadId) void abortUpload(item.token.uploadId);
      if (item.status === "queued") patch(id, { status: "cancelled" });
    },
    [patch],
  );

  const dismiss = useCallback(
    (id: string) => {
      itemsRef.current = itemsRef.current.filter((i) => i.id !== id);
      sync();
    },
    [sync],
  );

  const clearDone = useCallback(() => {
    itemsRef.current = itemsRef.current.filter(
      (i) => i.status !== "done" && i.status !== "cancelled",
    );
    sync();
  }, [sync]);

  return (
    <UploadsContext.Provider
      value={{ enqueue, items, cancel, dismiss, clearDone }}
    >
      {children}
    </UploadsContext.Provider>
  );
}

export function useUploads(): UploadsContextValue {
  const ctx = useContext(UploadsContext);
  if (!ctx) throw new Error("useUploads must be used inside <UploadsProvider>");
  return ctx;
}

/** Floating dock listing uploads with progress bars. */
export function UploadDock() {
  const { items, dismiss, clearDone, cancel } = useUploads();
  if (!items.length) return null;
  const active = items.some(
    (i) => i.status === "uploading" || i.status === "queued",
  );

  return (
    <div className="pointer-events-none fixed bottom-24 right-6 z-40 w-80 space-y-2">
      <div className="pointer-events-auto rounded-xl border border-zinc-800 bg-zinc-900/95 shadow-2xl shadow-black/40 backdrop-blur">
        <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
          <span className="flex items-center gap-2 text-xs font-medium text-zinc-300">
            <Upload className="size-3.5 text-violet-400" />
            {active ? "Uploading…" : "Uploads"}
          </span>
          <button
            onClick={clearDone}
            className="text-xs text-zinc-500 hover:text-zinc-300"
          >
            Clear
          </button>
        </div>
        <ul className="max-h-64 divide-y divide-zinc-800/70 overflow-y-auto">
          {items.map((item) => (
            <li key={item.id} className="px-3 py-2">
              <div className="flex items-center gap-2">
                <span
                  className="min-w-0 flex-1 truncate text-xs text-zinc-200"
                  title={item.fileName}
                >
                  {item.fileName}
                </span>
                {item.status === "uploading" && item.total > 0 && (
                  <span className="text-[11px] tabular-nums text-zinc-500">
                    {Math.floor((item.loaded / item.total) * 100)}%
                  </span>
                )}
                {item.status === "done" && (
                  <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
                )}
                {item.status === "error" && (
                  <AlertCircle className="size-3.5 shrink-0 text-red-500" />
                )}
                {(item.status === "uploading" || item.status === "queued") && (
                  <button
                    onClick={() => cancel(item.id)}
                    title="Cancel"
                    className="text-zinc-500 hover:text-zinc-200"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
                {(item.status === "done" ||
                  item.status === "error" ||
                  item.status === "cancelled") && (
                  <button
                    onClick={() => dismiss(item.id)}
                    title="Dismiss"
                    className="text-zinc-600 hover:text-zinc-300"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
              {(item.status === "uploading" || item.status === "queued") && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-violet-500 transition-all"
                    style={{
                      width: `${
                        item.total
                          ? Math.max(2, (item.loaded / item.total) * 100)
                          : 2
                      }%`,
                    }}
                  />
                </div>
              )}
              {item.status === "error" && item.error && (
                <p className="mt-1 text-[11px] leading-snug text-red-400">
                  {item.error}
                </p>
              )}
              {item.status === "done" && (
                <p className="mt-0.5 text-[11px] text-zinc-600">
                  {formatBytes(item.total)} uploaded
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
