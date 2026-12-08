import { useEffect, useState } from "react";
import { api } from "./api";

/**
 * Signed cover-art URL for a folder, shared across the workspace: one cache
 * entry per folder, invalidated whenever `meow:workspace-changed` fires (the
 * same event uploads and artwork edits dispatch, so cards, the folder view
 * and the bottom player all refresh together).
 *
 * Returns `undefined` while loading, `null` when the folder has no artwork
 * (or the fetch failed — artwork is cosmetic and never blocks the UI).
 */
const cache = new Map<string, string | null>();

export function useFolderArtwork(
  folderId: string | null | undefined,
): string | null | undefined {
  const [version, setVersion] = useState(0);
  const [url, setUrl] = useState<string | null | undefined>(() =>
    folderId ? (cache.has(folderId) ? cache.get(folderId) ?? null : undefined) : null,
  );

  // Invalidate the whole cache on workspace changes; each mounted consumer
  // re-fetches (the event fires after artwork upload/remove and uploads).
  useEffect(() => {
    const onChange = () => {
      cache.clear();
      setVersion((v) => v + 1);
    };
    window.addEventListener("meow:workspace-changed", onChange);
    return () => window.removeEventListener("meow:workspace-changed", onChange);
  }, []);

  useEffect(() => {
    if (!folderId) {
      setUrl(null);
      return;
    }
    const cached = cache.get(folderId);
    if (cached !== undefined) {
      setUrl(cached);
      return;
    }
    let alive = true;
    setUrl(undefined);
    api
      .folderArtwork(folderId)
      .then((r) => {
        cache.set(folderId, r.url);
        if (alive) setUrl(r.url);
      })
      .catch(() => {
        if (alive) setUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [folderId, version]);

  return url;
}
