import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import {
  grantShape,
  hasUpdatedAt,
  ownerScopes,
  policyCommands,
  policyExtras,
  renderPolicy,
  tablePolicies,
} from "./policies.ts";
import { connectOwner, databaseUrl } from "./testing/connect.ts";

interface PolicyRow {
  policyname: string;
  cmd: string;
  permissive: string;
  roles: string[];
  qual: string | null;
  with_check: string | null;
}

/**
 * The database equals the rendering in policies.ts: every migration, hand-written or pasted, is
 * compared through Postgres's own deparse, so spacing and parentheses never matter.
 */
describe.skipIf(!databaseUrl())("policies and grants as rendered", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connectOwner();
  });
  afterAll(async () => {
    await client.end();
  });

  const policies = async (table: string, prefix?: string) =>
    (
      await client.query<PolicyRow>(
        `SELECT policyname, cmd, permissive, roles::text[] AS roles, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1${prefix === undefined ? "" : " AND policyname LIKE $2"} ORDER BY policyname`,
        prefix === undefined ? [table] : [table, `${prefix}%`],
      )
    ).rows;

  /**
   * How every policy on the table, whatever its name, differs from one permissive policy for
   * everyone per rendered command, named `{table}_{command}`. An extra permissive policy widens
   * access, so any policy the rendering does not name is a difference.
   */
  async function policyMismatches(table: TableName): Promise<string[]> {
    const found = await policies(table);
    const expected = policyCommands(table).map((c) => `${table}_${c}`);
    const out: string[] = [];
    for (const p of found) {
      if (!expected.includes(p.policyname)) out.push(`${p.policyname} is not rendered`);
      else if (p.cmd !== p.policyname.slice(table.length + 1).toUpperCase())
        out.push(`${p.policyname} is for ${p.cmd}`);
      if (p.permissive !== "PERMISSIVE") out.push(`${p.policyname} is ${p.permissive}`);
      if (p.roles.join() !== "public") out.push(`${p.policyname} is for ${p.roles.join()}`);
    }
    for (const name of expected) {
      if (!found.some((p) => p.policyname === name)) out.push(`${name} is missing`);
    }
    return out;
  }

  it.each(tableNames)(
    "%s carries exactly one permissive policy per rendered command",
    async (table) => {
      expect(await policyMismatches(table)).toEqual([]);
    },
  );

  it("notices a stray policy under any name", async () => {
    await client.query("BEGIN");
    try {
      await client.query('CREATE POLICY allow_all ON "cases" USING (true)');
      expect(await policyMismatches("cases")).toEqual(["allow_all is not rendered"]);
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it.each(Object.keys(policyExtras) as TableName[])(
    "%s overrides only commands it carries a policy for",
    (table) => {
      const commands = policyCommands(table);
      for (const command of Object.keys(policyExtras[table] ?? {})) {
        expect(commands, `${table} ${command}`).toContain(command);
      }
    },
  );

  it.each(tableNames)("%s policies deparse as rendered", async (table) => {
    await client.query("BEGIN");
    try {
      for (const [command, spec] of Object.entries(tablePolicies(table))) {
        await client.query(
          renderPolicy(table, `render_probe_${command}`, command as never, spec).replace(/;$/, ""),
        );
      }
      const probes = await policies(table, "render_probe_");
      const actual = (await policies(table)).filter(
        (p) => !p.policyname.startsWith("render_probe_"),
      );
      expect(probes).toHaveLength(actual.length);
      for (const probe of probes) {
        const command = probe.policyname.slice("render_probe_".length);
        const real = actual.find((p) => p.policyname === `${table}_${command}`);
        expect(real, `${table}_${command}`).toBeDefined();
        expect(real?.qual, `${table}_${command} USING`).toBe(probe.qual);
        expect(real?.with_check, `${table}_${command} WITH CHECK`).toBe(probe.with_check);
      }
    } finally {
      await client.query("ROLLBACK");
    }
  });

  it.each(tableNames)("%s grants ofrecord_app exactly its shape", async (table) => {
    const shape = grantShape(table);
    const onTable = await client.query<{ privilege_type: string }>(
      "SELECT x.privilege_type FROM pg_class c, aclexplode(c.relacl) x WHERE c.oid = ('public.' || $1)::regclass AND x.grantee = 'ofrecord_app'::regrole",
      [table],
    );
    expect(onTable.rows.map((r) => r.privilege_type).sort()).toEqual([...shape.table].sort());
    const onColumns = await client.query<{ attname: string; privilege_type: string }>(
      "SELECT a.attname, x.privilege_type FROM pg_attribute a, aclexplode(a.attacl) x WHERE a.attrelid = ('public.' || $1)::regclass AND x.grantee = 'ofrecord_app'::regrole",
      [table],
    );
    expect(onColumns.rows.every((r) => r.privilege_type === "UPDATE")).toBe(true);
    expect(onColumns.rows.map((r) => r.attname).sort()).toEqual([...shape.updateColumns].sort());
  });

  it("carries an owner-scope trigger exactly where rendered, with the rendered arguments", async () => {
    const r = await client.query<{ table: string; tgname: string; tgargs: Buffer }>(
      `SELECT c.relname AS table, t.tgname, t.tgargs FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
          AND t.tgfoid = 'public.enforce_owner_scope'::regproc`,
    );
    const actual = Object.fromEntries(
      r.rows.map((row) => {
        const args = row.tgargs.toString("utf8").split("\0").slice(0, -1);
        expect(row.tgname).toBe(`${row.table}_owner_scope`);
        return [row.table, args];
      }),
    );
    const expected = Object.fromEntries(
      Object.entries(ownerScopes).map(([table, triples]) => [table, (triples ?? []).flat()]),
    );
    expect(actual).toEqual(expected);
  });

  it("maintains updated_at by trigger on every table that has the column", async () => {
    const r = await client.query<{ tgname: string }>(
      `SELECT t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgfoid = 'public.set_updated_at'::regproc`,
    );
    expect(r.rows.map((x) => x.tgname).sort()).toEqual(
      tableNames
        .filter(hasUpdatedAt)
        .map((t) => `${t}_set_updated_at`)
        .sort(),
    );
  });
});
