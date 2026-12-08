/**
 * Shared constants for the in-process mock S3 server. Imported by both the
 * Node-side global setup (which runs the server) and the workerd test files
 * (which point a Supabase Storage provider at it) — keep this module free of
 * Node-only imports.
 */
export const MOCK_S3_PORT = 9911;
export const MOCK_S3_ENDPOINT = `http://127.0.0.1:${MOCK_S3_PORT}/storage/v1/s3`;
export const MOCK_S3_REGION = "auto";
export const MOCK_S3_BUCKET = "media";
export const MOCK_ACCESS_KEY = "mock-supabase-access";
export const MOCK_SECRET_KEY = "mock-supabase-secret";

/**
 * Environment view that selects the Supabase provider against the mock.
 *
 * Implemented as a get-override Proxy — never `Object.create` + assign: the
 * `cloudflare:test` env is itself a Proxy, and property sets through it can
 * leak into the real bindings (which would flip STORAGE_PROVIDER for the
 * worker and every later test in the file).
 */
export function mockSupabaseEnv<T extends object>(base: T): T & {
  STORAGE_PROVIDER: "supabase";
  SUPABASE_S3_ENDPOINT: string;
  SUPABASE_S3_REGION: string;
  SUPABASE_S3_BUCKET: string;
  SUPABASE_S3_ACCESS_KEY_ID: string;
  SUPABASE_S3_SECRET_ACCESS_KEY: string;
} {
  const overrides: Record<string, string> = {
    STORAGE_PROVIDER: "supabase",
    SUPABASE_S3_ENDPOINT: MOCK_S3_ENDPOINT,
    SUPABASE_S3_REGION: MOCK_S3_REGION,
    SUPABASE_S3_BUCKET: MOCK_S3_BUCKET,
    SUPABASE_S3_ACCESS_KEY_ID: MOCK_ACCESS_KEY,
    SUPABASE_S3_SECRET_ACCESS_KEY: MOCK_SECRET_KEY,
  };
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop in overrides) {
        return overrides[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as T & {
    STORAGE_PROVIDER: "supabase";
    SUPABASE_S3_ENDPOINT: string;
    SUPABASE_S3_REGION: string;
    SUPABASE_S3_BUCKET: string;
    SUPABASE_S3_ACCESS_KEY_ID: string;
    SUPABASE_S3_SECRET_ACCESS_KEY: string;
  };
}
