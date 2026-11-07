import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TableName, tableNames } from "./grants.ts";
import { type Command, eventSubjectRules, grantShape, tablePolicies } from "./policies.ts";
import { connectAndSeed, databaseUrl } from "./testing/connect.ts";
import type { Fixture } from "./testing/fixture.ts";
import { actingAs } from "./testing/session.ts";

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Parent Relationship"?: string;
  "Subplan Name"?: string;
  "Index Name"?: string;
  Output?: string[];
  Filter?: string;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  "Join Filter"?: string;
  "One-Time Filter"?: string;
  Plans?: PlanNode[];
}

const CONDITIONS = [
  "Filter",
  "Index Cond",
  "Recheck Cond",
  "Join Filter",
  "One-Time Filter",
] as const;

function* walk(node: PlanNode): Generator<PlanNode> {
  yield node;
  for (const child of node.Plans ?? []) yield* walk(child);
}

/** The session functions `pattern` matches that the policy text of `commands` calls. */
function sessionCalls(table: TableName, commands: Command[], pattern: RegExp): string[] {
  const policies = tablePolicies(table);
  const text = commands
    .map((c) => `${policies[c]?.using ?? ""} ${policies[c]?.check ?? ""}`)
    .join(" ");
  return [
    ...new Set([...text.matchAll(new RegExp(pattern, "g"))].map((m) => m[1] as string)),
  ].sort();
}

/** A subquery run per row: any SubPlan in a condition that is not hashed. */
const PER_ROW_SUBPLAN = /(?<!hashed )SubPlan \d+/;

/**
 * A function called on a column of the row, which runs once per row; `EXPLAIN VERBOSE` qualifies
 * columns. The arguments before and around the column may hold one level of parentheses.
 */
const perRowCall = (table: string) =>
  new RegExp(`\\b\\w+\\((?:[^()]|\\([^()]*\\))*?\\(?\\b${table}\\.\\w+`);

interface Statement {
  sql: string;
  /** The policies the statement exercises. */
  commands: Command[];
}

/** One statement per policy the role may exercise on the table. */
function statements(table: TableName): Statement[] {
  const shape = grantShape(table);
  const [col] = shape.updateColumns;
  const list: Statement[] = [
    { sql: `SELECT * FROM "${table}"`, commands: ["select"] },
    { sql: `INSERT INTO "${table}" DEFAULT VALUES`, commands: ["insert"] },
  ];
  if (col !== undefined) {
    // Reading the column in SET applies the select policy as well.
    list.push({ sql: `UPDATE "${table}" SET ${col} = ${col}`, commands: ["update", "select"] });
  }
  if (shape.table.includes("DELETE")) {
    list.push({ sql: `DELETE FROM "${table}"`, commands: ["delete"] });
  }
  return list;
}

/**
 * Policies wrap each session function in a scalar subquery so it is evaluated once per statement
 * (docs/tenancy-and-authorization.md). The plan must show each session function the exercised
 * policies call as an InitPlan, never one inside a per-row condition, and no subquery in a
 * condition that runs per row: a membership test must plan as a hashed subplan or a join. A
 * WITH CHECK condition is never printed, so a subplan that reads a column of the row fails too.
 */
describe.skipIf(!databaseUrl())("policies plan as initial subplans", () => {
  let client: Client;
  let fx: Fixture;
  /** The session functions, read from the database so a new one cannot go unchecked. */
  let sessionFunction: RegExp;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
    const names = await client.query<{ proname: string }>(
      "SELECT proname FROM pg_proc WHERE prorettype <> 'trigger'::regtype AND pronamespace = 'public'::regnamespace",
    );
    expect(names.rows.length).toBeGreaterThan(0);
    sessionFunction = new RegExp(`\\b(${names.rows.map((r) => r.proname).join("|")})\\(`);
  });
  afterAll(async () => {
    await client?.end();
  });

  const cases = tableNames.flatMap((table) =>
    statements(table).map((s) => [table, s.sql, s.commands] as const),
  );

  it("tells a function on a row's column from one evaluated once", () => {
    expect("app_holds_permission('project.write'::text, views.project_id)").toMatch(
      perRowCall("views"),
    );
    expect("(views.project_id = ANY ((InitPlan 1).col1))").not.toMatch(perRowCall("views"));
    expect("f(g(x), views.project_id)").toMatch(perRowCall("views"));
    expect("app_holds_permission('a'::text, (views.project_id)::text)").toMatch(
      perRowCall("views"),
    );
  });

  it("tells a per-row subquery from a hashed one", () => {
    expect("(id = ANY (SubPlan 1))").toMatch(PER_ROW_SUBPLAN);
    expect("(created_by_actor_id = app_actor_id()) OR (hashed SubPlan 3)").not.toMatch(
      PER_ROW_SUBPLAN,
    );
    expect("(ANY (files.id = (hashed SubPlan 3).col1))").not.toMatch(PER_ROW_SUBPLAN);
  });

  const planOf = (sql: string) =>
    actingAs(client, fx.A.admin).tx(
      async (c) => {
        const r = await c.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          `EXPLAIN (FORMAT JSON, VERBOSE) ${sql}`,
        );
        return r.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
      },
      { commit: false },
    );

  it("reads the participants with each session function evaluated once, as own_case_ids() does", async () => {
    const plan = await planOf(
      "SELECT p.case_id FROM case_participants p WHERE p.actor_id = (SELECT app_actor_id())",
    );
    const conditions = [...walk(plan)].flatMap((n) => [n.Filter, n["Index Cond"]]).join(" ");
    expect(conditions).not.toMatch(/session_organization_id\(\)|app_actor_id\(\)/);
  });

  /**
   * A policy's plan stays small enough to read and to run on every poll of the change feed (db
   * C-10, T:T-8): a branch repeated per scope repeats its InitPlans and its scans of the tables its
   * subqueries read, so every read, update, and delete is held to flat ceilings.
   */
  const CEILING = { initPlans: 100, scansOfOneRelation: 5 };
  const ceilingCases = cases.filter(([, , commands]) => !commands.includes("insert"));

  it.each(ceilingCases)("%s: %s plans within the ceilings", async (table, sql) => {
    const nodes = [...walk(await planOf(sql))];
    const initPlans = nodes.filter((n) => n["Parent Relationship"] === "InitPlan").length;
    expect(initPlans, `InitPlans on ${table}`).toBeLessThanOrEqual(CEILING.initPlans);
    const scans = new Map<string, number>();
    for (const n of nodes) {
      const relation = n["Relation Name"];
      if (relation) scans.set(relation, (scans.get(relation) ?? 0) + 1);
    }
    const over = [...scans].filter(([, count]) => count > CEILING.scansOfOneRelation);
    expect(
      over,
      `relations scanned more than ${CEILING.scansOfOneRelation} times on ${table}`,
    ).toEqual([]);
  });

  describe("the events read (ADR 0011)", () => {
    /** The kinds read through their subject, each by `event_subject_ids` (sql/session.sql). */
    const subjectKinds = eventSubjectRules.flatMap(([kind, condition]) =>
      condition.includes("event_subject_ids(") ? [kind] : [],
    );
    /** The tables those kinds' subjects are rows of. */
    const subjectTables = [
      "documents",
      "document_versions",
      "records",
      "comments",
      "drafts",
      "meetings",
      "meeting_attendees",
      "exports",
      "import_jobs",
    ];
    const using = tablePolicies("events").select?.using ?? "";

    /**
     * The plan of the events read under `policy`, set in a rolled-back transaction as the table's
     * owner, as `indexesOf` seeds below.
     */
    const planUnder = (policy: string) =>
      actingAs(client, fx.A.admin).tx(
        async (c) => {
          await c.query("SET LOCAL ROLE NONE");
          await c.query(`ALTER POLICY "events_select" ON events USING (${policy})`);
          await c.query("SET LOCAL ROLE ofrecord_app");
          const r = await c.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
            "EXPLAIN (FORMAT JSON, VERBOSE) SELECT * FROM events",
          );
          return [...walk(r.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode)];
        },
        { commit: false },
      );
    const initPlans = (nodes: PlanNode[]) =>
      nodes.filter((n) => n["Parent Relationship"] === "InitPlan").length;

    it("plans in half the InitPlan ceiling, so new kinds have room", async () => {
      expect(initPlans(await planUnder(using))).toBeLessThanOrEqual(CEILING.initPlans / 2);
    });

    it("reads no subject's table itself, so no subject's own policy joins its plan", async () => {
      const relations = (await planUnder(using)).flatMap((n) => n["Relation Name"] ?? []);
      expect(relations.filter((r) => subjectTables.includes(r))).toEqual([]);
    });

    // The kind is added beside the whole policy, not inside its subject part, which counts the same.
    it("costs one InitPlan for one more kind read through its subject", async () => {
      const [rule] = eventSubjectRules.filter(([kind]) => kind === "document");
      const more = `${using} OR (type LIKE 'more.%' AND (${rule?.[1]}))`;
      expect(initPlans(await planUnder(more)) - initPlans(await planUnder(using))).toBe(1);
    });

    it("looks each event's subject up in a hash built once, never an array searched per row", async () => {
      expect(subjectKinds.length).toBeGreaterThan(0);
      const nodes = await planUnder(using);
      const conditions = nodes.flatMap((n) => CONDITIONS.map((key) => n[key] ?? "")).join(" ");
      expect(conditions).not.toMatch(/\bsubject_id = ANY \(/);
      for (const kind of subjectKinds) {
        const sub = nodes.find(
          (n) =>
            n["Parent Relationship"] === "SubPlan" &&
            [...walk(n)].some((m) =>
              (m.Output ?? []).some((o) => o.includes(`event_subject_ids('${kind}'::text)`)),
            ),
        );
        expect(sub?.["Subplan Name"], kind).toBeDefined();
        const name = sub?.["Subplan Name"]?.replace(/^SubPlan /, "");
        expect(conditions, kind).toMatch(new RegExp(`hashed SubPlan ${name}\\b`));
      }
    });
  });

  it.each(cases)("%s: %s", async (table, sql, commands) => {
    const plan = await planOf(sql);
    const nodes = [...walk(plan)];
    const initPlanOutput = nodes
      .filter((n) => n["Parent Relationship"] === "InitPlan")
      .flatMap((n) => n.Output ?? [])
      .join(" ");
    for (const fn of sessionCalls(table, [...commands], sessionFunction)) {
      expect(initPlanOutput, `${fn} as an InitPlan on ${table}`).toContain(`${fn}(`);
    }
    for (const n of nodes) {
      for (const key of CONDITIONS) {
        const text = n[key];
        if (!text) continue;
        expect(text, `${key} on ${table}`).not.toMatch(sessionFunction);
        expect(text, `${key} on ${table}`).not.toMatch(PER_ROW_SUBPLAN);
        expect(text, `${key} on ${table}`).not.toMatch(perRowCall(table));
      }
    }
    const rowColumn = new RegExp(`\\b${table}\\.\\w+`);
    for (const sub of nodes.filter((n) => n["Parent Relationship"] === "SubPlan")) {
      const read = [...walk(sub)].flatMap((n) => CONDITIONS.map((key) => n[key] ?? "")).join(" ");
      expect(read, `${sub["Subplan Name"]} on ${table}`).not.toMatch(rowColumn);
    }
  });
});

/**
 * A Party's Cases (docs/data-model.md, Attribute values) seek the current references to a Record
 * as the role the API connects with, under row-level security: a `uuid` comparison is leakproof,
 * so the record id is the index condition, not a filter after the policy.
 */
describe.skipIf(!databaseUrl())("the current references to a record", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  it("are sought in the reference index", async () => {
    const plan = await actingAs(client, fx.A.admin).tx(
      async (c) => {
        // The fixture's tables are small enough that a sequential scan is cheapest; with it off,
        // the plan names the index that serves the condition.
        await c.query("SET LOCAL enable_seqscan = off");
        const r = await c.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          `EXPLAIN (FORMAT JSON) SELECT v.case_id, v.record_id FROM attribute_values v
            WHERE v.active_until IS NULL AND v.reference_record_id = $1::uuid`,
          [fx.A.partyRecordId],
        );
        return r.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
      },
      { commit: false },
    );
    const nodes = [...walk(plan)];
    const scan = nodes.find(
      (n) => n["Index Name"] === "attribute_values_current_reference_record_idx",
    );
    const indexes = nodes.flatMap((n) => n["Index Name"] ?? []);
    expect(scan, `the plan reads ${indexes.join(", ")}`).toBeDefined();
    expect(scan?.["Index Cond"]).toContain(fx.A.partyRecordId);
    expect(nodes.map((n) => n.Filter ?? "").join(" ")).not.toContain(fx.A.partyRecordId);
  });
});

/**
 * Maintenance purges what has expired or settled by an age column, oldest first, as the worker
 * (`service/src/maintenance.ts`): each statement reads an index on that column (db A-4). Each
 * predicate is the worker's own, the webhook purges' `EXISTS` clauses included (`purgeDeliveryLog`),
 * restated since this package cannot import the service; change both together.
 */
describe.skipIf(!databaseUrl())("the purges by age", () => {
  let client: Client;
  beforeAll(async () => {
    ({ client } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  it.each([
    [
      "magic_links",
      "expires_at < now() - interval '7 days'",
      "expires_at",
      "magic_links_expires_at_idx",
    ],
    [
      "installation_tokens",
      "expires_at < now() - interval '30 days'",
      "expires_at",
      "installation_tokens_expires_at_idx",
    ],
    [
      "webhook_deliveries",
      `updated_at < now() - interval '30 days' AND status <> 'pending'
       AND NOT EXISTS (SELECT 1 FROM webhook_delivery_attempts a WHERE a.delivery_id = webhook_deliveries.id)`,
      "updated_at",
      "webhook_deliveries_settled_idx",
    ],
    [
      "webhook_delivery_attempts",
      `created_at < now() - interval '30 days'
       AND EXISTS (SELECT 1 FROM webhook_deliveries d
                    WHERE d.id = webhook_delivery_attempts.delivery_id AND d.status <> 'pending')`,
      "created_at",
      "webhook_delivery_attempts_created_at_idx",
    ],
  ])("purges %s through its age index", async (table, where, age, index) => {
    const plan = await actingAs(client, { worker: true }).tx(
      async (c) => {
        await c.query("SET LOCAL enable_seqscan = off");
        const r = await c.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          `EXPLAIN (FORMAT JSON) SELECT id FROM ${table} WHERE ${where} ORDER BY ${age} LIMIT 500`,
        );
        return r.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
      },
      { commit: false },
    );
    const indexes = [...walk(plan)].flatMap((n) => n["Index Name"] ?? []);
    expect(indexes, `the plan reads ${indexes.join(", ")}`).toContain(index);
  });
});

/**
 * Reads whose plan an index of their own serves: the Organization's sign-ins of the last 30 days
 * (`organization/sign-in.ts`, runtime R2-16), as its System Actor counts them, and the history
 * entries that changed a case's Requirements (`cases/history-names.ts`, runtime R2-17).
 */
describe.skipIf(!databaseUrl())("reads with an index of their own", () => {
  let client: Client;
  let fx: Fixture;
  beforeAll(async () => {
    ({ client, fixture: fx } = await connectAndSeed());
  });
  afterAll(async () => {
    await client?.end();
  });

  /**
   * The indexes the plan of `query` reads as `session`, with `seed` run first in the same
   * transaction and its table analyzed, all rolled back, so the plan is a busy Organization's.
   */
  const indexesOf = (
    session: Parameters<typeof actingAs>[1],
    query: string,
    values: unknown[],
    seed?: { table: string; sql: string; values: unknown[] },
  ) =>
    actingAs(client, session).tx(
      async (c) => {
        if (seed) {
          await c.query(seed.sql, seed.values);
          // As the table's owner, so the planner has the seeded rows' statistics; rolled back too.
          await c.query("SET LOCAL ROLE NONE");
          await c.query(`ANALYZE ${seed.table}`);
          await c.query("SET LOCAL ROLE ofrecord_app");
        }
        await c.query("SET LOCAL enable_seqscan = off");
        const r = await c.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
          `EXPLAIN (FORMAT JSON) ${query}`,
          values,
        );
        const plan = r.rows[0]?.["QUERY PLAN"][0]?.Plan as PlanNode;
        return [...walk(plan)].flatMap((n) => n["Index Name"] ?? []);
      },
      { commit: false },
    );

  it("counts an Organization's sign-ins through their own index (runtime R2-16)", async () => {
    const indexes = await indexesOf(
      fx.A.system,
      `SELECT detail->'methods' AS methods, detail->>'context_class' AS context_class, count(*)::int AS n
         FROM audit_events
        WHERE organization_id = $1 AND kind = 'sign_in.succeeded' AND occurred_at >= now() - interval '30 days'
        GROUP BY 1, 2`,
      [fx.A.id],
      {
        table: "audit_events",
        // Members' sign-ins over a year, so the Organization's last 30 days are a few of them.
        sql: `INSERT INTO audit_events (id, organization_id, kind, actor_id, channel, detail, occurred_at, created_by_actor_id)
              SELECT gen_random_uuid(), $1, 'sign_in.succeeded', $2, 'web', '{}', now() - make_interval(hours => g), $3
                FROM generate_series(1, 8760) g`,
        values: [fx.A.id, fx.A.adminActorId, fx.A.systemActorId],
      },
    );
    expect(indexes).toContain("audit_events_organization_sign_ins_idx");
  });

  it("reads the entries that changed a case's Requirements through their own index (runtime R2-17)", async () => {
    const project = fx.A.projects[0];
    const indexes = await indexesOf(
      fx.A.admin,
      `SELECT detail->'changes' AS changes FROM case_history
        WHERE case_id = $1 AND sequence <= $2 AND jsonb_array_length(detail->'changes') > 0
        ORDER BY sequence`,
      [project?.caseId, 1000],
    );
    expect(indexes).toContain("case_history_changes_idx");
  });

  it.each([
    ["the Project's", "project_id = $2"],
    ["the Organization's own", "project_id IS NULL"],
  ])(
    "finds the newest of %s events through the Project index (insights, events index)",
    async (_w, which) => {
      const [project, other] = fx.B.projects;
      const indexes = await indexesOf(
        fx.B.system,
        `SELECT max(sequence) FROM events WHERE organization_id = $1 AND ${which}`,
        which.includes("$2") ? [fx.B.id, project?.id] : [fx.B.id],
        {
          table: "events",
          // A busy Organization: another Project's events, newer than any of this one's.
          sql: `INSERT INTO events (id, organization_id, project_id, type, subject_id, payload, occurred_at, created_by_actor_id)
              SELECT gen_random_uuid(), $1, $2, 'record.updated', gen_random_uuid(), '{}', now(), $3
                FROM generate_series(1, 20000)`,
          values: [fx.B.id, other?.id, fx.B.systemActorId],
        },
      );
      expect(indexes).toContain("events_organization_id_project_id_sequence_idx");
    },
  );
});
