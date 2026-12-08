/**
 * Map share API error codes to visitor-friendly copy. Pure so it can be
 * unit-tested without a browser. Never leak internal details (R2 keys,
 * SQL, stack traces) to visitors.
 */
export function friendlyShareError(code: string, fallback?: string): string {
  switch (code) {
    case "NOT_FOUND":
      return "This share link is invalid, has expired, or was turned off by its owner.";
    case "PASSWORD_REQUIRED":
      return "Enter the folder password to continue.";
    case "INVALID_SHARE_PASSWORD":
      return "Incorrect password — please try again.";
    case "RATE_LIMITED":
      return "Too many attempts — please wait a moment before trying again.";
    case "DOWNLOAD_NOT_ENABLED":
      return "Downloads are turned off for this folder.";
    case "SHARE_NO_PASSWORD":
      return "This folder isn't password protected.";
    case "SHARE_NOT_ENABLED":
      return "Sharing is turned off for this folder.";
    case "R2_NOT_CONFIGURED":
      return "File storage isn’t configured on the server yet — uploads are unavailable until R2 is set up.";
    case "STORAGE_NOT_CONFIGURED":
      return "File storage isn’t configured on the server yet — uploads are unavailable until storage is set up.";
    case "SHARE_KEY_MISSING":
      return "Share-link encryption isn’t configured on the server — set SHARE_TOKEN_KEY to enable sharing.";
    case "NETWORK":
      return "Network error — check your connection and try again.";
    case "UNAUTHORIZED":
      return "Sign in required.";
    default:
      return fallback ?? "Something went wrong — please try again.";
  }
}

/** True when a failed share request means "show the password gate again". */
export function isGateCode(code: string): boolean {
  return code === "PASSWORD_REQUIRED";
}

/** True when the link itself is gone (revoked / disabled / deleted). */
export function isLinkGoneCode(code: string): boolean {
  return code === "NOT_FOUND";
}
