import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema/index.ts";

export function createDb(connectionString: string) {
  const pool = new Pool({ connectionString });
  pool.on("error", (error) => console.error("idle database client failed", error));
  return { db: drizzle(pool, { schema }), pool };
}

export type Db = ReturnType<typeof createDb>["db"];
