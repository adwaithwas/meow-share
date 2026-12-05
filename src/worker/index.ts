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

async function handleApi(
  env: WorkerEnv,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/auth/")) {
    try {
      const ctx = createBareCtx(env, request);
      return await ctx.auth.handler(request);
    } catch (err) {
      return errorResponse(err);
    }
  }
  try {
    return await router.handle(env, request);
  } catch (err) {
    return errorResponse(err);
  }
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
