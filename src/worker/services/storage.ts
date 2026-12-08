import type { WorkerEnv } from "../env";
import { ApiError } from "../errors";
import { R2Storage } from "./r2";
import { S3Storage, type S3Config, type StorageProvider } from "./s3";

export * from "./s3";

/**
 * Stable, provider-neutral object key for a folder's single cover-art
 * object. Deterministic per folder, so a replace overwrites in place and
 * purge can always derive the key (even when the column is already null).
 */
export function artworkKeyFor(ownerId: string, folderId: string): string {
  return `users/${ownerId}/artwork/${folderId}`;
}

/**
 * Supabase Storage (S3-compatible) configuration from environment variables.
 * Fails fast with a graceful configuration error when anything is missing —
 * this is raised at the first storage-touching request, never at boot, so
 * the rest of the app (D1, auth, sharing) stays up.
 */
function supabaseConfig(env: WorkerEnv): S3Config {
  const config: S3Config = {
    endpoint: env.SUPABASE_S3_ENDPOINT ?? "",
    region: env.SUPABASE_S3_REGION ?? "",
    bucket: env.SUPABASE_S3_BUCKET ?? "",
    accessKeyId: env.SUPABASE_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: env.SUPABASE_S3_SECRET_ACCESS_KEY ?? "",
  };
  if (
    !config.endpoint ||
    !config.region ||
    !config.bucket ||
    !config.accessKeyId ||
    !config.secretAccessKey
  ) {
    throw new ApiError(
      500,
      "STORAGE_NOT_CONFIGURED",
      "Storage is not configured on the server.",
    );
  }
  if (!/^https?:\/\//.test(config.endpoint)) {
    throw new ApiError(
      500,
      "STORAGE_NOT_CONFIGURED",
      "SUPABASE_S3_ENDPOINT must be an http(s) URL.",
    );
  }
  return config;
}

/**
 * Resolve the configured storage provider.
 *
 * `STORAGE_PROVIDER` selects the backend: `supabase` (Supabase Storage via
 * its S3-compatible API) or `r2` (Cloudflare R2 — the default when unset,
 * preserving existing deployments). Everything else in the app — metadata,
 * quota, sharing — is provider-independent; swapping backends is a
 * configuration change plus object migration, not a code change.
 */
export function storage(env: WorkerEnv): StorageProvider {
  const provider = (env.STORAGE_PROVIDER ?? "").trim().toLowerCase() || "r2";
  switch (provider) {
    case "r2":
      return new R2Storage(env);
    case "supabase":
      return new S3Storage("supabase", supabaseConfig(env));
    default:
      throw new ApiError(
        500,
        "STORAGE_NOT_CONFIGURED",
        `Unknown STORAGE_PROVIDER "${provider}".`,
      );
  }
}
