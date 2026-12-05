import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { username } from "better-auth/plugins";
import type { WorkerEnv } from "./env";
import { createDb } from "./db";
import { schema } from "./db/schema";

/**
 * Create the Better Auth instance for a single request.
 *
 * Better Auth is intentionally instantiated per request so it always uses the
 * current D1/Drizzle binding and environment (Workers do not allow sharing
 * database clients across requests at module scope).
 *
 * Keep the options in sync with `auth.config.ts` (used for schema generation).
 */
export function createAuth(env: WorkerEnv) {
  const db = createDb(env);
  return betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    url: env.BETTER_AUTH_URL,
    database: drizzleAdapter(db, { provider: "sqlite", schema }),
    emailAndPassword: {
      enabled: true,
      // No public registration: the owner is provisioned once through the
      // bootstrap endpoint and registration stays closed afterwards.
      disableSignUp: true,
      minPasswordLength: 10,
    },
    // Username + password is the user-facing login. The plugin adds
    // POST /api/auth/sign-in/username; the internal email column stays
    // required by Better Auth but is never used to sign in.
    plugins: [username({ displayUsername: false })],
    rateLimit: {
      enabled: true,
    },
    advanced: {
      ipAddress: {
        // Cloudflare sets the real client address in CF-Connecting-IP.
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },
    session: {
      cookieCache: {
        enabled: true,
        maxAge: 300,
      },
    },
  });
}
