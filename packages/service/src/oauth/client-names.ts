import { sql } from "drizzle-orm";
import { isClientChannel } from "../drafts/tiers.ts";
import { rows, type Tx } from "../session/index.ts";
import { textArray } from "../sql.ts";

/**
 * Each connected client's name, by its channel (`mcp:<client>` or `api:<client>`), for the client
 * channels among `channels`: the name of the newest client with that slug as the Organization's list
 * has it now, in the list's order (newest, then the greater id), revoked ones included, so a history
 * keeps naming a client later revoked. A channel no client holds is absent. Every client read in one
 * statement, and none when no channel is a client's, so a page of web writes costs nothing more.
 * Drafts' drafters, both histories and the Audit package read it.
 */
export async function clientNames(
  tx: Tx,
  channels: readonly string[],
): Promise<Map<string, string>> {
  const clients = [...new Set(channels.filter(isClientChannel))];
  if (clients.length === 0) return new Map();
  const slugOf = (channel: string) => channel.slice(4);
  const found = await rows<{ slug: string; name: string }>(
    tx,
    sql`SELECT DISTINCT ON (slug) slug, name FROM oauth_clients
         WHERE slug = ANY(${textArray(clients.map(slugOf))}) ORDER BY slug, created_at DESC, id DESC`,
  );
  const names = new Map(found.map((f) => [f.slug, f.name]));
  return new Map(
    clients.flatMap((c) => {
      const name = names.get(slugOf(c));
      return name === undefined ? [] : [[c, name] as const];
    }),
  );
}
