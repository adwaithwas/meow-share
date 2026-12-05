import { Pause, Play, SkipBack, SkipForward, Volume2 } from "lucide-react";
import { usePlayer } from "../state/player";
import { formatClock } from "../lib/format";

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

  if (!current) return null;

  const effectiveDuration =
    duration > 0 ? duration : (current.durationMs ?? 0) / 1000;
  const progress = effectiveDuration > 0 ? position / effectiveDuration : 0;

  return (
    <div className="z-30 shrink-0 border-t border-zinc-800 bg-zinc-950/95 px-4 py-2.5 backdrop-blur">
      <div className="flex items-center gap-4">
        {/* Track info */}
        <div className="w-52 min-w-0">
          <p className="truncate text-sm font-medium text-zinc-100" title={current.title}>
            {current.title}
          </p>
          <p className="truncate text-xs text-zinc-500">
            {loading ? "Loading…" : error ? error : current.name}
          </p>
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
              className="h-1 flex-1 cursor-pointer"
              style={{
                background: `linear-gradient(to right, #8b5cf6 ${progress * 100}%, #3f3f46 ${progress * 100}%)`,
                borderRadius: "9999px",
              }}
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
            className="h-1 flex-1 cursor-pointer"
            style={{
              background: `linear-gradient(to right, #8b5cf6 ${volume * 100}%, #3f3f46 ${volume * 100}%)`,
              borderRadius: "9999px",
            }}
          />
        </div>
      </div>
    </div>
  );
}
