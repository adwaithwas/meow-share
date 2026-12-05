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
import { ApiError } from "../lib/api";
import { shareApi, type ShareListFile } from "../lib/shareApi";

/**
 * Anonymous visitor player — deliberately separate from the owner workspace
 * player: no localStorage persistence, playback authorized through the
 * share endpoints, and a callback when the visitor grant expires mid-listen.
 */

export type RepeatMode = "off" | "all" | "one";

export interface ShareTrack {
  fileId: string;
  title: string;
  name: string;
  durationMs: number | null;
  mime: string;
}

interface SharePlayerValue {
  token: string;
  queue: ShareTrack[];
  current: ShareTrack | null;
  index: number;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  error: string | null;
  loading: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  playQueue: (tracks: ShareTrack[], startIndex: number) => void;
  playTrack: (track: ShareTrack) => void;
  toggle: () => void;
  seek: (seconds: number) => void;
  next: () => void;
  prev: () => void;
  setVolume: (v: number) => void;
  setShuffle: (on: boolean) => void;
  cycleRepeat: () => void;
}

const SharePlayerContext = createContext<SharePlayerValue | null>(null);

export function toShareTracks(files: ShareListFile[]): ShareTrack[] {
  return files.map((f) => ({
    fileId: f.id,
    title: f.title,
    name: f.name,
    durationMs: f.durationMs,
    mime: f.mime,
  }));
}

export function SharePlayerProvider({
  token,
  onAuthLost,
  children,
}: {
  token: string;
  /** Called when the visitor grant is rejected mid-playback (session expiry). */
  onAuthLost: () => void;
  children: ReactNode;
}) {
  const [queue, setQueue] = useState<ShareTrack[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.9);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [shuffle, setShuffleState] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const wantPlayRef = useRef(false);
  const requestIdRef = useRef(0);
  const loadedFileIdRef = useRef<string | null>(null);
  const retryRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const positionRef = useRef(0);
  const authNotifiedRef = useRef(false);
  const stateRef = useRef({ queue, index, shuffle, repeat, token });
  stateRef.current = { queue, index, shuffle, repeat, token };

  const current = queue[index] ?? null;

  // ---- audio element lifecycle ------------------------------------------
  useEffect(() => {
    const audio = new Audio();
    audio.preload = "auto";
    audioRef.current = audio;

    const onTimeUpdate = () => {
      setPosition(audio.currentTime);
      positionRef.current = audio.currentTime;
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
      const { queue: q, index: i, repeat: mode, shuffle: sh } = stateRef.current;
      if (mode === "one") {
        pendingSeekRef.current = 0;
        setPosition(0);
        positionRef.current = 0;
        audio.currentTime = 0;
        void audio.play().catch(() => setPlaying(false));
        return;
      }
      const advance = (): number | null => {
        if (sh && q.length > 1) return pickShuffleIndex(i, q.length);
        if (i + 1 < q.length) return i + 1;
        if (mode === "all" && q.length) return 0;
        return null;
      };
      const target = advance();
      if (target == null) {
        setPlaying(false);
        wantPlayRef.current = false;
        positionRef.current = audio.duration || 0;
        setPosition(positionRef.current);
        return;
      }
      pendingSeekRef.current = 0;
      if (target === i) {
        // Single-track repeat-all: restart in place (state won't change).
        setPosition(0);
        positionRef.current = 0;
        audio.currentTime = 0;
        void audio.play().catch(() => setPlaying(false));
      } else {
        setIndex(target);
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
        setError("Playback failed — this track may be unavailable.");
      }
    };
    const onPlay = () => {
      setPlaying(true);
      setError(null);
      retryRef.current = 0;
    };
    const onPause = () => setPlaying(false);

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);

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
      audioRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = useCallback(
    async (fileId: string, autoplay: boolean, keepPosition: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      const requestId = ++requestIdRef.current;
      setLoading(true);
      try {
        const { url } = await shareApi.playback(stateRef.current.token, fileId);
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
        if (requestId !== requestIdRef.current) return;
        if (err instanceof ApiError && err.code === "PASSWORD_REQUIRED") {
          // Visitor grant expired mid-session: send the visitor back to the gate.
          if (!authNotifiedRef.current) {
            authNotifiedRef.current = true;
            onAuthLost();
          }
          setPlaying(false);
          return;
        }
        setError(
          err instanceof ApiError
            ? err.message
            : "Playback failed — please try again.",
        );
        setPlaying(false);
      } finally {
        if (requestId === requestIdRef.current) setLoading(false);
      }
    },
    [onAuthLost],
  );

  // Load the current track whenever it changes.
  const currentFileId = current?.fileId ?? null;
  useEffect(() => {
    if (!currentFileId) return;
    if (loadedFileIdRef.current === currentFileId) return;
    retryRef.current = 0;
    void refresh(currentFileId, wantPlayRef.current, false);
  }, [currentFileId, refresh]);

  // ---- actions ------------------------------------------------------------
  const playQueue = useCallback(
    (tracks: ShareTrack[], startIndex: number) => {
      if (!tracks.length) return;
      const start = Math.max(0, Math.min(startIndex, tracks.length - 1));
      wantPlayRef.current = true;
      setError(null);
      pendingSeekRef.current = 0;
      setPosition(0);
      positionRef.current = 0;
      setDuration(0);
      setQueue(tracks);
      setIndex(start);
      if (loadedFileIdRef.current === tracks[start].fileId) {
        void refresh(tracks[start].fileId, true, false);
      }
    },
    [refresh],
  );

  const playTrack = useCallback(
    (track: ShareTrack) => {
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
    const { queue: q, index: i, shuffle: sh } = stateRef.current;
    if (!q.length) return;
    if (sh && q.length > 1) {
      wantPlayRef.current = true;
      pendingSeekRef.current = 0;
      setPosition(0);
      positionRef.current = 0;
      setIndex(pickShuffleIndex(i, q.length));
      return;
    }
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

  const setShuffle = useCallback((on: boolean) => setShuffleState(on), []);

  const cycleRepeat = useCallback(() => {
    setRepeat((mode) => (mode === "off" ? "all" : mode === "all" ? "one" : "off"));
  }, []);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  const value = useMemo<SharePlayerValue>(
    () => ({
      token,
      queue,
      current,
      index,
      playing,
      position,
      duration,
      volume,
      error,
      loading,
      shuffle,
      repeat,
      playQueue,
      playTrack,
      toggle,
      seek,
      next,
      prev,
      setVolume,
      setShuffle,
      cycleRepeat,
    }),
    [
      token,
      queue,
      current,
      index,
      playing,
      position,
      duration,
      volume,
      error,
      loading,
      shuffle,
      repeat,
      playQueue,
      playTrack,
      toggle,
      seek,
      next,
      prev,
      setVolume,
      setShuffle,
      cycleRepeat,
    ],
  );

  return (
    <SharePlayerContext.Provider value={value}>
      {children}
    </SharePlayerContext.Provider>
  );
}

/** Deterministic-ish shuffle pick that avoids repeating the current index. */
function pickShuffleIndex(current: number, length: number): number {
  if (length <= 1) return 0;
  let next = Math.floor(Math.random() * length);
  if (next === current) next = (next + 1) % length;
  return next;
}

export function useSharePlayer(): SharePlayerValue {
  const ctx = useContext(SharePlayerContext);
  if (!ctx) {
    throw new Error("useSharePlayer must be used inside <SharePlayerProvider>");
  }
  return ctx;
}
