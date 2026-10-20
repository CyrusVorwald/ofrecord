import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs } from "./testing/session.ts";

/**
 * OfRecord's own search (wave 6, slice K2; packages/service/src/context/search.ts) reads each kind
 * through the GIN index on its generated `search_vector`, so a search never computes a document's
 * words per row. With sequential scans off, as a large table would choose, each query's plan reads
 * the index.
 */
const queries: [string, string, string][] = [
  [
    "policy text",
    "SELECT v.id FROM policies p JOIN policy_versions v ON v.id = p.current_version_id WHERE v.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "policy_versions_search_vector_idx",
  ],
  [
    "decisions and their reasons",
    "SELECT d.id FROM decisions d WHERE d.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "decisions_search_vector_idx",
  ],
  [
    "evidence text",
    "SELECT e.id FROM evidence e JOIN renditions r ON r.document_version_id = e.document_version_id WHERE r.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "renditions_search_vector_idx",
  ],
  [
    "closed cases",
    "SELECT c.id FROM cases c WHERE c.final_state IS NOT NULL AND c.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "cases_search_vector_idx",
  ],
];

/** This file's database, as the cluster's administrator that `DATABASE_URL` names. */
function asAdministrator(): string {
  const url = new URL(databaseUrl() as string);
  const admin = new URL(process.env.DATABASE_URL as string);
  url.username = admin.username;
  url.password = admin.password;
  return url.href;
}

describe.skipIf(!databaseUrl())("search indexes", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
    // As the deployment's database administrator does once (docs/deployment-profiles.md, Database):
    // row security puts a policy's conditions before any that is not leakproof, so only a leakproof
    // match may use the index.
    const admin = new Client({ connectionString: asAdministrator() });
    await admin.connect();
    await admin.query("ALTER FUNCTION ts_match_vq(tsvector, tsquery) LEAKPROOF");
    await admin.end();
  });
  afterAll(async () => {
    await client.end();
  });

  it.each(queries)("reads %s through its GIN index", async (_what, query, index) => {
    const plan = await actingAs(client, fx.A.admin).tx(
      async (c) => {
        await c.query("SET LOCAL enable_seqscan = off");
        await c.query("SET LOCAL enable_indexscan = off");
        const r = await c.query<{ "QUERY PLAN": string }>(`EXPLAIN ${query}`);
        return r.rows.map((row) => row["QUERY PLAN"]).join("\n");
      },
      { commit: false },
    );
    expect(plan).toContain(index);
  });
});
