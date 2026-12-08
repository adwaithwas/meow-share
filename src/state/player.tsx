import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "../lib/api";

export interface Track {
  fileId: string;
  title: string;
  name: string;
  durationMs?: number | null;
  /** Containing folder — the bottom player shows this folder's cover art. */
  folderId?: string | null;
}

interface PersistedPlayer {
  queue: Track[];
  index: number;
  position: number;
  volume: number;
}

interface PlayerContextValue {
  queue: Track[];
  current: Track | null;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  error: string | null;
  loading: boolean;
  /** Replace the queue and start playing at `startIndex`. */
  playQueue: (tracks: Track[], startIndex: number) => void;
  /** Play a single track (appends it if the queue is empty). */
  playTrack: (track: Track) => void;
  toggle: () => void;
  seek: (seconds: number) => void;
  next: () => void;
  prev: () => void;
  setVolume: (v: number) => void;
}

const STORAGE_KEY = "meow.player.v1";
const PlayerContext = createContext<PlayerContextValue | null>(null);

function loadPersisted(): PersistedPlayer | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as PersistedPlayer;
    if (!Array.isArray(data.queue)) return null;
    return {
      queue: data.queue.filter((t) => t && typeof t.fileId === "string"),
      index: Number.isFinite(data.index) ? data.index : 0,
      position: Number.isFinite(data.position) ? data.position : 0,
      volume:
        typeof data.volume === "number" && data.volume >= 0 && data.volume <= 1
          ? data.volume
          : 0.9,
    };
  } catch {
    return null;
  }
}

function persist(data: PersistedPlayer): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Storage full/blocked — player still works, it just won't restore.
  }
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const restored = useRef<PersistedPlayer | null>(loadPersisted()).current;

  const [queue, setQueue] = useState<Track[]>(restored?.queue ?? []);
  const [index, setIndex] = useState(
    restored && restored.queue.length
      ? Math.min(restored.index, restored.queue.length - 1)
      : 0,
  );
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(restored?.position ?? 0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(restored?.volume ?? 0.9);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const wantPlayRef = useRef(false);
  const requestIdRef = useRef(0);
  const loadedFileIdRef = useRef<string | null>(null);
  const retryRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(
    restored && restored.position > 0 ? restored.position : null,
  );
  const positionRef = useRef(position);
  const lastSaveRef = useRef(0);
  const stateRef = useRef({ queue, index, volume });
  stateRef.current = { queue, index, volume };

  const current = queue[index] ?? null;

  const saveNow = useCallback(() => {
    const { queue: q, index: i, volume: v } = stateRef.current;
    persist({ queue: q, index: i, position: positionRef.current, volume: v });
  }, []);

  // ---- audio element lifecycle ------------------------------------------
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audioRef.current = audio;

    const onTimeUpdate = () => {
      setPosition(audio.currentTime);
      positionRef.current = audio.currentTime;
      const now = Date.now();
      if (now - lastSaveRef.current > 3000) {
        lastSaveRef.current = now;
        saveNow();
      }
    };
    const onLoadedMetadata = () => {
      setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
      if (pendingSeekRef.current != null) {
        try {
          audio.currentTime = pendingSeekRef.current;
        } catch {
          // Ignore seek failures on not-yet-seekable media.
        }
        pendingSeekRef.current = null;
      }
    };
    const onEnded = () => {
      const { queue: q, index: i } = stateRef.current;
      if (i + 1 < q.length) {
        setIndex(i + 1);
        pendingSeekRef.current = 0;
      } else {
        setPlaying(false);
        wantPlayRef.current = false;
        positionRef.current = audio.duration || 0;
        setPosition(positionRef.current);
        saveNow();
      }
    };
    const onError = () => {
      if (!audio.src || !audio.getAttribute("src")) return;
      const fileId = stateRef.current.queue[stateRef.current.index]?.fileId;
      if (!fileId) return;
      if (retryRef.current < 2) {
        // Signed url expired or the connection blipped: fetch a fresh one.
        retryRef.current += 1;
        void refresh(fileId, wantPlayRef.current, true);
      } else {
        setPlaying(false);
        wantPlayRef.current = false;
        setError("Playback failed — check the file and try again.");
      }
    };
    const onPlay = () => {
      setPlaying(true);
      setError(null);
      retryRef.current = 0;
    };
    const onPause = () => {
      setPlaying(false);
      saveNow();
    };

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);

    const onHide = () => saveNow();
    window.addEventListener("pagehide", onHide);

    return () => {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      window.removeEventListener("pagehide", onHide);
      audioRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist queue/volume changes.
  useEffect(() => {
    saveNow();
  }, [queue, index, volume, saveNow]);

  const refresh = useCallback(
    async (fileId: string, autoplay: boolean, keepPosition: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      const requestId = ++requestIdRef.current;
      setLoading(true);
      try {
        const { url } = await api.playback(fileId);
        if (requestId !== requestIdRef.current) return; // superseded
        if (keepPosition) pendingSeekRef.current = audio.currentTime || null;
        audio.src = url;
        audio.load();
        loadedFileIdRef.current = fileId;
        if (autoplay) {
          await audio.play().catch(() => {
            if (requestId === requestIdRef.current) {
              setError("Tap play to start (the browser blocked autoplay).");
            }
          });
        }
      } catch (err) {
        if (requestId === requestIdRef.current) {
          setError(err instanceof Error ? err.message : "Playback failed.");
          setPlaying(false);
        }
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [],
  );

  // Load the current track whenever it changes.
  const currentFileId = current?.fileId ?? null;
  useEffect(() => {
    if (!currentFileId) return;
    if (loadedFileIdRef.current === currentFileId) return;
    retryRef.current = 0;
    void refresh(currentFileId, wantPlayRef.current, false);
  }, [currentFileId, refresh]);

  // Restore the previous session's track on first mount (paused).
  useEffect(() => {
    if (currentFileId && !loadedFileIdRef.current) {
      wantPlayRef.current = false;
      void refresh(currentFileId, false, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- actions ------------------------------------------------------------
  const playQueue = useCallback((tracks: Track[], startIndex: number) => {
    if (!tracks.length) return;
    const start = Math.max(0, Math.min(startIndex, tracks.length - 1));
    wantPlayRef.current = true;
    setError(null);
    pendingSeekRef.current = 0;
    setPosition(0);
    positionRef.current = 0;
    setQueue(tracks);
    setIndex(start);
    if (loadedFileIdRef.current === tracks[start].fileId) {
      void refresh(tracks[start].fileId, true, false);
    }
  }, [refresh]);

  const playTrack = useCallback(
    (track: Track) => {
      const { queue: q } = stateRef.current;
      const existing = q.findIndex((t) => t.fileId === track.fileId);
      if (existing >= 0) {
        wantPlayRef.current = true;
        setIndex(existing);
        if (loadedFileIdRef.current === track.fileId) {
          void refresh(track.fileId, true, false);
        }
        return;
      }
      playQueue([...q, track], q.length);
    },
    [playQueue, refresh],
  );

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentFileId) return;
    if (audio.paused) {
      wantPlayRef.current = true;
      if (!audio.getAttribute("src")) {
        void refresh(currentFileId, true, false);
      } else {
        void audio.play().catch(() => setError("Playback failed."));
      }
    } else {
      wantPlayRef.current = false;
      audio.pause();
    }
  }, [currentFileId, refresh]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const clamped = Math.max(0, Math.min(seconds, audio.duration || seconds));
    audio.currentTime = clamped;
    setPosition(clamped);
    positionRef.current = clamped;
  }, []);

  const next = useCallback(() => {
    const { queue: q, index: i } = stateRef.current;
    if (i + 1 >= q.length) return;
    wantPlayRef.current = true;
    pendingSeekRef.current = 0;
    setPosition(0);
    positionRef.current = 0;
    setIndex(i + 1);
  }, []);

  const prev = useCallback(() => {
    const { index: i } = stateRef.current;
    const audio = audioRef.current;
    // Standard behaviour: restart the track unless we're near its start.
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setPosition(0);
      positionRef.current = 0;
      return;
    }
    if (i === 0) {
      if (audio) {
        audio.currentTime = 0;
        setPosition(0);
        positionRef.current = 0;
      }
      return;
    }
    wantPlayRef.current = true;
    pendingSeekRef.current = 0;
    setPosition(0);
    positionRef.current = 0;
    setIndex(i - 1);
  }, []);

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    if (audioRef.current) audioRef.current.volume = clamped;
  }, []);

  // Apply volume to the element whenever it changes.
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  const value = useMemo<PlayerContextValue>(
    () => ({
      queue,
      current,
      playing,
      position,
      duration,
      volume,
      error,
      loading,
      playQueue,
      playTrack,
      toggle,
      seek,
      next,
      prev,
      setVolume,
    }),
    [
      queue,
      current,
      playing,
      position,
      duration,
      volume,
      error,
      loading,
      playQueue,
      playTrack,
      toggle,
      seek,
      next,
      prev,
      setVolume,
    ],
  );

  return (
    <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>
  );
}

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error("usePlayer must be used inside <PlayerProvider>");
  return ctx;
}

/** Convert file DTOs into player tracks. */
export function toTracks(
  files: {
    id: string;
    title: string;
    name: string;
    durationMs?: number | null;
    folderId?: string | null;
  }[],
): Track[] {
  return files.map((f) => ({
    fileId: f.id,
    title: f.title,
    name: f.name,
    durationMs: f.durationMs ?? null,
    folderId: f.folderId ?? null,
  }));
}
