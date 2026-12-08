import type { CSSProperties } from "react";
import { Pause, Play, SkipBack, SkipForward, Volume2 } from "lucide-react";
import { usePlayer } from "../state/player";
import { formatClock } from "../lib/format";
import { useFolderArtwork } from "../lib/artwork";
import { ArtworkImage } from "./share/ShareArtwork";

export function PlayerBar() {
  const {
    current,
    playing,
    position,
    duration,
    volume,
    error,
    loading,
    toggle,
    seek,
    next,
    prev,
    setVolume,
  } = usePlayer();

  const artworkUrl = useFolderArtwork(current?.folderId);

  if (!current) return null;

  const effectiveDuration =
    duration > 0 ? duration : (current.durationMs ?? 0) / 1000;
  const progress = effectiveDuration > 0 ? position / effectiveDuration : 0;

  return (
    <div className="z-30 shrink-0 border-t border-zinc-800 bg-zinc-950/95 px-4 py-2.5 backdrop-blur">
      <div className="flex items-center gap-4">
        {/* Track info + folder artwork */}
        <div className="flex w-52 min-w-0 items-center gap-3">
          <ArtworkImage
            url={artworkUrl}
            seed={current.title || current.name}
            className="size-10 shrink-0 rounded-lg"
            iconSize="size-4"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-zinc-100" title={current.title}>
              {current.title}
            </p>
            <p className="truncate text-xs text-zinc-500">
              {loading ? "Loading…" : error ? error : current.name}
            </p>
          </div>
        </div>

        {/* Transport + seek */}
        <div className="flex min-w-0 flex-1 flex-col items-center gap-1">
          <div className="flex items-center gap-3">
            <button
              onClick={prev}
              title="Previous"
              className="rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <SkipBack className="size-4" />
            </button>
            <button
              onClick={toggle}
              title={playing ? "Pause" : "Play"}
              className="flex size-9 items-center justify-center rounded-full bg-violet-600 text-white transition-colors hover:bg-violet-500"
            >
              {playing ? (
                <Pause className="size-4" fill="currentColor" />
              ) : (
                <Play className="ml-0.5 size-4" fill="currentColor" />
              )}
            </button>
            <button
              onClick={next}
              title="Next"
              disabled={!current}
              className="rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <SkipForward className="size-4" />
            </button>
          </div>
          <div className="flex w-full max-w-xl items-center gap-2">
            <span className="w-10 text-right text-[11px] tabular-nums text-zinc-500">
              {formatClock(position)}
            </span>
            <input
              type="range"
              min={0}
              max={effectiveDuration || 1}
              step={0.1}
              value={Math.min(position, effectiveDuration || position)}
              onChange={(e) => seek(Number(e.target.value))}
              aria-label="Seek"
              className="player-range flex-1"
              style={{ "--fill": `${progress * 100}%` } as CSSProperties}
            />
            <span className="w-10 text-[11px] tabular-nums text-zinc-500">
              {formatClock(effectiveDuration)}
            </span>
          </div>
        </div>

        {/* Volume */}
        <div className="hidden w-40 items-center gap-2 sm:flex">
          <Volume2 className="size-4 shrink-0 text-zinc-500" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            aria-label="Volume"
            className="player-range flex-1"
            style={{ "--fill": `${volume * 100}%` } as CSSProperties}
          />
        </div>
      </div>
    </div>
  );
}
