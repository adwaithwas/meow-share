import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import {
  ChevronRight,
  Download,
  Loader2,
  Music,
  Play,
  RefreshCw,
} from "lucide-react";
import { ApiError } from "../lib/api";
import {
  shareApi,
  type ShareInfo,
  type ShareList,
  type ShareListFolder,
} from "../lib/shareApi";
import {
  friendlyShareError,
  isGateCode,
  isLinkGoneCode,
} from "../lib/shareError";
import { isAudioMime } from "../lib/format";
import { downloadZip } from "../lib/zip";
import { SharePlayerProvider, toShareTracks, useSharePlayer } from "../state/sharePlayer";
import { PasswordGate } from "../components/share/PasswordGate";
import { ArtworkImage, ShareArtwork } from "../components/share/ShareArtwork";
import { SharePlayerBar } from "../components/share/SharePlayerBar";
import { ShareTrackList } from "../components/share/ShareTrackList";

type Phase = "loading" | "ready" | "gone" | "error";

interface ZipState {
  busy: boolean;
  progress: string | null;
}

/**
 * Anonymous public share page (`/s/:token`).
 *
 * Registered outside RequireAuth: no owner session is ever required here.
 * The owner bypasses their own password because the backend recognizes the
 * owner session cookie automatically — the page never asks the owner for it.
 */
export default function SharePage() {
  const { token = "" } = useParams<{ token: string }>();

  const [phase, setPhase] = useState<Phase>("loading");
  const [info, setInfo] = useState<ShareInfo | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [gateError, setGateError] = useState<string | null>(null);
  const [gateNotice, setGateNotice] = useState<string | null>(null);
  const [gateBusy, setGateBusy] = useState(false);

  // In-memory navigation stack under the shared root (refresh returns home).
  const [path, setPath] = useState<ShareListFolder[]>([]);
  const [list, setList] = useState<ShareList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listEpoch, setListEpoch] = useState(0);
  const [zip, setZip] = useState<ZipState>({ busy: false, progress: null });

  const currentFolderId = path.length ? path[path.length - 1].id : null;

  // ---- link state ---------------------------------------------------------
  useEffect(() => {
    let alive = true;
    setPhase("loading");
    setInfo(null);
    setUnlocked(false);
    setGateError(null);
    setGateNotice(null);
    setPath([]);
    shareApi
      .info(token)
      .then((i) => {
        if (!alive) return;
        setInfo(i);
        setPhase("ready");
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setPhase(
          err instanceof ApiError && isLinkGoneCode(err.code) ? "gone" : "error",
        );
      });
    return () => {
      alive = false;
    };
  }, [token]);

  function reloadInfo() {
    setPhase("loading");
    shareApi
      .info(token)
      .then((i) => {
        setInfo(i);
        setPhase("ready");
      })
      .catch((err: unknown) => {
        setPhase(
          err instanceof ApiError && isLinkGoneCode(err.code) ? "gone" : "error",
        );
      });
  }

  const needGate =
    phase === "ready" &&
    info !== null &&
    info.passwordRequired &&
    !info.unlocked &&
    !unlocked;

  // ---- contents -----------------------------------------------------------
  useEffect(() => {
    if (phase !== "ready" || needGate) return;
    let alive = true;
    setList(null);
    setListError(null);
    shareApi
      .list(token, currentFolderId)
      .then((l) => {
        if (alive) setList(l);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        if (err instanceof ApiError && isGateCode(err.code)) {
          // Visitor grant expired mid-browse: back to the gate.
          setUnlocked(false);
          setGateError(null);
          setGateNotice("Your session expired — enter the password again.");
        } else if (err instanceof ApiError && isLinkGoneCode(err.code)) {
          setPhase("gone");
        } else {
          setListError(
            err instanceof ApiError
              ? friendlyShareError(err.code, err.message)
              : friendlyShareError("NETWORK"),
          );
        }
      });
    return () => {
      alive = false;
    };
  }, [token, currentFolderId, phase, needGate, listEpoch]);

  const handleUnlock = useCallback(
    async (password: string): Promise<boolean> => {
      setGateBusy(true);
      setGateError(null);
      try {
        await shareApi.unlock(token, password);
        setUnlocked(true);
        setGateNotice(null);
        setListEpoch((n) => n + 1);
        return true;
      } catch (err) {
        setGateError(
          err instanceof ApiError
            ? friendlyShareError(err.code, err.message)
            : friendlyShareError("NETWORK"),
        );
        return false;
      } finally {
        setGateBusy(false);
      }
    },
    [token],
  );

  const handleAuthLost = useCallback(() => {
    setUnlocked(false);
    setGateError(null);
    setGateNotice("Your session expired — enter the password again.");
  }, []);

  function openFolder(folder: ShareListFolder) {
    setPath((p) => [...p, folder]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function jumpTo(depth: number) {
    // depth 0 → root, depth n → path[n - 1]
    setPath((p) => p.slice(0, depth));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function downloadZipAll() {
    if (!info || zip.busy) return;
    const folderId = currentFolderId ?? info.folder.id;
    setZip({ busy: true, progress: "Authorizing…" });
    try {
      const first = await shareApi.authorize(token, { folderId });
      if (!first.entries.length) {
        window.alert("There's nothing to download in this folder yet.");
        return;
      }
      await downloadZip({
        entries: first.entries,
        archiveName: first.archiveName,
        authorize: () =>
          shareApi.authorize(token, { folderId }).then((r) => r.entries),
        onProgress: (loaded, total) => {
          setZip({
            busy: true,
            progress:
              total > 0 ? `${Math.floor((loaded / total) * 100)}%` : "…",
          });
        },
      });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        window.alert(
          err instanceof ApiError
            ? friendlyShareError(err.code, err.message)
            : "Download failed — please try again.",
        );
      }
    } finally {
      setZip({ busy: false, progress: null });
    }
  }

  // ---- screens ------------------------------------------------------------
  if (phase === "loading") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950">
        <div className="flex items-center gap-3 text-zinc-500">
          <Loader2 className="size-5 animate-spin" />
          Opening share…
        </div>
      </div>
    );
  }

  if (phase === "gone") {
    return (
      <UnavailableScreen
        title="This link isn’t available"
        message={friendlyShareError("NOT_FOUND")}
      />
    );
  }

  if (phase === "error") {
    return (
      <UnavailableScreen
        title="Couldn’t open this share"
        message={friendlyShareError("NETWORK")}
        retry={reloadInfo}
      />
    );
  }

  if (needGate && info) {
    return (
      <PasswordGate
        folderName={info.folder.name}
        error={gateError}
        notice={gateNotice}
        busy={gateBusy}
        onUnlock={handleUnlock}
      />
    );
  }

  if (!info) return null;

  return (
    <SharePlayerProvider token={token} onAuthLost={handleAuthLost}>
      <ShareView
        token={token}
        info={info}
        path={path}
        list={list}
        listError={listError}
        zip={zip}
        onOpenFolder={openFolder}
        onJumpTo={jumpTo}
        onRetryList={() => {
          setListError(null);
          setListEpoch((n) => n + 1);
        }}
        onDownloadZip={downloadZipAll}
      />
    </SharePlayerProvider>
  );
}

function ShareView({
  token,
  info,
  path,
  list,
  listError,
  zip,
  onOpenFolder,
  onJumpTo,
  onRetryList,
  onDownloadZip,
}: {
  token: string;
  info: ShareInfo;
  path: ShareListFolder[];
  list: ShareList | null;
  listError: string | null;
  zip: ZipState;
  onOpenFolder: (folder: ShareListFolder) => void;
  onJumpTo: (depth: number) => void;
  onRetryList: () => void;
  onDownloadZip: () => void;
}) {
  const player = useSharePlayer();
  const folders = list?.folders ?? [];
  const files = list?.files ?? [];
  const audioTracks = toShareTracks(files.filter((f) => isAudioMime(f.mime)));
  const allowDownloads = info.allowDownloads;
  // Cover art of the folder being browsed: root art from the share info,
  // subfolder art from the listing — the player shows the same tile.
  const currentArtwork = path.length
    ? (path[path.length - 1].artworkUrl ?? null)
    : (info.artworkUrl ?? null);

  return (
    <div className="flex min-h-screen flex-col bg-zinc-950">
      {/* Minimal public header — no owner navigation */}
      <header className="sticky top-0 z-20 border-b border-zinc-900/80 bg-zinc-950/90 px-4 py-3 backdrop-blur sm:px-6">
        <div className="mx-auto flex max-w-3xl items-center justify-between">
          <span className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-md bg-violet-600 text-xs font-bold text-white">
              M
            </span>
            <span className="text-sm font-medium tracking-tight text-zinc-300">
              Meow Share
            </span>
          </span>
          {allowDownloads && list && files.length > 0 && (
            <button
              onClick={onDownloadZip}
              disabled={zip.busy}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-60"
            >
              <Download className="size-3.5" />
              {zip.busy ? `Zipping ${zip.progress ?? ""}` : "Download ZIP"}
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pb-44 pt-8 sm:px-6">
        {/* Hero */}
        <section className="mb-8 flex flex-col items-start gap-5 sm:flex-row sm:items-end">
          <ArtworkImage
            url={info.artworkUrl}
            seed={info.folder.name}
            className="size-28 shrink-0 rounded-2xl shadow-2xl shadow-black/50 sm:size-36"
            iconSize="size-12"
          />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-wider text-violet-400">
              Shared folder
            </p>
            <h1
              className="mt-1 break-words text-2xl font-semibold tracking-tight text-zinc-50 sm:text-3xl"
              title={info.folder.name}
            >
              {info.folder.name}
            </h1>
            <p className="mt-1.5 text-sm text-zinc-500">
              {files.length} track{files.length === 1 ? "" : "s"}
              {folders.length > 0 &&
                ` · ${folders.length} folder${folders.length === 1 ? "" : "s"}`}
              {allowDownloads ? " · downloads on" : ""}
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                onClick={() => player.playQueue(audioTracks, 0)}
                disabled={audioTracks.length === 0}
                className="flex items-center gap-2 rounded-full bg-violet-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Play className="size-4" fill="currentColor" />
                Play all
              </button>
              {allowDownloads && (
                <button
                  onClick={onDownloadZip}
                  disabled={zip.busy || files.length === 0}
                  className="flex items-center gap-2 rounded-full border border-zinc-800 px-5 py-2.5 text-sm font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                >
                  <Download className="size-4" />
                  {zip.busy ? `Zipping ${zip.progress ?? ""}` : "Download ZIP"}
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Breadcrumbs (root + in-memory path) */}
        {path.length > 0 && (
          <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm">
            <button
              onClick={() => onJumpTo(0)}
              className="text-zinc-500 transition-colors hover:text-zinc-200"
            >
              {info.folder.name}
            </button>
            {path.map((crumb, i) => (
              <span key={crumb.id} className="flex items-center gap-1">
                <ChevronRight className="size-3.5 text-zinc-700" />
                {i === path.length - 1 ? (
                  <span className="font-medium text-zinc-200">{crumb.name}</span>
                ) : (
                  <button
                    onClick={() => onJumpTo(i + 1)}
                    className="text-zinc-500 transition-colors hover:text-zinc-200"
                  >
                    {crumb.name}
                  </button>
                )}
              </span>
            ))}
          </nav>
        )}

        {/* Contents */}
        {listError && (
          <div className="mb-4 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-400">
            <p>{listError}</p>
            <button
              onClick={onRetryList}
              className="mt-2 flex items-center gap-1.5 text-xs font-medium text-red-300 hover:text-red-200"
            >
              <RefreshCw className="size-3.5" />
              Try again
            </button>
          </div>
        )}

        {!list && !listError && (
          <div className="flex items-center justify-center gap-3 py-20 text-sm text-zinc-600">
            <Loader2 className="size-4 animate-spin" />
            Loading tracks…
          </div>
        )}

        {list && (
          <ShareTrackList
            token={token}
            folders={folders}
            files={files}
            allowDownloads={allowDownloads}
            onOpenFolder={onOpenFolder}
          />
        )}
      </main>

      <SharePlayerBar artworkUrl={currentArtwork} />
    </div>
  );
}

function UnavailableScreen({
  title,
  message,
  retry,
}: {
  title: string;
  message: string;
  retry?: () => void;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-4 text-center">
      <ShareArtwork
        seed="meow-share"
        className="mb-5 size-20 rounded-2xl opacity-80"
        iconSize="size-8"
      />
      <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
        {title}
      </h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-zinc-500">
        {message}
      </p>
      {retry && (
        <button
          onClick={retry}
          className="mt-5 flex items-center gap-2 rounded-lg border border-zinc-800 px-4 py-2 text-sm font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
        >
          <RefreshCw className="size-4" />
          Try again
        </button>
      )}
      <p className="mt-8 flex items-center gap-1.5 text-xs text-zinc-700">
        <Music className="size-3.5" />
        Meow Share
      </p>
      <Link
        to="/login"
        className="mt-1 text-[11px] text-zinc-700 underline-offset-2 hover:text-zinc-500 hover:underline"
      >
        Owner sign in
      </Link>
    </div>
  );
}
