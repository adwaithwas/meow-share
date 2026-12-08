import { ApiError } from "./api";
import type { ApiErrorBody, AuthorizeDownloadsResponse, PlaybackResponse } from "./types";

/**
 * Anonymous share-visitor API client.
 *
 * Every request carries the owner session cookie too (same origin), which is
 * how the backend lets the owner bypass their own share password. Visitor
 * grants ride in a separate cookie scoped to /api/share/.
 */
export interface ShareInfo {
  folder: { id: string; name: string };
  passwordRequired: boolean;
  unlocked: boolean;
  allowDownloads: boolean;
  /** Signed cover-art URL of the shared root — present only when unlocked. */
  artworkUrl?: string | null;
}

export interface ShareListFile {
  id: string;
  name: string;
  title: string;
  size: number;
  mime: string;
  durationMs: number | null;
}

export interface ShareListFolder {
  id: string;
  name: string;
  updatedAt: number;
  /** Signed cover-art URL when this subfolder has artwork (null = none). */
  artworkUrl?: string | null;
}

export interface ShareList {
  folders: ShareListFolder[];
  files: ShareListFile[];
}

export interface ShareUnlockResult {
  ok: boolean;
  expiresAt: string;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "include",
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Network error — are you online?", "NETWORK", 0);
  }

  // Retry-After is only present on durable rate-limit responses; surface the
  // wait time in the message so the gate can show a countdown-friendly hint.
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after") ?? "0");
    const text = await res.text();
    let data: ApiErrorBody | null = null;
    try {
      data = text ? (JSON.parse(text) as ApiErrorBody) : null;
    } catch {
      data = null;
    }
    const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null;
    throw new ApiError(
      wait
        ? `Too many attempts — wait ${wait} second${wait === 1 ? "" : "s"} and try again.`
        : (data?.error.message ?? "Too many attempts — please try again later."),
      data?.error.code ?? "RATE_LIMITED",
      429,
    );
  }

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    throw new ApiError(
      err?.message ?? `Request failed (${res.status})`,
      err?.code ?? "UNKNOWN",
      res.status,
    );
  }
  return data as T;
}

export const shareApi = {
  /** Folder metadata + lock state. Never 401 — works fully anonymously. */
  info: (token: string) => request<ShareInfo>("GET", `/api/share/${token}`),

  /** One level of the shared tree (root when folderId is omitted). */
  list: (token: string, folderId?: string | null) => {
    const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
    return request<ShareList>("GET", `/api/share/${token}/list${qs}`);
  },

  /** Exchange the folder password for a 7-day visitor grant cookie. */
  unlock: (token: string, password: string) =>
    request<ShareUnlockResult>("POST", `/api/share/${token}/unlock`, {
      password,
    }),

  /** Short-lived signed playback url (Range-capable for seeking). */
  playback: (token: string, fileId: string) =>
    request<PlaybackResponse>("POST", `/api/share/${token}/playback`, {
      fileId,
    }),

  /** Same-origin stream endpoint — used for direct (download) links. */
  streamUrl: (token: string, fileId: string, download = false) =>
    `/api/share/${token}/stream/${fileId}${download ? "?download=1" : ""}`,

  /** ZIP authorization — every request is re-checked against the subtree. */
  authorize: (
    token: string,
    body: { fileIds?: string[]; folderId?: string | null },
  ) => request<AuthorizeDownloadsResponse>("POST", `/api/share/${token}/authorize`, body),
};
