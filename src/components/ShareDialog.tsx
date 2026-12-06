import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { ApiError, api } from "../lib/api";
import type { ShareDto } from "../lib/types";
import { friendlyShareError } from "../lib/shareError";

/**
 * Owner share management dialog.
 *
 * State machine (driven by GET /share, which returns the settings plus the
 * recoverable URL):
 *  - not shared        → "Enable sharing" setup panel
 *  - active + URL      → always-visible link, password & downloads controls
 *  - active, no URL    → legacy link (pre-recovery) notice + regenerate
 *  - disabled + token  → "Sharing is off" + turn on (same URL restored)
 *  - revoked           → "Generate link"
 *
 * Password set/change/remove never rotates the token: the URL shown here
 * stays identical across those operations.
 */
export function ShareDialog({
  folderId,
  folderName,
  /** Fresh token/url when the dialog is opened right after generation. */
  initialMint,
  onClose,
}: {
  folderId: string;
  folderName: string;
  initialMint?: { token: string; url?: string };
  onClose: () => void;
}) {
  const [share, setShare] = useState<ShareDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(
    initialMint ? mintUrl(initialMint.token, initialMint.url) : null,
  );
  const [copied, setCopied] = useState(false);
  const [password, setPassword] = useState("");
  const [editingPassword, setEditingPassword] = useState(false);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    try {
      const r = await api.getShare(folderId);
      setShare(r.share);
      // Recovered URL wins; keep a freshly minted one if recovery fails
      // (e.g. key rotated between mint and load) — that link still works.
      if (r.url) setLinkUrl(r.url);
      setError(null);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? friendlyShareError(err.code, err.message)
          : "Couldn’t load share settings.",
      );
    } finally {
      setLoading(false);
    }
  }, [folderId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, [onClose]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? friendlyShareError(err.code, err.message)
          : "That didn’t work — please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function enable() {
    await run(async () => {
      const r = await api.setShare(folderId, { enabled: true });
      setShare(r.share);
      if (r.token) setLinkUrl(mintUrl(r.token, r.url));
    });
  }

  async function disable() {
    if (!window.confirm("Turn sharing off? The current link stops working.")) {
      return;
    }
    await run(async () => {
      const r = await api.setShare(folderId, { enabled: false });
      setShare(r.share);
      // The URL stays recoverable while disabled — it resumes on turn-on.
    });
  }

  async function toggleDownloads() {
    if (!share) return;
    await run(async () => {
      const r = await api.setShare(folderId, {
        allowDownloads: !share.allowDownloads,
      });
      setShare(r.share);
    });
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    if (!password) return;
    await run(async () => {
      // Password operations never touch the token: linkUrl is untouched.
      const r = await api.setSharePassword(folderId, password);
      if (r.share) setShare(r.share);
      setPassword("");
      setEditingPassword(false);
    });
  }

  async function removePassword() {
    if (
      !window.confirm(
        "Remove the password? Anyone with the link will get in without one.",
      )
    )
      return;
    await run(async () => {
      const r = await api.setSharePassword(folderId, null);
      if (r.share) setShare(r.share);
    });
  }

  async function revoke() {
    if (
      !window.confirm(
        "Revoke this link? Everyone currently using it loses access immediately. You can generate a new link afterwards.",
      )
    )
      return;
    await run(async () => {
      const r = await api.revokeShare(folderId);
      setShare(r.share);
      setLinkUrl(null);
    });
  }

  async function regenerate() {
    // Any live link (shown or lost) dies on regeneration — always confirm.
    if ((linkUrl || share?.active) && share?.enabled !== false) {
      if (
        !window.confirm(
          "Generate a new link? The current one stops working immediately.",
        )
      )
        return;
    }
    await run(async () => {
      const r = await api.regenerateShare(folderId);
      setShare(r.share);
      if (r.token) {
        setLinkUrl(mintUrl(r.token, r.url));
        setCopied(false);
      }
    });
  }

  async function copyLink() {
    if (!linkUrl) return;
    try {
      await navigator.clipboard.writeText(linkUrl);
      setCopied(true);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => setCopied(false), 2200);
    } catch {
      // Clipboard unavailable (insecure context): select for manual copy.
      linkInputRef.current?.select();
    }
  }

  const active = Boolean(share?.active);
  const hasToken = Boolean(share?.hasToken);
  const revoked = Boolean(share?.revoked);
  const needsSetup = !share || (!hasToken && !revoked);
  const paused = Boolean(share) && hasToken && !active && !revoked;
  const legacy = active && !linkUrl;
  const showLink = Boolean(linkUrl) && (active || paused);
  const controlsOn = hasToken && !revoked;
  const allowDownloads = share?.allowDownloads ?? false;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="presentation"
    >
      <div
        className="w-full max-w-md animate-fade-in rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl shadow-black/60"
        role="dialog"
        aria-modal="true"
        aria-label={`Share "${folderName}"`}
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
              Share folder
            </p>
            <h2 className="truncate text-sm font-semibold text-zinc-100">
              {folderName}
            </h2>
          </div>
          <button
            onClick={onClose}
            title="Close"
            className="rounded p-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-5 px-5 py-5">
          {loading && (
            <div className="flex items-center gap-2 py-6 text-sm text-zinc-500">
              <Loader2 className="size-4 animate-spin" />
              Loading settings…
            </div>
          )}

          {!loading && error && (
            <p className="animate-fade-in rounded-lg border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-400">
              {error}
            </p>
          )}

          {!loading && (share || (needsSetup && !error)) && (
            <>
              {/* Not shared yet — setup panel */}
              {needsSetup && (
                <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                  <div className="flex items-start gap-2">
                    <Link2 className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />
                    <div>
                      <p className="text-xs font-medium text-zinc-300">
                        Not shared yet
                      </p>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                        Create a public link for this folder. You can add a
                        password or allow downloads at any time.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={enable}
                    disabled={busy}
                    className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
                  >
                    <Link2 className="size-3.5" />
                    {busy ? "Enabling…" : "Enable sharing"}
                  </button>
                </div>
              )}

              {/* Revoked */}
              {!needsSetup && revoked && (
                <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                  <p className="flex items-start gap-2 text-xs leading-relaxed text-zinc-400">
                    <Link2 className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />
                    This link was revoked and no longer works.
                  </p>
                  <button
                    onClick={regenerate}
                    disabled={busy}
                    className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
                  >
                    <RefreshCw className={`size-3.5 ${busy ? "animate-spin" : ""}`} />
                    Generate link
                  </button>
                </div>
              )}

              {/* Disabled but recoverable — turn back on */}
              {!needsSetup && !revoked && paused && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                  <p className="text-xs text-zinc-400">
                    Sharing is off — the link is paused.
                  </p>
                  <button
                    onClick={enable}
                    disabled={busy}
                    className="shrink-0 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
                  >
                    Turn on sharing
                  </button>
                </div>
              )}

              {/* Link — always visible whenever it can be recovered */}
              {showLink && linkUrl && (
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-zinc-400">
                    Share link
                  </label>
                  <div className="flex gap-2">
                    <input
                      ref={linkInputRef}
                      readOnly
                      value={linkUrl}
                      onFocus={(e) => e.currentTarget.select()}
                      className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300 focus:border-violet-600 focus:outline-none"
                    />
                    <button
                      onClick={copyLink}
                      disabled={busy}
                      className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                        copied
                          ? "bg-emerald-600/15 text-emerald-400"
                          : "bg-violet-600 text-white hover:bg-violet-500"
                      }`}
                    >
                      {copied ? (
                        <>
                          <Check className="size-3.5" />
                          Copied!
                        </>
                      ) : (
                        <>
                          <Copy className="size-3.5" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] leading-relaxed text-zinc-600">
                    {paused
                      ? "Sharing is off, so this link is paused until you turn it back on."
                      : "Anyone with this link can open this folder — keep it private."}
                  </p>
                </div>
              )}

              {/* Legacy link — active but not recoverable */}
              {legacy && (
                <div className="space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/60 p-3">
                  <p className="flex items-start gap-2 text-xs leading-relaxed text-zinc-400">
                    <Link2 className="mt-0.5 size-3.5 shrink-0 text-zinc-600" />
                    This link was created before recoverable links were
                    enabled, so its URL can’t be displayed here — but it still
                    works. Generate a new link to make the URL visible; the old
                    URL stops working immediately.
                  </p>
                  <button
                    onClick={regenerate}
                    disabled={busy}
                    className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
                  >
                    <RefreshCw className={`size-3.5 ${busy ? "animate-spin" : ""}`} />
                    Generate new link
                  </button>
                </div>
              )}

              {/* Password */}
              <div className="space-y-2 border-t border-zinc-800 pt-4">
                <p className="text-xs font-medium text-zinc-400">
                  Password protection
                </p>
                {!controlsOn ? (
                  <p className="text-[11px] leading-relaxed text-zinc-600">
                    {needsSetup
                      ? "Enable sharing first to add a password."
                      : "Generate a link first to add a password."}
                  </p>
                ) : share?.hasPassword && !editingPassword ? (
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-xs text-zinc-500">
                      Visitors must enter a password.
                    </p>
                    <div className="flex shrink-0 gap-2">
                      <button
                        onClick={() => setEditingPassword(true)}
                        disabled={busy}
                        className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-60"
                      >
                        Change
                      </button>
                      <button
                        onClick={removePassword}
                        disabled={busy}
                        className="rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:border-red-900 hover:text-red-400 disabled:opacity-60"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={submitPassword} className="flex gap-2">
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 10 characters"
                      minLength={10}
                      maxLength={128}
                      autoComplete="new-password"
                      className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-violet-600 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy || password.length < 10}
                      className="shrink-0 rounded-lg bg-violet-600 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-violet-500 disabled:opacity-60"
                    >
                      {share?.hasPassword ? "Update" : "Set"}
                    </button>
                    {share?.hasPassword && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPassword(false);
                          setPassword("");
                        }}
                        disabled={busy}
                        className="shrink-0 rounded-lg border border-zinc-800 px-3 py-2 text-xs font-medium text-zinc-400 hover:text-zinc-200"
                      >
                        Cancel
                      </button>
                    )}
                  </form>
                )}
                {controlsOn && (
                  <p className="text-[11px] text-zinc-600">
                    Changing or removing the password signs everyone out. The
                    link itself stays the same.
                  </p>
                )}
              </div>

              {/* Downloads */}
              <div className="flex items-center justify-between gap-3 border-t border-zinc-800 pt-4">
                <div>
                  <p className="text-xs font-medium text-zinc-400">
                    Allow downloads
                  </p>
                  <p className="mt-0.5 text-[11px] text-zinc-600">
                    {controlsOn
                      ? "Visitors can save tracks and ZIP the folder."
                      : "Turn sharing on first."}
                  </p>
                </div>
                <button
                  role="switch"
                  aria-checked={allowDownloads}
                  onClick={toggleDownloads}
                  disabled={busy || !controlsOn}
                  title={
                    controlsOn
                      ? allowDownloads
                        ? "Downloads on"
                        : "Downloads off"
                      : "Turn sharing on first"
                  }
                  className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-40 ${
                    allowDownloads ? "bg-violet-600" : "bg-zinc-700"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 size-4 rounded-full bg-white transition-all ${
                      allowDownloads ? "left-4.5" : "left-0.5"
                    }`}
                  />
                </button>
              </div>

              {/* Danger zone */}
              {active && (
                <div className="flex flex-wrap gap-2 border-t border-zinc-800 pt-4">
                  {!legacy && (
                    <button
                      onClick={regenerate}
                      disabled={busy}
                      className="flex items-center gap-1.5 rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-60"
                    >
                      <RefreshCw className="size-3.5" />
                      Regenerate
                    </button>
                  )}
                  <button
                    onClick={revoke}
                    disabled={busy}
                    className="flex items-center gap-1.5 rounded-lg border border-red-900/70 px-3 py-1.5 text-xs font-medium text-red-400 transition-colors hover:bg-red-950/50 disabled:opacity-60"
                  >
                    Revoke link
                  </button>
                  <button
                    onClick={disable}
                    disabled={busy}
                    className="ml-auto rounded-lg border border-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:text-zinc-200 disabled:opacity-60"
                  >
                    Turn off sharing
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function mintUrl(token: string, serverUrl?: string): string {
  // Prefer the browser origin (what the visitor will actually open).
  if (typeof window !== "undefined" && window.location?.origin) {
    return `${window.location.origin}/s/${token}`;
  }
  return serverUrl ?? `/s/${token}`;
}
