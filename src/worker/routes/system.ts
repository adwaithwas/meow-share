import { count } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { readBody } from "../context";
import { conflict, forbidden } from "../errors";
import { account, user } from "../db/schema";
import { json, type BareHandler, type Handler } from "../router";
import { bootstrapSchema } from "../validate";

export const meHandler: Handler = async (ctx) => {
  return json({
    user: {
      id: ctx.user.id,
      email: ctx.user.email,
      name: ctx.user.name,
    },
  });
};

/**
 * One-time owner provisioning. Permanently disabled once any user exists
 * (no public registration anywhere else). Guarded by a shared secret header
 * plus the configured OWNER_EMAIL.
 */
export const bootstrapHandler: BareHandler = async (ctx, request) => {
  const secret = ctx.env.BOOTSTRAP_SECRET;
  if (!secret) throw forbidden("Bootstrap is not configured.");
  const provided = request.headers.get("x-bootstrap-secret") ?? "";
  if (provided !== secret) throw forbidden("Invalid bootstrap secret.");

  const body = await readBody(request, bootstrapSchema);
  const email = body.email.toLowerCase();
  if (
    ctx.env.OWNER_EMAIL &&
    email !== ctx.env.OWNER_EMAIL.toLowerCase()
  ) {
    throw forbidden("That email is not the configured owner.");
  }

  const [row] = await ctx.db.select({ n: count() }).from(user);
  if ((row?.n ?? 0) > 0) {
    throw conflict("Already provisioned.", "ALREADY_PROVISIONED");
  }

  const now = new Date();
  const userId = crypto.randomUUID();
  await ctx.db.insert(user).values({
    id: userId,
    name: body.name ?? email.split("@")[0],
    email,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert(account).values({
    id: crypto.randomUUID(),
    // Better Auth matches credential accounts by accountId === user.id.
    accountId: userId,
    providerId: "credential",
    userId,
    password: await hashPassword(body.password),
    createdAt: now,
    updatedAt: now,
  });

  return json({ ok: true, userId }, { status: 201 });
};
