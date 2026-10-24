import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, untilWaiting } from "../testing/harness.ts";

/**
 * Asking for an organization export (runtime audit R2-10): the request recorded a package, its job
 * and each of its cases one statement at a time, about 102,000 round trips in one transaction for
 * 100,000 cases. Its statements are counted here as Django's assertNumQueries counts them.
 */
describe.skipIf(!hasDatabase())("asking for an organization export", () => {
  let h: Harness;
  let counting = false;
  let statements = 0;
  const watched = new WeakSet<object>();

  beforeAll(async () => {
    h = await createHarness();
    await h.installPurchaseRequest();
    await h.startPurchase({ amount: "300", vendor: "Northwind Traders" });
    await h.startPurchase({ amount: "900", vendor: "Contoso" });
    h.db.$client.on("acquire", (client) => {
      if (watched.has(client)) return;
      watched.add(client);
      const query = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as { query: unknown }).query = (...args: unknown[]) => {
        if (counting) statements += 1;
        return query(...args);
      };
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  /** The statements one request runs, the export it made ended so the next may be asked. */
  const statementsOfOne = async () => {
    statements = 0;
    counting = true;
    let id: string;
    try {
      id = (await h.run<{ id: string }>("export-organization", "admin", {})).id;
    } finally {
      counting = false;
    }
    await h.sql("system", (tx) =>
      tx.execute(
        sql`UPDATE exports SET status = 'failed', failure_reason = 'Counted.' WHERE id = ${id}`,
      ),
    );
    return statements;
  };

  const packagesOf = (exportId: string) =>
    h.sql("admin", (tx) =>
      rows<{ cases: number }>(
        tx,
        sql`SELECT CASE WHEN a.case_id IS NOT NULL THEN 1
                     ELSE (SELECT count(*)::int FROM audit_package_cases n WHERE n.audit_package_id = a.id) END AS cases
              FROM audit_packages a WHERE a.export_id = ${exportId} ORDER BY a.id`,
      ),
    );

  it("runs as many statements for 201 cases as for 2", async () => {
    const two = await statementsOfOne();
    await h.sql("admin", async (tx) => {
      // Every column but the generated ones, copied from a case with new ids and numbers.
      const columns = (
        await rows<{ column_name: string }>(
          tx,
          sql`SELECT column_name FROM information_schema.columns
               WHERE table_name = 'cases' AND is_generated = 'NEVER' ORDER BY ordinal_position`,
        )
      ).map((c) => `"${c.column_name}"`);
      const list = sql.raw(columns.join(", "));
      const from = sql.raw(columns.map((c) => `r.${c}`).join(", "));
      await tx.execute(
        sql`INSERT INTO cases (${list}) SELECT ${from}
              FROM (SELECT * FROM cases ORDER BY number LIMIT 1) c, generate_series(1, 199) g,
                   jsonb_populate_record(NULL::cases, to_jsonb(c) || jsonb_build_object('id', gen_random_uuid(), 'number', 1000 + g)) r`,
      );
    });
    expect(await statementsOfOne()).toBe(two);
  });

  it("makes packages of 100, 100 and 1 in number order, the last naming its one case", async () => {
    const asked = await h.run<{ id: string }>("export-organization", "admin", {});
    expect((await packagesOf(asked.id)).map((p) => p.cases).sort((a, b) => b - a)).toEqual([
      100, 100, 1,
    ]);
    const [order] = await h.sql("admin", (tx) =>
      rows<{ ok: boolean }>(
        tx,
        sql`SELECT bool_and(c.number > prev) AS ok FROM (
              SELECT c.number, lag(c.number, 1, -1) OVER (ORDER BY a.id, n.position) AS prev
                FROM audit_package_cases n JOIN audit_packages a ON a.id = n.audit_package_id
                JOIN cases c ON c.id = n.case_id WHERE a.export_id = ${asked.id}) c`,
      ),
    );
    expect(order?.ok).toBe(true);
    const [jobs] = await h.sql("admin", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM jobs WHERE kind = 'generate-audit-package'
             AND payload->>'audit_package_id' IN (SELECT id::text FROM audit_packages WHERE export_id = ${asked.id})`,
      ),
    );
    expect(jobs?.n).toBe(3);
  });
  it("holds every case a start commits while the request waits for the project", async () => {
    // A start that has numbered its case holds the project row; the request waits for it, then
    // must count the case it committed, or that case is in no package.
    await h.sql("system", (tx) =>
      tx.execute(sql`UPDATE exports SET status = 'failed', failure_reason = 'Counted.'
                      WHERE status IN ('queued', 'building')`),
    );
    const columns = await h.sql("admin", async (tx) =>
      (
        await rows<{ column_name: string }>(
          tx,
          sql`SELECT column_name FROM information_schema.columns
               WHERE table_name = 'cases' AND is_generated = 'NEVER' ORDER BY ordinal_position`,
        )
      ).map((c) => `"${c.column_name}"`),
    );
    const locked = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    const starting = h.sql("admin", async (tx) => {
      await tx.execute(
        sql`UPDATE projects SET next_case_number = next_case_number + 1 WHERE id = ${h.organization.projectId}`,
      );
      await tx.execute(
        sql`INSERT INTO cases (${sql.raw(columns.join(", "))})
            SELECT ${sql.raw(columns.map((c) => `r.${c}`).join(", "))}
              FROM (SELECT * FROM cases ORDER BY number LIMIT 1) c,
                   jsonb_populate_record(NULL::cases, to_jsonb(c) || jsonb_build_object('id', gen_random_uuid(), 'number', 5000)) r`,
      );
      locked.resolve();
      await held.promise;
    });
    await locked.promise;
    const asking = h.run<{ id: string }>("export-organization", "admin", {});
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, 1);
    held.resolve();
    await starting;
    const asked = await asking;
    const [all] = await h.sql("admin", (tx) =>
      rows<{ cases: number; packaged: number }>(
        tx,
        sql`SELECT (SELECT count(*)::int FROM cases) AS cases,
                   (SELECT count(*)::int FROM audit_package_cases n JOIN audit_packages a ON a.id = n.audit_package_id
                     WHERE a.export_id = ${asked.id})
                   + (SELECT count(*)::int FROM audit_packages WHERE export_id = ${asked.id} AND case_id IS NOT NULL) AS packaged`,
      ),
    );
    expect(all?.packaged).toBe(all?.cases);
  });
});
