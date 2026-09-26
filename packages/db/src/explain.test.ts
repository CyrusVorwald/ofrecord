import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { policyFunctions, tableGrants, tableNames } from "./grants.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { withRole } from "./testing/session.ts";

interface PlanNode {
  "Node Type": string;
  "Parent Relationship"?: string;
  Output?: string[];
  Filter?: string;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  "Join Filter"?: string;
  "One-Time Filter"?: string;
  Plans?: PlanNode[];
}

function* walk(node: PlanNode): Generator<PlanNode> {
  yield node;
  for (const child of node.Plans ?? []) yield* walk(child);
}

/**
 * Policies wrap each set function in a scalar subquery so it is evaluated once per statement
 * (docs/tenancy-and-authorization.md). The plan must show each function as an InitPlan and never
 * inside a per-row condition.
 */
describe.skipIf(!databaseUrl())("policies plan as initial subplans", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client.end();
  });

  /** One statement per policy the role may exercise on the table. */
  function statements(table: (typeof tableNames)[number]): string[] {
    const g = tableGrants[table];
    const list = [`SELECT * FROM "${table}"`];
    if (g.update === true) list.push(`UPDATE "${table}" SET updated_at = now()`);
    else if (g.update !== false) {
      const col = g.update[0];
      list.push(`UPDATE "${table}" SET ${col} = ${col}`);
    }
    if (g.delete) list.push(`DELETE FROM "${table}"`);
    return list;
  }

  const cases = tableNames.flatMap((table) =>
    statements(table).map((sql) => [table, sql] as const),
  );

  it.each(cases)("%s: %s", async (table, sql) => {
    const plan = await withRole(
      client,
      "ofrecord_app",
      { actorId: fx.A.adminActorId, organizationId: fx.A.id },
      async (c) => {
        const r = await c.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          `EXPLAIN (FORMAT JSON, VERBOSE) ${sql}`,
        );
        return r.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
      },
      { commit: false },
    );
    const nodes = [...walk(plan)];
    const initPlanOutput = nodes
      .filter((n) => n["Parent Relationship"] === "InitPlan")
      .flatMap((n) => n.Output ?? [])
      .join(" ");
    // Reads use the set functions; updates on Organization-scoped tables key on the home Organization
    // alone; deletes key on the worker or on completed rows and call no set function.
    const expected = sql.startsWith("SELECT")
      ? policyFunctions[tableGrants[table].policy]
      : sql.startsWith("DELETE")
        ? []
        : policyFunctions[tableGrants[table].policy].filter((f) => f === "visible_project_ids");
    for (const fn of expected) {
      expect(initPlanOutput, `${fn} as an InitPlan on ${table}`).toContain(`${fn}()`);
    }
    for (const n of nodes) {
      for (const key of [
        "Filter",
        "Index Cond",
        "Recheck Cond",
        "Join Filter",
        "One-Time Filter",
      ] as const) {
        const text = n[key];
        if (text) expect(text, `${key} on ${table}`).not.toMatch(/visible_/);
      }
    }
  });
});
