import { type ReactNode } from "react";
import { useNavigate } from "react-router";
import {
  ChevronRight,
  Download,
  Folder,
  Pencil,
  Play,
  Share2,
  Trash2,
  FileAudio,
} from "lucide-react";
import type { FileDTO, FolderDTO } from "../lib/types";
import { api } from "../lib/api";
import { formatBytes, formatDate, formatDuration, isAudioMime } from "../lib/format";
import { toTracks, usePlayer } from "../state/player";
import { ArtworkImage } from "./share/ShareArtwork";

function confirmError(err: unknown, fallback: string) {
  window.alert(err instanceof Error ? err.message : fallback);
}

export function FolderRow({
  folder,
  onChanged,
  onShare,
}: {
  folder: FolderDTO;
  onChanged: () => void;
  onShare?: (folder: FolderDTO) => void;
}) {
  const navigate = useNavigate();

  async function rename() {
    const name = window.prompt("Rename folder", folder.name);
    if (!name?.trim() || name.trim() === folder.name) return;
    try {
      await api.updateFolder(folder.id, { name: name.trim() });
      onChanged();
    } catch (err) {
      confirmError(err, "Could not rename folder.");
    }
  }

  async function remove() {
    if (!window.confirm(`Move "${folder.name}" and its contents to the trash?`))
      return;
    try {
      await api.deleteFolder(folder.id);
      onChanged();
    } catch (err) {
      confirmError(err, "Could not delete folder.");
    }
  }

  return (
    <div
      className="group flex cursor-pointer items-center gap-3 rounded-lg border border-transparent px-3 py-2 transition-colors hover:border-zinc-800 hover:bg-zinc-900/60"
      onClick={() => navigate(`/folder/${folder.id}`)}
    >
      <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-amber-500/10 text-amber-400">
        {folder.artworkUrl ? (
          <ArtworkImage
            url={folder.artworkUrl}
            seed={folder.name}
            className="size-9 rounded-lg"
            iconSize="size-4"
          />
        ) : (
          <Folder className="size-4.5" />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-zinc-200">{folder.name}</p>
        <p className="text-xs text-zinc-500">
          {folder.fileCount ?? 0} file{(folder.fileCount ?? 0) === 1 ? "" : "s"}
        </p>
      </div>
      <div
        className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
        onClick={(e) => e.stopPropagation()}
      >
        {onShare && (
          <button
            onClick={() => onShare(folder)}
            title="Share"
            className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-violet-400"
          >
            <Share2 className="size-3.5" />
          </button>
        )}
        <button
          onClick={rename}
          title="Rename"
          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          onClick={remove}
          title="Move to trash"
          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
        >
          <Trash2 className="size-3.5" />
        </button>
        <ChevronRight className="size-4 text-zinc-600" />
      </div>
    </div>
  );
}

export function FileRow({
  file,
  files,
  index,
  subtitle,
  onChanged,
}: {
  file: FileDTO;
  files: FileDTO[];
  index: number;
  subtitle?: string;
  onChanged: () => void;
}) {
  const player = usePlayer();
  const audio = isAudioMime(file.mime);

  async function rename() {
    const name = window.prompt("Rename file", file.name);
    if (!name?.trim() || name.trim() === file.name) return;
    try {
      await api.updateFile(file.id, { name: name.trim() });
      onChanged();
    } catch (err) {
      confirmError(err, "Could not rename file.");
    }
  }

  async function remove() {
    if (!window.confirm(`Move "${file.name}" to the trash?`)) return;
    try {
      await api.deleteFile(file.id);
      onChanged();
    } catch (err) {
      confirmError(err, "Could not delete file.");
    }
  }

  const isCurrent = player.current?.fileId === file.id;

  return (
    <div
      className={`group flex items-center gap-3 rounded-lg border border-transparent px-3 py-2 transition-colors hover:border-zinc-800 hover:bg-zinc-900/60 ${
        isCurrent ? "border-zinc-800 bg-zinc-900/60" : ""
      }`}
      onDoubleClick={() => audio && player.playQueue(toTracks(files), index)}
    >
      <button
        onClick={() => audio && player.playQueue(toTracks(files), index)}
        disabled={!audio}
        title={audio ? "Play" : "Preview not available"}
        className={`flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors ${
          audio
            ? "bg-violet-500/10 text-violet-400 hover:bg-violet-500/20"
            : "bg-zinc-800/60 text-zinc-600"
        }`}
      >
        {isCurrent && player.playing ? (
          <span className="flex items-end gap-0.5" aria-hidden>
            <span className="h-2 w-0.5 animate-pulse bg-violet-400" />
            <span className="h-3 w-0.5 animate-pulse bg-violet-400 [animation-delay:150ms]" />
            <span className="h-2.5 w-0.5 animate-pulse bg-violet-400 [animation-delay:300ms]" />
          </span>
        ) : audio ? (
          <Play className="ml-0.5 size-4" fill="currentColor" />
        ) : (
          <FileAudio className="size-4" />
        )}
      </button>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-zinc-200" title={file.title}>
          {file.title}
        </p>
        <p className="truncate text-xs text-zinc-500" title={subtitle ?? file.name}>
          {subtitle ?? file.name}
        </p>
      </div>

      {file.durationMs != null && file.durationMs > 0 && (
        <span className="hidden w-12 text-xs tabular-nums text-zinc-500 sm:block">
          {formatDuration(file.durationMs)}
        </span>
      )}
      <span className="hidden w-16 text-right text-xs tabular-nums text-zinc-500 md:block">
        {formatBytes(file.size)}
      </span>
      <span className="hidden w-20 text-right text-xs text-zinc-600 lg:block">
        {formatDate(file.updatedAt)}
      </span>

      <div
        className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100"
        onClick={(e) => e.stopPropagation()}
      >
        <a
          href={api.streamUrl(file.id, true)}
          download={file.name}
          title="Download"
          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <Download className="size-3.5" />
        </a>
        <button
          onClick={rename}
          title="Rename"
          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          onClick={remove}
          title="Move to trash"
          className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-red-400"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  hint,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 py-16 text-center">
      <span className="mb-3 text-zinc-700">{icon}</span>
      <p className="text-sm font-medium text-zinc-400">{title}</p>
      {hint && <p className="mt-1 text-xs text-zinc-600">{hint}</p>}
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-2 mt-6 text-xs font-medium uppercase tracking-wider text-zinc-600 first:mt-0">
      {children}
    </h2>
  );
}
