import type {
  ApiErrorBody,
  AuthorizeDownloadsResponse,
  FileDTO,
  FolderDTO,
  ListResponse,
  PlaybackResponse,
  ProjectDTO,
  SearchResponse,
  StorageStats,
  TrashResponse,
  UploadCompleteResponse,
  UploadIntentResponse,
  UploadPartsResponse,
  SessionUserDto,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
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

export interface Target {
  projectId?: string | null;
  folderId?: string | null;
}

export const api = {
  // session
  me: () => request<{ user: SessionUserDto }>("GET", "/api/me"),

  // projects
  listProjects: () =>
    request<{ projects: ProjectDTO[] }>("GET", "/api/projects"),
  createProject: (name: string, description?: string) =>
    request<{ project: ProjectDTO }>("POST", "/api/projects", {
      name,
      description,
    }),
  updateProject: (id: string, patch: { name?: string; description?: string | null }) =>
    request<{ project: ProjectDTO }>("PATCH", `/api/projects/${id}`, patch),
  deleteProject: (id: string) =>
    request<{ ok: boolean }>("DELETE", `/api/projects/${id}`),

  // folders
  createFolder: (name: string, target: Target) =>
    request<{ folder: FolderDTO }>("POST", "/api/folders", { name, ...target }),
  updateFolder: (
    id: string,
    patch: { name?: string; projectId?: string | null; folderId?: string | null },
  ) => request<{ folder: FolderDTO }>("PATCH", `/api/folders/${id}`, patch),
  deleteFolder: (id: string) =>
    request<{ ok: boolean }>("DELETE", `/api/folders/${id}`),

  // files & listing
  list: (projectId?: string | null, folderId?: string | null) => {
    const sp = new URLSearchParams();
    if (projectId) sp.set("projectId", projectId);
    if (folderId) sp.set("folderId", folderId);
    const qs = sp.toString();
    return request<ListResponse>("GET", `/api/list${qs ? `?${qs}` : ""}`);
  },
  updateFile: (
    id: string,
    patch: {
      name?: string;
      title?: string;
      projectId?: string | null;
      folderId?: string | null;
    },
  ) => request<{ file: FileDTO }>("PATCH", `/api/files/${id}`, patch),
  deleteFile: (id: string) =>
    request<{ ok: boolean }>("DELETE", `/api/files/${id}`),
  recent: () =>
    request<{ files: FileDTO[]; locations: Record<string, string> }>(
      "GET",
      "/api/recent",
    ),
  search: (q: string) =>
    request<SearchResponse & { locations: Record<string, string> }>(
      "GET",
      `/api/search?q=${encodeURIComponent(q)}`,
    ),

  // playback / downloads
  playback: (id: string) =>
    request<PlaybackResponse>("POST", `/api/files/${id}/playback`),
  streamUrl: (id: string, download = false) =>
    `/api/files/${id}/stream${download ? "?download=1" : ""}`,
  authorizeDownloads: (body: {
    fileIds?: string[];
    folderId?: string | null;
    projectId?: string | null;
  }) =>
    request<AuthorizeDownloadsResponse>(
      "POST",
      "/api/downloads/authorize",
      body,
    ),

  // uploads
  createIntent: (body: {
    uploadId: string;
    name: string;
    size: number;
    mime: string;
    projectId?: string | null;
    folderId?: string | null;
  }) => request<UploadIntentResponse>("POST", "/api/uploads/intent", body),
  requestParts: (uploadId: string, partNumbers: number[]) =>
    request<UploadPartsResponse>("POST", `/api/uploads/${uploadId}/parts`, {
      partNumbers,
    }),
  completeUpload: (
    uploadId: string,
    body: {
      parts?: { partNumber: number; etag: string }[];
      durationMs?: number | null;
    },
  ) =>
    request<UploadCompleteResponse>(
      "POST",
      `/api/uploads/${uploadId}/complete`,
      body,
    ),
  abortUpload: (uploadId: string) =>
    request<{ ok: boolean }>("POST", `/api/uploads/${uploadId}/abort`),

  // trash & storage
  trash: () => request<TrashResponse>("GET", "/api/trash"),
  restore: (type: "file" | "folder" | "project", id: string) =>
    request<{ ok: boolean }>("POST", "/api/trash/restore", { type, id }),
  purge: (type: "file" | "folder" | "project", id: string) =>
    request<{ ok: boolean }>("DELETE", `/api/trash/${type}/${id}`),
  storage: () => request<StorageStats>("GET", "/api/storage"),
};
