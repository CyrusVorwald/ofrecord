import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tableGrants, tableNames } from "./grants.ts";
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

async function column(client: Client, role: string, table: string, col: string, priv: string) {
  const r = await client.query<{ ok: boolean }>(
    "SELECT has_column_privilege($1, $2, $3, $4) AS ok",
    [role, `public.${table}`, col, priv],
  );
  return r.rows[0]?.ok;
}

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

  it("lets ofrecord_app execute no definer-rights function", async () => {
    const r = await client.query<{ proname: string; ok: boolean }>(
      "SELECT p.proname, has_function_privilege('ofrecord_app', p.oid, 'EXECUTE') AS ok FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef",
    );
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.filter((f) => f.ok).map((f) => f.proname)).toEqual([]);
  });

  it.each(tableNames)("grants ofrecord_app exactly the matrix on %s", async (table) => {
    const g = tableGrants[table];
    expect(await privilege(client, "ofrecord_app", table, "SELECT")).toBe(true);
    expect(await privilege(client, "ofrecord_app", table, "INSERT")).toBe(true);
    expect(await privilege(client, "ofrecord_app", table, "DELETE")).toBe(g.delete);
    expect(await privilege(client, "ofrecord_app", table, "UPDATE")).toBe(g.update === true);
    if (g.update === false) {
      expect(await anyColumn(client, "ofrecord_app", table, "UPDATE")).toBe(false);
    } else if (g.update !== true) {
      for (const col of g.update) {
        expect(await column(client, "ofrecord_app", table, col, "UPDATE")).toBe(true);
      }
      expect(await column(client, "ofrecord_app", table, "id", "UPDATE")).toBe(false);
      expect(await column(client, "ofrecord_app", table, "created_at", "UPDATE")).toBe(false);
    }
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
