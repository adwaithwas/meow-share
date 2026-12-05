/**
 * Better Auth configuration used ONLY by the Better Auth CLI for schema
 * generation (`npx auth@latest generate --adapter drizzle --dialect sqlite`).
 *
 * The application itself uses the per-request factory in `src/worker/auth.ts`,
 * which binds the D1/Drizzle environment binding. Keep the options here in
 * sync with that file.
 */
import { betterAuth } from "better-auth";

export const auth = betterAuth({
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 10,
  },
  rateLimit: {
    enabled: true,
  },
  advanced: {
    ipAddress: {
      ipAddressHeaders: ["cf-connecting-ip"],
    },
  },
});
