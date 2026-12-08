import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Read migrations in Node and hand them to the workerd test env as a binding;
// tests apply them with `applyD1Migrations` (idempotent).
const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
          BETTER_AUTH_URL: "http://example.com",
          OWNER_EMAIL: "owner@example.com",
          BOOTSTRAP_SECRET: "test-bootstrap-secret",
          R2_ACCESS_KEY_ID: "test-access-key",
          R2_SECRET_ACCESS_KEY: "test-secret-key",
          CF_ACCOUNT_ID: "00000000000000000000000000000000",
          SHARE_TOKEN_KEY: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
          // `.dev.vars` (local Supabase credentials) is also loaded into the
          // test workers — pin the provider so suites always run against R2
          // + the loopback mock, never the developer's real storage.
          STORAGE_PROVIDER: "r2",
          TEST_MIGRATIONS: JSON.stringify(migrations),
        },
      },
    }),
  ],
  test: {
    include: ["tests/**/*.test.ts"],
    // Node-side mock S3 server for the Supabase provider tests (loopback).
    globalSetup: ["tests/s3-mock-setup.ts"],
    // Sequential files: D1 migrations are applied from each file's beforeAll
    // and must not race each other on a shared database.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
