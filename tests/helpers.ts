import { applyD1Migrations, env, SELF } from "cloudflare:test";

export const BASE = "http://example.com";
export const BOOTSTRAP_SECRET = "test-bootstrap-secret";
export const OWNER = {
  email: "owner@example.com",
  username: "owner",
  password: "owner-pass-12345",
};

export interface ApiResult<T = unknown> {
  status: number;
  body: T;
}

let cookies: string[] = [];

function captureCookies(res: Response): void {
  const withSet = res.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof withSet.getSetCookie === "function"
      ? withSet.getSetCookie()
      : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie") as string]
        : [];
  for (const sc of setCookies) {
    const pair = sc.split(";")[0];
    const name = pair.split("=")[0].trim();
    cookies = cookies.filter((c) => !c.startsWith(`${name}=`));
    cookies.push(pair);
  }
}

/** Request through the worker with the shared session cookie jar. */
export async function api<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<ApiResult<T>> {
  return raw<T>(method, path, body, {
    ...(cookies.length ? { cookie: cookies.join("; ") } : {}),
    ...extraHeaders,
  });
}

/** Request through the worker without any cookies (for 401 checks). */
export async function raw<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<ApiResult<T>> {
  const res = await SELF.fetch(BASE + path, {
    method,
    headers: {
      origin: BASE,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  captureCookies(res);
  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  return { status: res.status, body: parsed as T };
}

/** Raw fetch through the worker with the shared session cookie jar. */
export async function fetchWithSession(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("origin", BASE);
  if (cookies.length) headers.set("cookie", cookies.join("; "));
  return SELF.fetch(BASE + path, { ...init, headers });
}

/** Current owner-session cookies (for owner-bypass assertions). */
export function currentCookies(): string {
  return cookies.join("; ");
}

export async function migrate(): Promise<void> {
  const raw = (env as unknown as { TEST_MIGRATIONS?: string }).TEST_MIGRATIONS;
  if (!raw) throw new Error("TEST_MIGRATIONS binding missing");
  await applyD1Migrations(env.DB, JSON.parse(raw));
}

/**
 * Apply migrations, provision the owner (idempotent — 409 is fine when
 * another test file already did it) and sign in.
 */
export async function bootstrapAndSignIn(): Promise<void> {
  await migrate();

  const b = await api<{ ok?: boolean }>(
    "POST",
    "/api/bootstrap",
    // Deliberately mixed case: bootstrap must normalize to lowercase so the
    // stored username matches the Username plugin's sign-in normalization.
    {
      email: OWNER.email,
      username: "Owner",
      password: OWNER.password,
    },
    { "x-bootstrap-secret": BOOTSTRAP_SECRET },
  );
  if (b.status !== 201 && b.status !== 409) {
    throw new Error(`bootstrap failed (${b.status}): ${JSON.stringify(b.body)}`);
  }

  if (cookies.length) return;
  // Username + password is the supported login path. A distinct client IP
  // per file keeps Better Auth's per-IP sign-in rate limit (3 / 10 s) from
  // bleeding across isolated test files.
  const s = await api(
    "POST",
    "/api/auth/sign-in/username",
    { username: OWNER.username, password: OWNER.password },
    { "cf-connecting-ip": `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
  );
  if (s.status >= 300) {
    throw new Error(`sign-in failed (${s.status}): ${JSON.stringify(s.body)}`);
  }
}
