import { useEffect, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { useFolderArtwork } from "../lib/artwork";
import { ArtworkImage } from "./share/ShareArtwork";

const MAX_ARTWORK_BYTES = 5 * 1024 * 1024;
const ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];

/**
 * Cover-art controls for the open folder: preview (or gradient fallback),
 * upload/replace via presigned PUT directly to storage, and remove. Every
 * change dispatches `meow:workspace-changed`, so folder cards and the
 * bottom player refresh through the same invalidation the uploads use.
 */
export function FolderArtwork({
  folderId,
  folderName,
}: {
  folderId: string;
  folderName: string;
}) {
  const artworkUrl = useFolderArtwork(folderId);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setBusy(false);
  }, [folderId]);

  function changed() {
    window.dispatchEvent(new CustomEvent("meow:workspace-changed"));
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    if (!ACCEPTED_TYPES.includes(file.type)) {
      window.alert("Choose a JPEG, PNG, WebP or GIF image.");
      return;
    }
    if (file.size > MAX_ARTWORK_BYTES) {
      window.alert("Cover art must be 5 MB or smaller.");
      return;
    }
    setBusy(true);
    try {
      const presign = await api.requestArtworkUpload(folderId, file.type);
      const put = await fetch(presign.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": presign.contentType },
        body: file,
      });
      if (!put.ok) throw new Error("Upload failed — please try again.");
      await api.confirmArtwork(folderId, file.size);
      changed();
    } catch (err) {
      window.alert(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Could not upload cover art.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!window.confirm(`Remove the cover art from "${folderName}"?`)) return;
    setBusy(true);
    try {
      await api.removeArtwork(folderId);
      changed();
    } catch (err) {
      window.alert(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : "Could not remove cover art.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-4 flex items-center gap-3">
      <ArtworkImage
        url={artworkUrl}
        seed={folderName}
        className="size-14 shrink-0 rounded-xl shadow-lg shadow-black/30"
        iconSize="size-5"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
        >
          {busy ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <ImagePlus className="size-3.5" />
          )}
          {artworkUrl ? "Edit Artwork" : "Add Cover Art"}
        </button>
        {artworkUrl && (
          <button
            onClick={remove}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:border-red-900/60 hover:text-red-400 disabled:opacity-50"
          >
            <Trash2 className="size-3.5" />
            Remove
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPTED_TYPES.join(",")}
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          void upload(file);
        }}
      />
    </div>
  );
}
