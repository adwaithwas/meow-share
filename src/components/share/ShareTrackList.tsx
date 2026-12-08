import {
  ChevronRight,
  Download,
  FileAudio,
  Folder as FolderIcon,
  Music,
  Play,
} from "lucide-react";
import type { ShareListFolder, ShareListFile } from "../../lib/shareApi";
import { formatDuration, isAudioMime } from "../../lib/format";
import { useSharePlayer, type ShareTrack } from "../../state/sharePlayer";
import { ArtworkImage, ShareArtwork } from "./ShareArtwork";

/**
 * One level of the shared tree: subfolders first, then a numbered track
 * listing. Playback and downloads are strictly gated by what the visitor is
 * allowed to do (audio playable, downloads only when the share permits).
 */
export function ShareTrackList({
  token,
  folders,
  files,
  allowDownloads,
  onOpenFolder,
}: {
  token: string;
  folders: ShareListFolder[];
  files: ShareListFile[];
  allowDownloads: boolean;
  onOpenFolder: (folder: ShareListFolder) => void;
}) {
  const player = useSharePlayer();
  const audioFiles = files.filter((f) => isAudioMime(f.mime));
  const audioTracks: ShareTrack[] = audioFiles.map((f) => ({
    fileId: f.id,
    title: f.title,
    name: f.name,
    durationMs: f.durationMs,
    mime: f.mime,
  }));

  // Index of each audio file inside the playable queue (for highlight/play).
  const queueIndexById = new Map(
    audioTracks.map((t, i) => [t.fileId, i] as const),
  );

  if (!folders.length && !files.length) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 py-16 text-center">
        <span className="mb-3 text-zinc-700">
          <Music className="size-8" />
        </span>
        <p className="text-sm font-medium text-zinc-400">This folder is empty</p>
        <p className="mt-1 text-xs text-zinc-600">
          The owner hasn’t added any tracks here yet.
        </p>
      </div>
    );
  }

  let trackNumber = 0;

  return (
    <div className="space-y-6">
      {folders.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-medium uppercase tracking-wider text-zinc-600">
            Folders
          </h2>
          <ul className="space-y-1">
            {folders.map((folder) => (
              <li key={folder.id}>
                <button
                  onClick={() => onOpenFolder(folder)}
                  className="group flex w-full items-center gap-3 rounded-lg border border-transparent px-3 py-2 text-left transition-colors hover:border-zinc-800 hover:bg-zinc-900/60"
                >
                  {folder.artworkUrl ? (
                    <ArtworkImage
                      url={folder.artworkUrl}
                      seed={folder.name}
                      className="size-9 shrink-0 rounded-lg"
                      iconSize="size-4"
                    />
                  ) : (
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-400">
                      <FolderIcon className="size-4.5" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-zinc-200">
                    {folder.name}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-zinc-600 transition-transform group-hover:translate-x-0.5" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {files.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-600">
              Tracks
            </h2>
            {audioTracks.length > 0 && (
              <button
                onClick={() => player.playQueue(audioTracks, 0)}
                className="flex items-center gap-1.5 text-xs text-violet-400 transition-colors hover:text-violet-300"
              >
                <Play className="size-3" fill="currentColor" />
                Play all
              </button>
            )}
          </div>

          <ul className="space-y-0.5">
            {files.map((file) => {
              const audio = isAudioMime(file.mime);
              const qIndex = audio ? queueIndexById.get(file.id) : undefined;
              const isCurrent = player.current?.fileId === file.id;
              const isPlayingCurrent = isCurrent && player.playing;

              if (audio) trackNumber += 1;
              const displayNumber = audio ? trackNumber : null;

              return (
                <li
                  key={file.id}
                  className={`group flex items-center gap-3 rounded-lg border border-transparent px-3 py-2 transition-colors ${
                    isCurrent
                      ? "border-zinc-800 bg-zinc-900/60"
                      : "hover:border-zinc-800 hover:bg-zinc-900/60"
                  } ${audio ? "cursor-pointer" : ""}`}
                  onClick={() => {
                    if (audio && qIndex !== undefined) {
                      player.playQueue(audioTracks, qIndex);
                    }
                  }}
                >
                  {/* Number / play state */}
                  <span
                    className={`flex size-9 shrink-0 items-center justify-center rounded-lg text-sm ${
                      isCurrent
                        ? "bg-violet-500/15 text-violet-400"
                        : audio
                          ? "bg-zinc-900 text-zinc-500 group-hover:bg-violet-500/10 group-hover:text-violet-400"
                          : "bg-zinc-900/60 text-zinc-600"
                    }`}
                  >
                    {isPlayingCurrent ? (
                      <span className="flex items-end gap-0.5" aria-hidden>
                        <span className="h-2 w-0.5 animate-pulse bg-violet-400" />
                        <span className="h-3 w-0.5 animate-pulse bg-violet-400 [animation-delay:150ms]" />
                        <span className="h-2.5 w-0.5 animate-pulse bg-violet-400 [animation-delay:300ms]" />
                      </span>
                    ) : isCurrent ? (
                      <Play className="ml-0.5 size-4" fill="currentColor" />
                    ) : audio ? (
                      <span className="tabular-nums">{displayNumber}</span>
                    ) : (
                      <FileAudio className="size-4" />
                    )}
                  </span>

                  {/* Artwork thumb for audio, spacer otherwise */}
                  {audio && (
                    <ShareArtwork
                      seed={file.title || file.name}
                      className="hidden size-9 shrink-0 rounded-md sm:flex"
                      iconSize="size-4"
                    />
                  )}

                  <div className="min-w-0 flex-1">
                    <p
                      className={`truncate text-sm font-medium ${
                        isCurrent ? "text-violet-300" : "text-zinc-200"
                      }`}
                      title={file.title}
                    >
                      {file.title}
                    </p>
                    <p className="truncate text-xs text-zinc-500" title={file.name}>
                      {file.name}
                    </p>
                  </div>

                  {file.durationMs != null && file.durationMs > 0 && (
                    <span className="hidden w-12 text-right text-xs tabular-nums text-zinc-500 sm:block">
                      {formatDuration(file.durationMs)}
                    </span>
                  )}

                  {allowDownloads && (
                    <a
                      href={`/api/share/${token}/stream/${file.id}?download=1`}
                      download={file.name}
                      title="Download"
                      onClick={(e) => e.stopPropagation()}
                      className="rounded p-1.5 text-zinc-500 opacity-0 transition-opacity hover:bg-zinc-800 hover:text-zinc-200 group-hover:opacity-100 focus:opacity-100"
                    >
                      <Download className="size-3.5" />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
