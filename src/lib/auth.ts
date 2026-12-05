import { createAuthClient } from "better-auth/react";
import { usernameClient } from "better-auth/client/plugins";

/**
 * Same-origin Better Auth client. The worker mounts Better Auth under
 * `/api/auth/*` which matches the client's default base path. The username
 * plugin exposes `authClient.signIn.username` for owner login.
 */
export const authClient = createAuthClient({
  plugins: [usernameClient()],
});
