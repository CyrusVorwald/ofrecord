import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tableNames } from "./grants.ts";
import { connectOwner, databaseUrl } from "./testing/connect.ts";

async function privilege(client: Client, role: string, table: string, priv: string) {
  const r = await client.query<{ ok: boolean }>("SELECT has_table_privilege($1, $2, $3) AS ok", [
    role,
    `public.${table}`,
    priv,
  ]);
  return r.rows[0]?.ok;
}

async function anyColumn(client: Client, role: string, table: string, priv: string) {
  const r = await client.query<{ ok: boolean }>(
    "SELECT has_any_column_privilege($1, $2, $3) AS ok",
    [role, `public.${table}`, priv],
  );
  return r.rows[0]?.ok;
}

/**
 * The owner's functions `ofrecord_app` may call, each reviewed (wave 6, slice F; ADR 0018,
 * section 8): every one judges legal holds through the one hold check and checks its caller itself.
 */
const reviewedDefiners: Record<string, string> = {
  material_held:
    "Answers only whether a legal hold covers one item, so the service can refuse a delete in the product's words.",
  dispose_transcript:
    "The disposal job's removal of an unadded transcript: the System Actor's alone, refused under a hold, recorded by id and hash.",
  dispose_deleted_notes:
    "The disposal job's removal of notes their writer deleted: the System Actor's alone, each refused under a hold, recorded by id and hash.",
  redact_transcript_segment:
    "A redaction that removes a segment's words: by a Member who attended or captured the meeting, refused under a hold.",
  read_held_material:
    "The export under a hold: a records officer's alone, of a hold in force, recording every item before it answers any.",
  case_retention:
    "What the Audit package prints of a Case's holds and removed transcripts, for whoever row security shows the Case.",
};

describe.skipIf(!databaseUrl())("grants", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connectOwner();
  });
  afterAll(async () => {
    await client.end();
  });

  it("classifies every table in the database", async () => {
    const r = await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    expect(r.rows.map((x) => x.tablename)).toEqual([...tableNames].sort());
  });

  it("creates the roles without superuser or bypass rights", async () => {
    // LOGIN is granted out of band on a deployment, so it is not asserted on a shared cluster.
    const r = await client.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('ofrecord_app', 'ofrecord_sql') ORDER BY rolname",
    );
    expect(r.rows).toEqual([
      { rolname: "ofrecord_app", rolsuper: false, rolbypassrls: false },
      { rolname: "ofrecord_sql", rolsuper: false, rolbypassrls: false },
    ]);
  });

  it("lets ofrecord_app execute no definer-rights function but the reviewed records functions", async () => {
    const r = await client.query<{ proname: string; ok: boolean }>(
      "SELECT p.proname, has_function_privilege('ofrecord_app', p.oid, 'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef",
    );
    expect(r.rows.length).toBeGreaterThan(0);
    expect(
      r.rows
        .filter((f) => f.ok)
        .map((f) => f.proname)
        .sort(),
    ).toEqual(Object.keys(reviewedDefiners).sort());
  });

  // A SQL function with a SET clause is planned again on every call; PL/pgSQL plans once per connection.
  it("holds no SQL-language function, so no policy plans a body per call", async () => {
    const r = await client.query<{ proname: string }>(
      "SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang WHERE n.nspname = 'public' AND l.lanname = 'sql'",
    );
    expect(r.rows.map((f) => f.proname)).toEqual([]);
  });

  it.each(tableNames)("grants ofrecord_sql nothing on %s", async (table) => {
    for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
      expect(await privilege(client, "ofrecord_sql", table, priv)).toBe(false);
    }
    for (const priv of ["SELECT", "INSERT", "UPDATE"]) {
      expect(await anyColumn(client, "ofrecord_sql", table, priv)).toBe(false);
    }
  });
});
