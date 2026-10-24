import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { APIRequestContext, Page } from "@playwright/test";
import { api } from "./api.ts";
import { requireService } from "./env.ts";

const run = promisify(execFile);
/** Where `pg` resolves from: the db package, which depends on it. */
const dbPackage = fileURLToPath(new URL("../../../../packages/db/", import.meta.url));

/**
 * Archives the Parties a test made whose names hold `marker`, so they leave every project's
 * Parties list for later specs (review N8): Party is the organization's, so no project of the
 * test's own holds them, and no operation removes a record. Run as the database's owner, whom row
 * security and the archive guard do not confine; an archived record leaves its object's list.
 */
export async function archiveParties(
  ctx: APIRequestContext,
  partyObjectId: string,
  marker: string,
) {
  const databaseUrl = requireService("DATABASE_URL");
  if (!databaseUrl) return;
  const found = await api(ctx).get<{ items: { id: string }[] }>(
    `/api/v1/records?object_id=${partyObjectId}&q=${encodeURIComponent(marker)}&limit=50`,
  );
  if (!found.items.length) return;
  const script = `import pg from "pg";
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query("UPDATE records SET archived_at = now() WHERE id = ANY($1::uuid[]) AND archived_at IS NULL", [JSON.parse(process.env.IDS)]);
await client.end();`;
  await run(process.execPath, ["--input-type=module", "-e", script], {
    cwd: dbPackage,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      IDS: JSON.stringify(found.items.map((r) => r.id)),
    },
  });
}

/** The organization's Party object, by its slug. */
export async function partyObjectId(ctx: APIRequestContext): Promise<string> {
  const objects = await api(ctx).get<{
    items: { id: string; slug: string; project_id: string | null }[];
  }>("/api/v1/objects");
  const party = objects.items.find((o) => o.slug === "party" && o.project_id === null);
  if (!party) throw new Error("The organization has no Party object.");
  return party.id;
}

/**
 * The count a list of records says under its rows, not the header's count beside its name, which a
 * screen reader hears with the same words.
 */
export const listCount = (page: Page, text: string | RegExp) =>
  page.getByText(text, { exact: true }).and(page.locator(":not(#main header *)"));
