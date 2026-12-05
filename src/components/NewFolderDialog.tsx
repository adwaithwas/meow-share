import { useState, type FormEvent } from "react";
import { FolderPlus, Share2, X } from "lucide-react";
import { ApiError, api } from "../lib/api";
import type { Target } from "../lib/api";
import { friendlyShareError } from "../lib/shareError";

export interface CreatedFolder {
  folderId: string;
  folderName: string;
  mint?: { token: string; url?: string };
}

/**
 * Create-folder dialog with the backend's optional share settings.
 * Passwords live only in component state for the request — never persisted.
 */
export function NewFolderDialog({
  target,
  onCreated,
  onClose,
}: {
  target: Target;
  onCreated: (created: CreatedFolder) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [share, setShare] = useState(false);
  const [password, setPassword] = useState("");
  const [allowDownloads, setAllowDownloads] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.createFolder(
        name.trim(),
        target,
        share
          ? {
              enabled: true,
              allowDownloads,
              ...(password ? { password } : {}),
            }
          : undefined,
      );
      onCreated({
        folderId: res.folder.id,
        folderName: res.folder.name,
        mint: res.share?.token
          ? { token: res.share.token, url: res.share.url }
          : undefined,
      });
    } catch (err) {
      setError(
        err instanceof ApiError
          ? friendlyShareError(err.code, err.message)
          : "Couldn’t create the folder.",
      );
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="presentation"
    >
      <form
        onSubmit={submit}
        className="w-full max-w-sm animate-fade-in rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl shadow-black/60"
        role="dialog"
        aria-modal="true"
        aria-label="New folder"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <span className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
            <FolderPlus className="size-4 text-violet-400" />
            New folder
          </span>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded p-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-5">
          <div>
            <label
              htmlFor="folder-name"
              className="mb-1.5 block text-xs font-medium text-zinc-400"
            >
              Name
            </label>
            <input
              id="folder-name"
              required
              autoFocus
              maxLength={255}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Summer Mix"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none"
            />
          </div>

          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-800 bg-zinc-950/50 p-3">
            <input
              type="checkbox"
              checked={share}
              onChange={(e) => setShare(e.target.checked)}
              className="mt-0.5 size-4 accent-violet-600"
            />
            <span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                <Share2 className="size-3.5 text-violet-400" />
                Share this folder
              </span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-zinc-600">
                Creates a public link you can copy right after.
              </span>
            </span>
          </label>

          {share && (
            <div className="space-y-3 pl-1 animate-fade-in">
              <div>
                <label
                  htmlFor="folder-password"
                  className="mb-1.5 block text-xs font-medium text-zinc-400"
                >
                  Password <span className="text-zinc-600">(optional)</span>
                </label>
                <input
                  id="folder-password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Leave empty for an open link"
                  minLength={10}
                  maxLength={128}
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none"
                />
                {password && password.length < 10 && (
                  <p className="mt-1 text-[11px] text-amber-500">
                    Passwords need at least 10 characters.
                  </p>
                )}
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
                <input
                  type="checkbox"
                  checked={allowDownloads}
                  onChange={(e) => setAllowDownloads(e.target.checked)}
                  className="size-4 accent-violet-600"
                />
                Let visitors download tracks and ZIPs
              </label>
            </div>
          )}

          {error && (
            <p className="animate-fade-in rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-400">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-zinc-800 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-lg border border-zinc-800 px-4 py-2 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-200 disabled:opacity-60"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim() || (share && password.length > 0 && password.length < 10)}
            className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
          >
            {busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </div>
  );
}
