import type { z } from "zod";
import { createAuth } from "./auth";
import { createDb, type Db } from "./db";
import type { WorkerEnv } from "./env";
import { badRequest, unauthorized } from "./errors";

export interface SessionUser {
  id: string;
  /** Internal Better Auth email — never exposed to clients. */
  email: string;
  /** User-facing login name (Username plugin), when set. */
  username: string | null;
  name: string;
}

/** Per-request application context shared by all API handlers. */
export interface Ctx {
  env: WorkerEnv;
  db: Db;
  auth: ReturnType<typeof createAuth>;
  request: Request;
  url: URL;
  user: SessionUser;
}

/** Unauthenticated context (for auth/bootstrap routes). */
export interface BareCtx {
  env: WorkerEnv;
  db: Db;
  auth: ReturnType<typeof createAuth>;
  request: Request;
  url: URL;
}

export function createBareCtx(env: WorkerEnv, request: Request): BareCtx {
  return {
    env,
    db: createDb(env),
    auth: createAuth(env),
    request,
    url: new URL(request.url),
  };
}

/** Resolve the signed-in owner or throw 401. Every private route uses this. */
export async function requireUser(ctx: BareCtx): Promise<Ctx> {
  const result = await ctx.auth.api.getSession({ headers: ctx.request.headers });
  if (!result?.user) throw unauthorized();
  return {
    ...ctx,
    user: {
      id: result.user.id,
      email: result.user.email,
      username: (result.user as { username?: string | null }).username ?? null,
      name: result.user.name,
    },
  };
}

/** Parse a JSON body with a zod schema (throws ZodError → 400). */
export async function readBody<T extends z.ZodTypeAny>(
  request: Request,
  schema: T,
): Promise<z.infer<T>> {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    throw badRequest("Invalid JSON body.");
  }
  return schema.parse(json);
}
