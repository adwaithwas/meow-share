import { createAuthClient } from "better-auth/react";

/**
 * Same-origin Better Auth client. The worker mounts Better Auth under
 * `/api/auth/*` which matches the client's default base path.
 */
export const authClient = createAuthClient();
