import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createDb } from "@ofrecord/db";
import { canonical } from "@ofrecord/engine";
import { createApp } from "./app.ts";
import { loadProfile } from "./profile.ts";
import { API_BASE } from "./router.ts";

/**
 * The committed OpenAPI document (apps/api/openapi.json): the document the API serves, written with
 * sorted keys, two-space indentation, and a trailing newline, so a change to any operation's public
 * contract shows as a diff. `pnpm --filter @ofrecord/api openapi:write` rewrites it; the snapshot
 * test holds the served document equal to it. Building it opens no database connection.
 */
export const OPENAPI_FILE = resolve(import.meta.dirname, "../openapi.json");

/** A JSON value as the committed file spells it. */
export const stableJson = (value: unknown): string => `${canonical(value, 2)}\n`;

/** The document the dev profile's app serves at /api/v1/openapi.json. */
export async function servedOpenApi(): Promise<unknown> {
  const profile = await loadProfile({ name: "dev", env: {} });
  const { db, pool } = createDb(profile.databaseUrl);
  const { app, close } = createApp({ profile, db });
  try {
    return await (await app.request(`${API_BASE}/openapi.json`)).json();
  } finally {
    await close();
    await pool.end();
  }
}

if (import.meta.main) {
  writeFileSync(OPENAPI_FILE, stableJson(await servedOpenApi()));
  console.log(`Wrote ${OPENAPI_FILE}.`);
}
