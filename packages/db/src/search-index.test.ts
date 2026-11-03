import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { searchScanNote } from "./health.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs } from "./testing/session.ts";

/**
 * OfRecord's own search (wave 6, slice K2; packages/service/src/context/search.ts) matches each
 * kind on its generated `search_vector`, so a search never computes a document's words per row. By
 * default the match filters the rows row security leaves, since Postgres ships it as not leakproof;
 * once marked, with sequential scans off as a large table would choose, each query's plan reads the
 * kind's one index of Project and words (btree_gin, static review DB-5).
 */
const queries: [string, string, string][] = [
  [
    "policy text",
    "SELECT v.id FROM policies p JOIN policy_versions v ON v.id = p.current_version_id WHERE v.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "policy_versions_project_search_idx",
  ],
  [
    "decisions and their reasons",
    "SELECT d.id FROM decisions d WHERE d.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "decisions_project_search_idx",
  ],
  [
    "evidence text",
    "SELECT e.id FROM evidence e JOIN renditions r ON r.document_version_id = e.document_version_id WHERE r.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "renditions_project_search_idx",
  ],
  [
    "closed cases",
    "SELECT c.id FROM cases c WHERE c.final_state IS NOT NULL AND c.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "cases_project_search_idx",
  ],
  [
    "context items",
    "SELECT i.id FROM context_items i WHERE i.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "context_items_project_search_idx",
  ],
  [
    "transcript segments",
    "SELECT s.id FROM transcript_segments s WHERE s.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "transcript_segments_project_search_idx",
  ],
  [
    "page revisions",
    "SELECT r.id FROM page_revisions r WHERE r.search_vector @@ websearch_to_tsquery('english', 'retention')",
    "page_revisions_project_search_idx",
  ],
];

/** This file's database, as the cluster's administrator global setup names (`adminUrl`). */
function asAdministrator(): string {
  const url = new URL(databaseUrl() as string);
  const admin = new URL(inject("adminUrl"));
  url.username = admin.username;
  url.password = admin.password;
  return url.href;
}

describe.skipIf(!databaseUrl())("search indexes", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  const planOf = (query: string) =>
    actingAs(client, fx.A.admin).tx(
      async (c) => {
        await c.query("SET LOCAL enable_seqscan = off");
        await c.query("SET LOCAL enable_indexscan = off");
        const r = await c.query<{ "QUERY PLAN": string }>(`EXPLAIN ${query}`);
        return r.rows.map((row) => row["QUERY PLAN"]).join("\n");
      },
      { commit: false },
    );

  // The default, on every Postgres: the match filters what the Project policy leaves, after it.
  it.each(queries)(
    "finds %s under row security with the match not leakproof",
    async (_w, query) => {
      const marked = await client.query<{ leakproof: boolean }>(
        "SELECT proleakproof AS leakproof FROM pg_proc WHERE oid = 'ts_match_vq(tsvector, tsquery)'::regprocedure",
      );
      expect(marked.rows[0]?.leakproof).toBe(false);
      expect(await planOf(query)).toMatch(/Filter: .*search_vector @@/);
    },
  );

  describe("once a database administrator marks the match leakproof", () => {
    beforeAll(async () => {
      // As the deployment's database administrator may, on a self-managed Postgres only
      // (docs/deployment-profiles.md, Database): this file's clone alone.
      const admin = new Client({ connectionString: asAdministrator() });
      await admin.connect();
      await admin.query("ALTER FUNCTION ts_match_vq(tsvector, tsquery) LEAKPROOF");
      await admin.end();
    });

    it.each(queries)("reads %s through its Project and words index", async (_w, query, index) => {
      expect(await planOf(query)).toContain(index);
    });

    it("then says nothing at start", async () => {
      expect(await searchScanNote(client)).toBeNull();
    });
  });

  /**
   * search-cases (wave 7) finds a case by text in its title in every Project the reader can read:
   * by default the substring match filters what the Project policy leaves; marked leakproof, it
   * reads the Project and trigram index (pg_trgm).
   */
  describe("a case's title by any part of it", () => {
    const byTitle = "SELECT c.id FROM cases c WHERE c.title ILIKE '%ret%'";

    it("filters under row security with the match not leakproof", async () => {
      expect(await planOf(byTitle)).toMatch(/Filter: .*title ~~\* /);
    });

    it("reads the Project and trigram index once the match is marked leakproof", async () => {
      const admin = new Client({ connectionString: asAdministrator() });
      await admin.connect();
      await admin.query("ALTER FUNCTION texticlike(text, text) LEAKPROOF");
      await admin.end();
      expect(await planOf(byTitle)).toContain("cases_project_title_trgm_idx");
    });
  });
});
