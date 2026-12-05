import { useState } from "react";
import {
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useSharePlayer } from "../../state/sharePlayer";
import { formatClock } from "../../lib/format";
import { ShareArtwork } from "./ShareArtwork";

/**
 * Public visitor player. Separate from the owner PlayerBar: shuffle/repeat/
 * queue controls, share-token playback, and a queue panel. Desktop shows a
 * single row; mobile stacks seek above the transport controls.
 */
export function SharePlayerBar() {
  const player = useSharePlayer();
  const [queueOpen, setQueueOpen] = useState(false);
  const [muted, setMuted] = useState(false);

  const {
    current,
    playing,
    position,
    duration,
    volume,
    error,
    loading,
    shuffle,
    repeat,
    queue,
    index,
    toggle,
    seek,
    next,
    prev,
    setVolume,
    setShuffle,
    cycleRepeat,
    playQueue,
  } = player;

  if (!current) return null;

  const effectiveDuration =
    duration > 0 ? duration : (current.durationMs ?? 0) / 1000;
  const progress = effectiveDuration > 0 ? position / effectiveDuration : 0;
  const subtitle = loading
    ? "Loading…"
    : error
      ? error
      : queue.length > 1
        ? `${index + 1} of ${queue.length}`
        : current.name;

  const repeatIcon =
    repeat === "one" ? (
      <Repeat1 className="size-4" />
    ) : (
      <Repeat className="size-4" />
    );

  return (
    <div className="relative z-30 shrink-0 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur">
      {/* Seek — full width on top for mobile, centered on desktop */}
      <div className="flex items-center gap-2 px-4 pt-2 sm:hidden">
        <span className="w-10 text-right text-[11px] tabular-nums text-zinc-500">
          {formatClock(position)}
        </span>
        <SeekSlider
          position={position}
          duration={effectiveDuration}
          progress={progress}
          onSeek={seek}
        />
        <span className="w-10 text-[11px] tabular-nums text-zinc-500">
          {formatClock(effectiveDuration)}
        </span>
      </div>

      <div className="flex items-center gap-3 px-4 py-2.5 sm:gap-4">
        {/* Track info */}
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:w-56 sm:flex-none">
          <ShareArtwork
            seed={current.title || current.name}
            className="size-10 shrink-0 rounded-lg"
            iconSize="size-4"
          />
          <div className="min-w-0">
            <p
              className="truncate text-sm font-medium text-zinc-100"
              title={current.title}
            >
              {current.title}
            </p>
            <p
              className={`truncate text-xs ${
                error ? "text-red-400" : "text-zinc-500"
              }`}
              title={subtitle}
            >
              {subtitle}
            </p>
          </div>
        </div>

        {/* Transport */}
        <div className="flex flex-1 flex-col items-center gap-1">
          <div className="flex items-center gap-1 sm:gap-3">
            <button
              onClick={() => setShuffle(!shuffle)}
              title={shuffle ? "Shuffle on" : "Shuffle off"}
              aria-pressed={shuffle}
              className={`hidden rounded-full p-1.5 transition-colors sm:block ${
                shuffle
                  ? "text-violet-400 hover:text-violet-300"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              <Shuffle className="size-4" />
            </button>
            <button
              onClick={prev}
              title="Previous"
              className="rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <SkipBack className="size-4" fill="currentColor" />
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
              disabled={!queue.length}
              className="rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <SkipForward className="size-4" fill="currentColor" />
            </button>
            <button
              onClick={cycleRepeat}
              title={`Repeat: ${repeat}`}
              aria-label={`Repeat ${repeat}`}
              className={`hidden rounded-full p-1.5 transition-colors sm:block ${
                repeat !== "off"
                  ? "text-violet-400 hover:text-violet-300"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              {repeatIcon}
            </button>
          </div>

          {/* Seek — desktop */}
          <div className="hidden w-full max-w-xl items-center gap-2 sm:flex">
            <span className="w-10 text-right text-[11px] tabular-nums text-zinc-500">
              {formatClock(position)}
            </span>
            <SeekSlider
              position={position}
              duration={effectiveDuration}
              progress={progress}
              onSeek={seek}
            />
            <span className="w-10 text-[11px] tabular-nums text-zinc-500">
              {formatClock(effectiveDuration)}
            </span>
          </div>
        </div>

        {/* Right cluster: shuffle/repeat on mobile, volume + queue */}
        <div className="flex items-center gap-1 sm:w-52 sm:justify-end sm:gap-2">
          <button
            onClick={() => setShuffle(!shuffle)}
            title={shuffle ? "Shuffle on" : "Shuffle off"}
            aria-pressed={shuffle}
            className={`rounded-full p-1.5 transition-colors sm:hidden ${
              shuffle ? "text-violet-400" : "text-zinc-500"
            }`}
          >
            <Shuffle className="size-4" />
          </button>
          <button
            onClick={cycleRepeat}
            title={`Repeat: ${repeat}`}
            aria-label={`Repeat ${repeat}`}
            className={`rounded-full p-1.5 transition-colors sm:hidden ${
              repeat !== "off" ? "text-violet-400" : "text-zinc-500"
            }`}
          >
            {repeatIcon}
          </button>

          <div className="hidden items-center gap-2 sm:flex">
            <button
              onClick={() => {
                if (muted || volume === 0) {
                  setMuted(false);
                  setVolume(volume || 0.9);
                } else {
                  setMuted(true);
                  setVolume(0);
                }
              }}
              title={muted || volume === 0 ? "Unmute" : "Mute"}
              className="rounded p-1 text-zinc-500 hover:text-zinc-200"
            >
              {muted || volume === 0 ? (
                <VolumeX className="size-4" />
              ) : (
                <Volume2 className="size-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => {
                setMuted(false);
                setVolume(Number(e.target.value));
              }}
              aria-label="Volume"
              className="h-1 w-24 cursor-pointer"
              style={{
                background: `linear-gradient(to right, #8b5cf6 ${
                  (muted ? 0 : volume) * 100
                }%, #3f3f46 ${(muted ? 0 : volume) * 100}%)`,
                borderRadius: "9999px",
              }}
            />
          </div>

          <button
            onClick={() => setQueueOpen((v) => !v)}
            title="Queue"
            aria-expanded={queueOpen}
            className={`rounded-full p-1.5 transition-colors ${
              queueOpen
                ? "text-violet-400"
                : "text-zinc-500 hover:text-zinc-200"
            }`}
          >
            <ListMusic className="size-4" />
          </button>
        </div>
      </div>

      {queueOpen && (
        <QueuePanel
          queue={queue}
          index={index}
          onPick={(i) => playQueue(queue, i)}
          onClose={() => setQueueOpen(false)}
        />
      )}
    </div>
  );
}

function SeekSlider({
  position,
  duration,
  progress,
  onSeek,
}: {
  position: number;
  duration: number;
  progress: number;
  onSeek: (seconds: number) => void;
}) {
  return (
    <input
      type="range"
      min={0}
      max={duration || 1}
      step={0.1}
      value={Math.min(position, duration || position)}
      onChange={(e) => onSeek(Number(e.target.value))}
      aria-label="Seek"
      className="h-1 flex-1 cursor-pointer"
      style={{
        background: `linear-gradient(to right, #8b5cf6 ${progress * 100}%, #3f3f46 ${
          progress * 100
        }%)`,
        borderRadius: "9999px",
      }}
    />
  );
}

function QueuePanel({
  queue,
  index,
  onPick,
  onClose,
}: {
  queue: { fileId: string; title: string; durationMs: number | null }[];
  index: number;
  onPick: (i: number) => void;
  onClose: () => void;
}) {
  return (
    <div className="absolute bottom-full right-2 mb-2 max-h-72 w-72 animate-fade-in overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900 shadow-2xl shadow-black/60">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2">
        <span className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Queue · {queue.length}
        </span>
        <button
          onClick={onClose}
          title="Close queue"
          className="rounded p-1 text-zinc-500 hover:text-zinc-200"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <ul className="max-h-56 overflow-y-auto py-1">
        {queue.map((track, i) => (
          <li key={`${track.fileId}-${i}`}>
            <button
              onClick={() => onPick(i)}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ${
                i === index
                  ? "bg-violet-500/15 text-violet-300"
                  : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-100"
              }`}
            >
              <span className="w-5 shrink-0 text-right text-[11px] tabular-nums text-zinc-600">
                {i + 1}
              </span>
              <span className="min-w-0 flex-1 truncate">{track.title}</span>
              <span className="shrink-0 text-[11px] tabular-nums text-zinc-600">
                {track.durationMs ? formatClock(track.durationMs / 1000) : ""}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
