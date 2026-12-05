import { createBareCtx, requireUser, type BareCtx, type Ctx } from "./context";
import { errorResponse, notFound } from "./errors";
import type { WorkerEnv } from "./env";

export type Handler = (
  ctx: Ctx,
  request: Request,
  params: Record<string, string>,
) => Promise<Response>;
export type BareHandler = (
  ctx: BareCtx,
  request: Request,
  params: Record<string, string>,
) => Promise<Response>;

interface Route {
  method: string;
  segments: string[];
  auth: boolean;
  handler: Handler | BareHandler;
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  return Response.json(data, {
    ...init,
    headers: { "cache-control": "no-store", ...(init.headers ?? {}) },
  });
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, auth: boolean, handler: Handler | BareHandler): this {
    this.routes.push({
      method,
      segments: pattern.split("/").filter(Boolean),
      auth,
      handler,
    });
    return this;
  }

  get(pattern: string, auth: boolean, handler: Handler | BareHandler) {
    return this.add("GET", pattern, auth, handler);
  }
  post(pattern: string, auth: boolean, handler: Handler | BareHandler) {
    return this.add("POST", pattern, auth, handler);
  }
  put(pattern: string, auth: boolean, handler: Handler | BareHandler) {
    return this.add("PUT", pattern, auth, handler);
  }
  patch(pattern: string, auth: boolean, handler: Handler | BareHandler) {
    return this.add("PATCH", pattern, auth, handler);
  }
  delete(pattern: string, auth: boolean, handler: Handler | BareHandler) {
    return this.add("DELETE", pattern, auth, handler);
  }

  private match(
    method: string,
    pathSegments: string[],
  ): { route: Route; params: Record<string, string> } | null {
    outer: for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.segments.length !== pathSegments.length) continue;
      const params: Record<string, string> = {};
      for (let i = 0; i < route.segments.length; i++) {
        const seg = route.segments[i];
        if (seg.startsWith(":")) {
          params[seg.slice(1)] = decodeURIComponent(pathSegments[i]);
        } else if (seg !== pathSegments[i]) {
          continue outer;
        }
      }
      return { route, params };
    }
    return null;
  }

  async handle(env: WorkerEnv, request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathSegments = url.pathname.split("/").filter(Boolean);
    const found = this.match(request.method, pathSegments);
    if (!found) throw notFound("Endpoint not found.");
    const ctx = createBareCtx(env, request);
    if (found.route.auth) {
      const authed = await requireUser(ctx);
      return (found.route.handler as Handler)(
        authed,
        request,
        found.params,
      );
    }
    return (found.route.handler as BareHandler)(ctx, request, found.params);
  }
}

/** Run a handler and convert thrown values into JSON error responses. */
export async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    return errorResponse(err);
  }
}
