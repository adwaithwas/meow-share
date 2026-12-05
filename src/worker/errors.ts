import { ZodError } from "zod";

/** Application error with an HTTP status and a stable machine-readable code. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const badRequest = (message: string, code = "BAD_REQUEST") =>
  new ApiError(400, code, message);
export const unauthorized = (message = "Sign in required.") =>
  new ApiError(401, "UNAUTHORIZED", message);
export const forbidden = (message = "Not allowed.", code = "FORBIDDEN") =>
  new ApiError(403, code, message);
export const notFound = (message = "Not found.") =>
  new ApiError(404, "NOT_FOUND", message);
export const conflict = (message: string, code = "CONFLICT") =>
  new ApiError(409, code, message);
export const tooLarge = (message: string, code = "TOO_LARGE") =>
  new ApiError(413, code, message);

export interface ApiErrorBody {
  error: { code: string; message: string };
}

/** Convert any thrown value into a JSON error response. */
export function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) {
    const body: ApiErrorBody = { error: { code: err.code, message: err.message } };
    return Response.json(body, { status: err.status, headers: { "cache-control": "no-store" } });
  }
  if (err instanceof ZodError) {
    const first = err.issues[0];
    const message = first
      ? `${first.path.join(".") || "value"}: ${first.message}`
      : "Invalid request.";
    const body: ApiErrorBody = { error: { code: "INVALID_INPUT", message } };
    return Response.json(body, { status: 400, headers: { "cache-control": "no-store" } });
  }
  console.error("Unhandled API error:", err);
  const body: ApiErrorBody = {
    error: { code: "INTERNAL", message: "Something went wrong." },
  };
  return Response.json(body, { status: 500, headers: { "cache-control": "no-store" } });
}
