import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import {
  Download,
  FolderPlus,
  HardDrive,
  Music,
  Package,
  Upload,
} from "lucide-react";
import { api } from "../lib/api";
import type { FolderDTO, ListResponse } from "../lib/types";
import { EmptyState, FileRow, FolderRow } from "../components/rows";
import { useUploads } from "../components/Uploads";
import { NewFolderDialog } from "../components/NewFolderDialog";
import { ShareDialog } from "../components/ShareDialog";
import { FolderArtwork } from "../components/FolderArtwork";
import { downloadContainer } from "../lib/zip";
import { toTracks, usePlayer } from "../state/player";

function sortByName<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );
}

interface ShareTarget {
  folderId: string;
  folderName: string;
  mint?: { token: string; url?: string };
}

export default function Workspace() {
  const { projectId, folderId } = useParams<{ projectId?: string; folderId?: string }>();
  const navigate = useNavigate();
  const { enqueue } = useUploads();
  const player = usePlayer();

  const [data, setData] = useState<ListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reload = useCallback(() => {
    api
      .list(projectId ?? null, folderId ?? null)
      .then((r) => {
        setData(r);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load."));
  }, [projectId, folderId]);

  useEffect(() => {
    setData(null);
    reload();
  }, [reload]);

  useEffect(() => {
    const onChange = () => reload();
    window.addEventListener("meow:workspace-changed", onChange);
    return () => window.removeEventListener("meow:workspace-changed", onChange);
  }, [reload]);

  function uploadFiles(files: FileList | File[]) {
    enqueue(files, { projectId: projectId ?? null, folderId: folderId ?? null });
  }

  async function downloadAll() {
    if (!data) return;
    // ZIP of the whole container is only available inside a project/folder.
    if (!projectId && !folderId) {
      window.alert(
        "Open a project or folder to download it as a ZIP. Single files can be downloaded from their row.",
      );
      return;
    }
    setDownloading(true);
    setDownloadProgress("Authorizing…");
    try {
      await downloadContainer(
        projectId ? { projectId } : { folderId },
        data.project?.name ??
          (folderId
            ? data.breadcrumbs[data.breadcrumbs.length - 1]?.name
            : undefined),
        (loaded, total) => {
          setDownloadProgress(
            total > 0 ? `${Math.floor((loaded / total) * 100)}%` : "…",
          );
        },
      );
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        window.alert(err instanceof Error ? err.message : "Download failed.");
      }
    } finally {
      setDownloading(false);
      setDownloadProgress(null);
    }
  }

  async function renameProject() {
    if (!data?.project) return;
    const name = window.prompt("Rename project", data.project.name);
    if (!name?.trim() || name.trim() === data.project.name) return;
    try {
      await api.updateProject(data.project.id, { name: name.trim() });
      reload();
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Could not rename.");
    }
  }

  async function deleteProject() {
    if (!data?.project) return;
    if (
      !window.confirm(
        `Move project "${data.project.name}" and everything in it to the trash?`,
      )
    )
      return;
    try {
      await api.deleteProject(data.project.id);
      navigate("/");
    } catch (err) {
      window.alert(err instanceof Error ? err.message : "Could not delete.");
    }
  }

  const folders = sortByName(data?.folders ?? []);
  const files = sortByName(data?.files ?? []);
  const isContainer = Boolean(projectId || folderId);

  return (
    <div
      className={`relative mx-auto max-w-5xl ${dragOver ? "ring-2 ring-violet-500/60 ring-offset-0" : ""} rounded-xl`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
      }}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-violet-500/10">
          <p className="rounded-lg border border-violet-500/40 bg-zinc-950/90 px-4 py-2 text-sm text-violet-300">
            Drop files to upload
          </p>
        </div>
      )}

      {/* Breadcrumbs */}
      <nav className="mb-4 flex flex-wrap items-center gap-1 text-sm">
        {data?.breadcrumbs.map((crumb, i) => {
          const isLast = i === data.breadcrumbs.length - 1;
          return (
            <span key={`${crumb.type}-${crumb.id ?? "root"}`} className="flex items-center gap-1">
              {i > 0 && <span className="text-zinc-700">/</span>}
              {isLast ? (
                <span className="font-medium text-zinc-200">{crumb.name}</span>
              ) : (
                <button
                  className="text-zinc-500 transition-colors hover:text-zinc-200"
                  onClick={() => {
                    if (crumb.type === "root") navigate("/");
                    else if (crumb.type === "project") navigate(`/project/${crumb.id}`);
                    else navigate(`/folder/${crumb.id}`);
                  }}
                >
                  {crumb.name}
                </button>
              )}
            </span>
          );
        })}
      </nav>

      {/* Folder cover art — one artwork object per opened folder/playlist */}
      {folderId && (
        <FolderArtwork
          folderId={folderId}
          folderName={
            data?.breadcrumbs[data.breadcrumbs.length - 1]?.name ?? "this folder"
          }
        />
      )}

      {/* Toolbar */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {data?.project && !folderId && (
          <div className="mr-auto flex items-baseline gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
              {data.project.name}
            </h1>
            <button
              onClick={renameProject}
              className="text-xs text-zinc-600 hover:text-zinc-300"
            >
              rename
            </button>
            <button
              onClick={deleteProject}
              className="text-xs text-zinc-600 hover:text-red-400"
            >
              delete
            </button>
          </div>
        )}

        <button
          onClick={() => setNewFolderOpen(true)}
          className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
        >
          <FolderPlus className="size-3.5" />
          New folder
        </button>
        <button
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-violet-500"
        >
          <Upload className="size-3.5" />
          Upload
        </button>
        <button
          onClick={downloadAll}
          disabled={downloading}
          className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
          title={isContainer ? "Download this container as a ZIP" : "Open a project or folder to ZIP it"}
        >
          <Download className="size-3.5" />
          {downloading ? `Zipping ${downloadProgress ?? ""}` : "ZIP"}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) uploadFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </div>

      {/* Content */}
      {error && (
        <p className="mb-4 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-400">
          {error}
        </p>
      )}

      {!data && !error && (
        <div className="flex items-center justify-center py-24 text-sm text-zinc-600">
          Loading…
        </div>
      )}

      {data && folders.length === 0 && files.length === 0 && (
        <EmptyState
          icon={<Music className="size-8" />}
          title="Nothing here yet"
          hint="Drop audio files here or press Upload to get started."
        />
      )}

      <div className="space-y-0.5">
        {folders.map((folder) => (
          <FolderRow
            key={folder.id}
            folder={folder}
            onChanged={reload}
            onShare={(f: FolderDTO) =>
              setShareTarget({ folderId: f.id, folderName: f.name })
            }
          />
        ))}
        {files.map((file, i) => (
          <FileRow
            key={file.id}
            file={file}
            files={files}
            index={i}
            onChanged={reload}
          />
        ))}
      </div>

      {files.length > 0 && (
        <div className="mt-6 flex items-center gap-4 border-t border-zinc-900 pt-4 text-xs text-zinc-600">
          <button
            onClick={() => player.playQueue(toTracks(files), 0)}
            disabled={!files.some((f) => f.mime.startsWith("audio/"))}
            className="flex items-center gap-1.5 text-violet-400 transition-colors hover:text-violet-300 disabled:text-zinc-700"
          >
            <HardDrive className="size-3.5" />
            Play all audio here
          </button>
          <span>
            {files.length} file{files.length === 1 ? "" : "s"},{" "}
            {folders.length} folder{folders.length === 1 ? "" : "s"}
          </span>
          <span className="ml-auto flex items-center gap-1">
            <Package className="size-3" />
            sorted by name
          </span>
        </div>
      )}

      {/* New folder (with optional share settings) */}
      {newFolderOpen && (
        <NewFolderDialog
          target={{
            projectId: projectId ?? null,
            folderId: folderId ?? null,
          }}
          onClose={() => setNewFolderOpen(false)}
          onCreated={(created) => {
            setNewFolderOpen(false);
            reload();
            if (created.mint) {
              // Open the share dialog with the one-time link front and centre.
              setShareTarget({
                folderId: created.folderId,
                folderName: created.folderName,
                mint: created.mint,
              });
            }
          }}
        />
      )}

      {/* Folder sharing */}
      {shareTarget && (
        <ShareDialog
          folderId={shareTarget.folderId}
          folderName={shareTarget.folderName}
          initialMint={shareTarget.mint}
          onClose={() => setShareTarget(null)}
        />
      )}
    </div>
  );
}
