import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import type { WorkerEnv } from "../env";
import { schema } from "./schema";

export type Db = DrizzleD1Database<typeof schema>;

/** Create a per-request Drizzle instance bound to the D1 binding. */
export function createDb(env: WorkerEnv): Db {
  return drizzle(env.DB, { schema });
}
