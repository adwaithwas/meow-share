/**
 * Shared API DTO types — used by both the Worker and the browser client.
 * All timestamps are epoch milliseconds.
 */

export interface SessionUserDto {
  id: string;
  username: string;
  name: string;
}

export interface ProjectDTO {
  id: string;
  name: string;
  description: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  fileCount?: number;
  folderCount?: number;
}

export interface FolderDTO {
  id: string;
  name: string;
  projectId: string | null;
  parentId: string | null;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  fileCount?: number;
  /** Short-lived signed URL of the folder's single cover art (null = none). */
  artworkUrl?: string | null;
}

export interface FileDTO {
  id: string;
  name: string;
  title: string;
  size: number;
  mime: string;
  projectId: string | null;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  durationMs: number | null;
  deletedAt: number | null;
}

export type Breadcrumb =
  | { type: "root"; id: null; name: "Home" }
  | { type: "project"; id: string; name: string }
  | { type: "folder"; id: string; name: string };

export interface ListResponse {
  project: ProjectDTO | null;
  breadcrumbs: Breadcrumb[];
  folders: FolderDTO[];
  files: FileDTO[];
}

export interface SearchResponse {
  folders: FolderDTO[];
  files: FileDTO[];
}

export interface TrashResponse {
  projects: ProjectDTO[];
  folders: FolderDTO[];
  files: FileDTO[];
}

export interface StorageStats {
  /** Bytes of live (non-trashed) files. */
  activeBytes: number;
  /** Bytes occupied by trashed files (still counted against the quota). */
  trashedBytes: number;
  /** Reserved bytes from pending, non-expired upload intents. */
  pendingBytes: number;
  /** active + trashed + pending — the number enforced against the ceiling. */
  countedBytes: number;
  ceilingBytes: number;
  remainingBytes: number;
  /** Usage ratio (0–1) at which the UI should warn. */
  warnRatio: number;
  activeFileCount: number;
  trashedFileCount: number;
  pendingUploadCount: number;
  /** Cloudflare R2 free-tier storage allowance (10 GiB), for reference. */
  freeTierLimitBytes: number;
  /** Whether countedBytes includes only application-owned object sizes. */
  source: "app-estimate";
}

export type UploadMode = "single" | "multipart";

export interface UploadIntentResponse {
  uploadId: string;
  mode: UploadMode;
  objectKey: string;
  /** Exact Content-Type that must be sent on every upload request. */
  contentType: string;
  /** Single-shot PUT url (mode === "single"). */
  putUrl?: string;
  /** Multipart details (mode === "multipart"). */
  multipartId?: string;
  partSize: number;
  partCount: number;
}

export interface UploadPartsResponse {
  urls: Record<number, string>;
}

export interface UploadCompleteResponse {
  file: FileDTO;
  /** True when this call was a retry and the file already existed. */
  idempotent: boolean;
}

export interface PlaybackResponse {
  url: string;
  expiresAt: number;
}

export interface AuthorizedDownload {
  id: string;
  name: string;
  size: number;
  /** Relative path inside the ZIP archive. */
  path: string;
  /** Short-lived (~5 min) signed GET url. */
  url: string;
}

export interface AuthorizeDownloadsResponse {
  entries: AuthorizedDownload[];
  /** Suggested archive file name. */
  archiveName: string;
  totalBytes: number;
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

// ---------------------------------------------------------------------------
// Folder sharing (owner management)
// ---------------------------------------------------------------------------

/** Server-side share settings — the raw token is never included. */
export interface ShareDto {
  enabled: boolean;
  active: boolean;
  /** A live link token exists (needed to distinguish setup vs. disabled). */
  hasToken: boolean;
  hasPassword: boolean;
  allowDownloads: boolean;
  revoked: boolean;
  updatedAt: number;
}

/** Responses that can carry a freshly minted raw token (returned once). */
export interface ShareMintResponse {
  share: ShareDto;
  token?: string;
  url?: string;
}

/** Create-folder response: share settings + mint fields flattened into one object. */
export type ShareDtoMinted = ShareDto & { token?: string; url?: string };

export interface FolderShareInput {
  enabled?: boolean;
  password?: string;
  allowDownloads?: boolean;
}
