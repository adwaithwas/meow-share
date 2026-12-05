import { useState, type FormEvent } from "react";
import { Lock } from "lucide-react";
import { ShareArtwork } from "./ShareArtwork";

/**
 * Visitor password gate. The password exists only in this component's state
 * for the lifetime of the submit — it is never written to storage or URLs.
 */
export function PasswordGate({
  folderName,
  error,
  busy,
  notice,
  onUnlock,
}: {
  folderName: string;
  error: string | null;
  busy: boolean;
  notice?: string | null;
  /** Returns true when the unlock succeeded (input is cleared then). */
  onUnlock: (password: string) => Promise<boolean>;
}) {
  const [password, setPassword] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!password || busy) return;
    const ok = await onUnlock(password);
    if (ok) setPassword("");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-950 px-4 py-10">
      <div className="w-full max-w-sm animate-fade-in">
        <div className="mb-6 flex flex-col items-center text-center">
          <ShareArtwork
            seed={folderName}
            className="mb-4 size-24 rounded-2xl shadow-2xl shadow-black/50"
            iconSize="size-10"
          />
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            {folderName}
          </h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-zinc-500">
            <Lock className="size-3.5" />
            This folder is password protected
          </p>
        </div>

        <form
          onSubmit={submit}
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5"
        >
          <div>
            <label
              htmlFor="share-password"
              className="mb-1.5 block text-xs font-medium text-zinc-400"
            >
              Password
            </label>
            <input
              id="share-password"
              type="password"
              required
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={busy}
              placeholder="••••••••••"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none disabled:opacity-60"
            />
          </div>

          {(error || notice) && (
            <p
              className={`animate-fade-in rounded-lg border px-3 py-2 text-xs ${
                error
                  ? "border-red-900/60 bg-red-950/40 text-red-400"
                  : "border-zinc-800 bg-zinc-900 text-zinc-400"
              }`}
            >
              {error ?? notice}
            </p>
          )}

          <button
            type="submit"
            disabled={busy || !password}
            className="w-full rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
          >
            {busy ? "Unlocking…" : "Unlock folder"}
          </button>

          <p className="text-center text-[11px] leading-relaxed text-zinc-600">
            You won’t need to enter it again on this device for seven days.
          </p>
        </form>
      </div>
    </div>
  );
}
