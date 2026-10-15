import { resolve } from "node:path";
import { migrate as applyMigrations } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "./index.ts";

const migrationsFolder = resolve(import.meta.dirname, "../migrations");

/** Applies every pending migration in journal order, in one transaction. Run as the owner role. */
export async function migrate(connectionString: string): Promise<void> {
  // A migration may wait for locks and run long; the server's limits do not apply.
  const { db, pool } = createDb(connectionString, {
    lockTimeoutMs: 0,
    statementTimeoutMs: 0,
    idleInTransactionMs: 0,
  });
  try {
    await applyMigrations(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await migrate(url);
  console.log("migrations applied");
}
