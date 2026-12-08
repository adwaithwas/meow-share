import type { WorkerEnv } from "./env";
import { createBareCtx } from "./context";
import { errorResponse } from "./errors";
import { Router } from "./router";
import { scheduled } from "./scheduled";
import {
  bootstrapHandler,
  meHandler,
} from "./routes/system";
import {
  createFolderHandler,
  createProjectHandler,
  deleteFolderHandler,
  deleteProjectHandler,
  listProjectsHandler,
  updateFolderHandler,
  updateProjectHandler,
} from "./routes/projects";
import {
  confirmArtworkHandler,
  createArtworkUploadHandler,
  deleteArtworkHandler,
  getArtworkHandler,
} from "./routes/artwork";
import {
  deleteFileHandler,
  listHandler,
  purgeHandler,
  recentHandler,
  restoreHandler,
  searchHandler,
  storageHandler,
  trashHandler,
  updateFileHandler,
} from "./routes/files";
import {
  abortHandler,
  authorizeDownloadsHandler,
  completeHandler,
  createIntentHandler,
  partsHandler,
  playbackHandler,
  streamHandler,
} from "./routes/uploads";
import {
  getShareHandler,
  putShareHandler,
  regenerateShareHandler,
  revokeShareHandler,
  setSharePasswordHandler,
  shareAuthorizeHandler,
  shareInfoHandler,
  shareListHandler,
  sharePlaybackHandler,
  shareStreamHandler,
  shareUnlockHandler,
} from "./routes/shares";
import {
  checkRateLimit,
  clientIp,
  OWNER_SIGNIN_LIMIT,
  pseudonymizeIp,
  rateLimitedResponse,
  recordRateLimitFailure,
  resetRateLimit,
} from "./services/rateLimit";

const router = new Router();

// Session / provisioning
router.post("/api/bootstrap", false, bootstrapHandler);
router.get("/api/me", true, meHandler);

// Projects & folders
router.get("/api/projects", true, listProjectsHandler);
router.post("/api/projects", true, createProjectHandler);
router.patch("/api/projects/:id", true, updateProjectHandler);
router.delete("/api/projects/:id", true, deleteProjectHandler);

router.post("/api/folders", true, createFolderHandler);
router.patch("/api/folders/:id", true, updateFolderHandler);
router.delete("/api/folders/:id", true, deleteFolderHandler);

// Folder cover art (one artwork object per folder, direct-to-storage upload)
router.get("/api/folders/:id/artwork", true, getArtworkHandler);
router.post("/api/folders/:id/artwork", true, createArtworkUploadHandler);
router.post("/api/folders/:id/artwork/confirm", true, confirmArtworkHandler);
router.delete("/api/folders/:id/artwork", true, deleteArtworkHandler);

// Folder sharing — owner management (session required)
router.get("/api/folders/:id/share", true, getShareHandler);
router.put("/api/folders/:id/share", true, putShareHandler);
router.post("/api/folders/:id/share/password", true, setSharePasswordHandler);
router.post("/api/folders/:id/share/revoke", true, revokeShareHandler);
router.post(
  "/api/folders/:id/share/regenerate",
  true,
  regenerateShareHandler,
);

// Folder sharing — anonymous visitors (share token, no owner session)
router.get("/api/share/:token", false, shareInfoHandler);
router.post("/api/share/:token/unlock", false, shareUnlockHandler);
router.get("/api/share/:token/list", false, shareListHandler);
router.post("/api/share/:token/playback", false, sharePlaybackHandler);
router.get("/api/share/:token/stream/:fileId", false, shareStreamHandler);
router.post("/api/share/:token/authorize", false, shareAuthorizeHandler);

// Files & workspace views
router.get("/api/list", true, listHandler);
router.get("/api/search", true, searchHandler);
router.get("/api/recent", true, recentHandler);
router.patch("/api/files/:id", true, updateFileHandler);
router.delete("/api/files/:id", true, deleteFileHandler);

// Playback / download (short-lived signed urls)
router.post("/api/files/:id/playback", true, playbackHandler);
router.get("/api/files/:id/stream", true, streamHandler);
router.post("/api/downloads/authorize", true, authorizeDownloadsHandler);

// Uploads
router.post("/api/uploads/intent", true, createIntentHandler);
router.post("/api/uploads/:id/parts", true, partsHandler);
router.post("/api/uploads/:id/complete", true, completeHandler);
router.post("/api/uploads/:id/abort", true, abortHandler);

// Trash & storage
router.get("/api/trash", true, trashHandler);
router.post("/api/trash/restore", true, restoreHandler);
router.delete("/api/trash/:type/:id", true, purgeHandler);
router.get("/api/storage", true, storageHandler);

/**
 * Security headers for every public share response: unlisted links must not
 * be indexed or referrer-leaked, and share data is never cached.
 */
function applyShareSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  headers.set("referrer-policy", "no-referrer");
  headers.set("cache-control", "no-store");
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

/**
 * Durable owner sign-in limiting: D1-backed, keyed by an HMAC of the
 * client IP (raw addresses never stored). Failures are counted; a
 * successful sign-in clears the bucket.
 */
async function handleSignInRateLimit(
  env: WorkerEnv,
  request: Request,
  signIn: () => Promise<Response>,
): Promise<Response> {
  const ipId = await pseudonymizeIp(env, clientIp(request));
  const bucket = `owner-signin:${ipId}`;
  const check = await checkRateLimit(env, bucket, OWNER_SIGNIN_LIMIT);
  if (!check.allowed) return rateLimitedResponse(check.retryAfterSec);
  const res = await signIn();
  if (res.status === 200) {
    await resetRateLimit(env, bucket);
  } else if (res.status >= 400) {
    await recordRateLimitFailure(env, bucket);
  }
  return res;
}

async function handleApi(
  env: WorkerEnv,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  let res: Response;
  try {
    if (url.pathname.startsWith("/api/auth/")) {
      const ctx = createBareCtx(env, request);
      const signInCall = () => ctx.auth.handler(request);
      res = url.pathname.startsWith("/api/auth/sign-in/")
        ? await handleSignInRateLimit(env, request, signInCall)
        : await signInCall();
    } else {
      res = await router.handle(env, request);
    }
  } catch (err) {
    res = errorResponse(err);
  }
  if (url.pathname.startsWith("/api/share/")) {
    return applyShareSecurityHeaders(res);
  }
  return res;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/" || url.pathname === "/api") {
      return Response.json({ ok: true, name: "meow-share" });
    }
    if (url.pathname.startsWith("/api/")) {
      return handleApi(env, request);
    }
    // Non-API requests are served by the static assets binding. With
    // `run_worker_first: ["/api/*"]` the platform usually routes these
    // directly, but the fallback keeps preview/local behavior identical.
    return env.ASSETS.fetch(request);
  },

  scheduled,
} satisfies ExportedHandler<WorkerEnv>;
