import { fileURLToPath, pathToFileURL } from "node:url";
import { migrate as applyMigrations } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "./index.ts";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

/** Applies every pending migration in journal order, in one transaction. Run as the owner role. */
export async function migrate(connectionString: string): Promise<void> {
  const { db, pool } = createDb(connectionString);
  try {
    await applyMigrations(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  await migrate(url);
  console.log("migrations applied");
}
