import { allOf, type QueryField, type QueryFilter } from "@ofrecord/schemas/query";
import { filterRefusal } from "@ofrecord/schemas/query-check";
import { type MatchContext, matches, type QueryRow } from "@ofrecord/schemas/query-match";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isServiceError } from "../errors.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import { setDecimalPlaces } from "../testing/decimal-places.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { queryCatalog, queryWhere } from "./index.ts";
import { filterSentence } from "./words.ts";

/**
 * The case query (docs/api-surface.md, The case query): Attribute filters on `list-cases`, as of an
 * instant, with a coverage note; refusals with a sentence at their path; the same rows the pure
 * evaluation chooses on random trees; and the Requirement and Decision subjects V2 reads.
 */

type Listed = {
  items: {
    id: string;
    number: number;
    final_state: string | null;
  }[];
  column_values?: Record<string, Record<string, string>> | null;
  total: number | null;
  coverage: { counted: number; as_of: string | null; time_zone: string; note: string } | null;
};

describe.skipIf(!hasDatabase())("the case query", () => {
  let h: Harness;
  let projectId: string;
  const ids = new Map<string, { id: string; record_id: string }>();
  let attribute: Record<"amount" | "vendor" | "urgent" | "category", string>;
  let options: Record<string, string>;
  /** Before the first case started. */
  let began: Date;

  const list = (input: Record<string, unknown>, by: "admin" | "requester" = "admin") =>
    h.run<Listed>("list-cases", by, { project_id: projectId, limit: 200, ...input });
  const numbers = async (input: Record<string, unknown>) =>
    (await list(input)).items.map((c) => c.number).sort((a, b) => a - b);

  beforeAll(async () => {
    h = await createHarness();
    projectId = (await h.installPurchaseRequest()).projectId;
    began = h.clock.now();
    const found = await h.sql("admin", (tx) =>
      rows<{ id: string; slug: string; config: { options?: { id: string; label: string }[] } }>(
        tx,
        sql`SELECT a.id, a.slug, a.config FROM attributes a JOIN objects o ON o.id = a.object_id WHERE o.slug = 'purchase-request' AND o.project_id = ${projectId}`,
      ),
    );
    attribute = Object.fromEntries(found.map((a) => [a.slug, a.id])) as typeof attribute;
    options = Object.fromEntries(
      (found.find((a) => a.slug === "category")?.config.options ?? []).map((o) => [o.label, o.id]),
    );
    const seeds: [string, string, boolean | null, string | null][] = [
      ["500", "Acme Ltd", true, "Equipment"],
      ["30000", "Bolt", false, "Services"],
      ["12500.50", "acme supplies", null, "Software"],
      ["0", "Crane", true, null],
      ["99999", "Delta", null, "Equipment"],
      ["7000", "Echo", false, "Services"],
    ];
    for (const [amount, vendor, urgent, category] of seeds) {
      const started = await h.startPurchase({ amount, vendor });
      const c = started.case as { id: string; record_id: string };
      ids.set(vendor, c);
      const values: Record<string, unknown> = {};
      if (urgent !== null) values.urgent = urgent;
      if (category !== null) values.category = { option_id: options[category] };
      if (Object.keys(values).length)
        await h.run("update-record", "requester", { record_id: c.record_id, values });
    }
  });
  afterAll(async () => {
    await h?.close();
  });

  it("filters list-cases by an Attribute of each kind, by id or by slug", async () => {
    const byId = await numbers({
      filter: { field: `attribute:${attribute.amount}`, op: "more_than", value: 10000 },
    });
    expect(byId).toHaveLength(3);
    expect(
      await numbers({ filter: { field: "attribute:amount", op: "more_than", value: 10000 } }),
    ).toEqual(byId);
    const acme = await list({
      filter: { field: "attribute:vendor", op: "contains", value: "ACME" },
    });
    expect(acme.items.map((c) => c.id).sort()).toEqual(
      [ids.get("Acme Ltd")?.id, ids.get("acme supplies")?.id].sort(),
    );
    expect(
      await numbers({ filter: { field: "attribute:urgent", op: "is", value: true } }),
    ).toHaveLength(2);
    expect(
      await numbers({
        filter: { field: "attribute:category", op: "any_of", value: [options.Equipment] },
      }),
    ).toHaveLength(2);
    expect(await numbers({ filter: { field: "attribute:category", op: "is_empty" } })).toHaveLength(
      1,
    );
  });

  it("takes the tree as the JSON text a query string carries, joined with AND to the flat filters", async () => {
    const tree = JSON.stringify({ field: "attribute:amount", op: "less_than", value: 1000 });
    expect(await numbers({ filter: tree })).toHaveLength(2);
    expect(await numbers({ filter: tree, final_state: "rejected" })).toEqual([]);
  });

  it("refuses an illegal filter with one sentence at its path", async () => {
    const refused = (filter: unknown) =>
      list({ filter }).then(
        () => null,
        (e: unknown) =>
          isServiceError(e, "invalid") ? { message: e.message, issues: e.details.issues } : e,
      );
    // The sentences are the shared filter check's, which its own test pins; here, the check's
    // answer for the fields written by hand (the template's currency Amount, and the case list's
    // Delivery failed, known only now), at its path.
    const fields: Record<string, QueryField> = {
      "attribute:amount": { key: "attribute:amount", name: "Amount", kind: "number", many: false },
      delivery_failed: {
        key: "delivery_failed",
        name: "Delivery failed",
        kind: "yes_no",
        many: false,
        operators: ["is"],
        now_only: true,
      },
    };
    const owner = (filter: QueryFilter, asOf: boolean) =>
      filterRefusal(filter, { subject: "cases", fieldOf: (_, key) => fields[key], asOf })?.message;
    const contains = owner({ field: "attribute:amount", op: "contains", value: "1" }, false);
    expect(contains).toBeDefined();
    expect(await refused({ field: "attribute:amount", op: "contains", value: "1" })).toEqual({
      message: contains,
      issues: [{ path: ["filter"], message: contains }],
    });
    expect(
      await refused({
        and: [
          { field: "overdue", op: "is", value: true },
          { field: "attribute:budget_code", op: "is_empty" },
        ],
      }),
    ).toMatchObject({
      issues: [{ path: ["filter", "and", 1] }],
    });
    const nowOnly = owner({ field: "delivery_failed", op: "is", value: true }, true);
    expect(nowOnly).toBeDefined();
    expect(
      await list({ delivery_failed: true, as_of: new Date().toISOString() }).catch(
        (e: Error) => e.message,
      ),
    ).toBe(nowOnly);
  });

  it("reads the list as of an instant: values, state, and the Cases that existed then, with its coverage", async () => {
    const before = h.clock.now();
    h.clock.advance(60_000);
    const echo = ids.get("Echo") as { id: string; record_id: string };
    await h.run("update-record", "requester", {
      record_id: echo.record_id,
      values: { vendor: "Foxtrot" },
    });
    const late = await h.startPurchase({ amount: "1", vendor: "Late" });
    h.clock.advance(60_000);
    const asOf = before.toISOString();
    const echoNow = { field: "attribute:vendor", op: "contains", value: "Echo" };
    expect(await numbers({ filter: echoNow })).toEqual([]);
    const then = await list({
      filter: echoNow,
      as_of: asOf,
      columns: [`attribute:${attribute.vendor}`],
    });
    expect(then.items.map((c) => c.id)).toEqual([echo.id]);
    expect(then.column_values).toEqual({
      [echo.id]: { [`attribute:${attribute.vendor}`]: "Echo" },
    });
    const all = await list({ as_of: asOf });
    // A requirement past due now was not yet, as of an instant before its due time.
    const overdueThen = (
      all.items as unknown as {
        summary: { open_requirements: { due_at: string | null; overdue: boolean }[] };
      }[]
    )
      .flatMap((c) => c.summary.open_requirements)
      .filter((r) => r.overdue);
    expect(overdueThen.every((r) => r.due_at !== null && r.due_at < asOf)).toBe(true);
    expect(all.items.map((c) => c.id)).not.toContain(late.case.id);
    expect(all.coverage).toEqual({
      counted: all.total,
      as_of: before.toISOString(),
      time_zone: "UTC",
      note: `Counted over ${all.total} cases you can read now, as of ${formatted(before)}.`,
    });
    expect((await list({})).coverage?.note).toMatch(/^Counted over \d+ cases you can read now\.$/);
  });

  it("counts each value of a field over the list's other filters, as the filter would choose, among the cases the reader can read", async () => {
    type Counted = {
      field: string;
      items: { value: string; count: number }[];
      empty: number | null;
      coverage: { counted: number };
    };
    const count = (input: Record<string, unknown>, by: "admin" | "requester" = "admin") =>
      h.run<Counted>("count-case-values", by, { project_id: projectId, ...input });
    const ofCategory = Object.values(options);
    const counted = await count({ field: "attribute:category", values: ofCategory });
    expect(counted.field).toBe(`attribute:${attribute.category}`);
    for (const { value, count: n } of counted.items) {
      const listed = await numbers({
        filter: { field: "attribute:category", op: "any_of", value: [value] },
      });
      expect(n).toBe(listed.length);
    }
    expect(counted.empty).toBe(
      (await numbers({ filter: { field: "attribute:category", op: "is_empty" } })).length,
    );
    expect(counted.coverage.counted).toBe((await list({})).total);
    // Over the list's other filters.
    const big: QueryFilter = { field: "attribute:amount", op: "more_than", value: 10000 };
    const narrowed = await count({
      field: "attribute:urgent",
      values: ["true", "false"],
      filter: big,
    });
    expect(narrowed.items).toEqual([
      {
        value: "true",
        count: (
          await numbers({
            filter: allOf(big, { field: "attribute:urgent", op: "is", value: true }),
          })
        ).length,
      },
      {
        value: "false",
        count: (
          await numbers({
            filter: allOf(big, { field: "attribute:urgent", op: "is", value: false }),
          })
        ).length,
      },
    ]);
    expect(narrowed.coverage.counted).toBe(3);
    // A reader counts only what they can read.
    const theirs = await count({ field: "state", values: ["active"] }, "requester");
    expect(theirs.coverage.counted).toBe((await list({}, "requester")).total);
    // A Case always has a state.
    expect(theirs.empty).toBe(0);
    // As of an instant before any case started, nothing is counted.
    const before = await count({
      field: "state",
      values: ["active"],
      as_of: new Date(began.getTime() - 60_000).toISOString(),
    });
    expect(before.items).toEqual([{ value: "active", count: 0 }]);
    await expect(count({ field: "attribute:amount", values: ["1"] })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Amount has no list of values to count.",
    );
    await expect(count({ field: "overdue", values: ["maybe"] })).rejects.toSatisfy(
      (e) => isServiceError(e, "invalid") && e.message === "Overdue is counted as true or false.",
    );
  });

  it("chooses the rows the pure evaluation chooses, on random trees", async () => {
    // Relative dates count in the Organization calendar's zone, far from UTC here.
    const timeZone = "Pacific/Kiritimati";
    await h.run("update-organization-settings", "admin", {
      calendar: {
        time_zone: timeZone,
        working_days: [1, 2, 3, 4, 5],
        holidays: "none",
        closed_days: [],
      },
    });
    const catalog = await h.sql("admin", (tx) =>
      queryCatalog({ tx } as unknown as OperationContext, { projectId }),
    );
    const listed = await list({ columns: [] });
    const values = await h.sql("admin", (tx) =>
      rows<{ case_id: string; slug: string; value: unknown }>(
        tx,
        sql`SELECT c.id AS case_id, a.slug, v.value FROM cases c JOIN attribute_values v ON v.record_id = c.record_id AND v.active_until IS NULL
              JOIN attributes a ON a.id = v.attribute_id WHERE c.project_id = ${projectId}`,
      ),
    );
    const rowOf = (c: Listed["items"][number]): QueryRow => {
      const held = (slug: string) =>
        values.filter((v) => v.case_id === c.id && v.slug === slug).map((v) => v.value);
      return {
        number: [c.number],
        started: [(c as unknown as { started_at: string }).started_at],
        state: [c.final_state ?? "active"],
        [`attribute:${attribute.amount}`]: held("amount").map((v) =>
          Number((v as { amount: string }).amount),
        ),
        [`attribute:${attribute.vendor}`]: held("vendor") as string[],
        [`attribute:${attribute.urgent}`]: held("urgent") as boolean[],
        [`attribute:${attribute.category}`]: held("category").map(
          (v) => (v as { option_id: string }).option_id,
        ),
      };
    };
    const ctx: MatchContext = {
      subject: "cases",
      fieldOf: (s, key) => {
        const f = catalog.fieldOf(s, key);
        return f === "ambiguous" ? undefined : f;
      },
      me: h.people.admin.id,
      at: h.clock.now(),
      timeZone,
    };
    const a = attribute;
    const condition: fc.Arbitrary<QueryFilter> = fc.oneof(
      fc.record({
        field: fc.constant(`attribute:${a.amount}`),
        op: fc.constantFrom("is", "is_not", "less_than", "more_than"),
        value: fc.constantFrom(0, 500, 7000, 12500.5, 30000),
      }),
      fc.record({
        field: fc.constant(`attribute:${a.amount}`),
        op: fc.constant("between"),
        value: fc.constant([500, 12500.5]),
      }),
      fc.record({
        field: fc.constant(`attribute:${a.vendor}`),
        op: fc.constantFrom("contains", "not_contains"),
        value: fc.constantFrom("acme", "O", "zz"),
      }),
      fc.record({
        field: fc.constant(`attribute:${a.urgent}`),
        op: fc.constant("is"),
        value: fc.boolean(),
      }),
      fc.record({
        field: fc.constant(`attribute:${a.urgent}`),
        op: fc.constantFrom("is_empty", "is_not_empty"),
      }),
      fc.record({
        field: fc.constant(`attribute:${a.category}`),
        op: fc.constantFrom("any_of", "none_of"),
        value: fc.subarray(Object.values(options), { minLength: 1 }),
      }),
      fc.record({
        field: fc.constant("number"),
        op: fc.constantFrom("less_than", "more_than"),
        value: fc.integer({ min: 0, max: 8 }),
      }),
      fc.record({
        field: fc.constant("state"),
        op: fc.constantFrom("any_of", "none_of"),
        value: fc.constant(["active"]),
      }),
      fc.record({
        field: fc.constant("started"),
        op: fc.constantFrom("before", "after"),
        value: fc.constantFrom("-P1D", "P0D", "P1D", h.clock.now().toISOString()),
      }),
      fc.record({
        field: fc.constant("started"),
        op: fc.constant("between"),
        value: fc.constantFrom(["-P1W", "P0D"], ["P0D", "P0D"], ["-P1M", "-P1D"]),
      }),
    ) as fc.Arbitrary<QueryFilter>;
    const tree = fc.letrec<{ t: QueryFilter }>((tie) => ({
      t: fc.oneof(
        { depthSize: "small", maxDepth: 3 },
        condition,
        fc.record({ and: fc.array(tie("t"), { maxLength: 3 }) }),
        fc.record({ or: fc.array(tie("t"), { maxLength: 3 }) }),
        fc.record({ not: tie("t") }),
      ),
    })).t;
    await fc.assert(
      fc.asyncProperty(tree, async (filter) => {
        const expected = listed.items
          .filter((c) => matches(filter, rowOf(c), ctx))
          .map((c) => c.id)
          .sort();
        const got = (await list({ filter })).items.map((c) => c.id).sort();
        expect(got).toEqual(expected);
      }),
      { numRuns: 60 },
    );
  });

  it("orders by an amount, due soonest, or waiting longest, each Case with none last, the same across pages", async () => {
    const pages = async (input: Record<string, unknown>) => {
      const seen: Listed["items"] = [];
      let cursor: string | undefined;
      do {
        const page = await h.run<Listed & { next_cursor: string | null }>("list-cases", "admin", {
          project_id: projectId,
          limit: 2,
          ...input,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(...page.items);
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      return seen;
    };
    for (const direction of ["asc", "desc"] as const) {
      const byAmount = await pages({
        sort: "attribute",
        sort_attribute: `attribute:${attribute.amount}`,
        direction,
      });
      const whole = (
        await list({
          sort: "attribute",
          sort_attribute: `attribute:${attribute.amount}`,
          direction,
        })
      ).items;
      expect(byAmount.map((c) => c.id)).toEqual(whole.map((c) => c.id));
      const amounts = await h.sql("admin", (tx) =>
        rows<{ id: string; amount: string }>(
          tx,
          sql`SELECT c.id, v.value->>'amount' AS amount FROM cases c JOIN attribute_values v ON v.record_id = c.record_id AND v.active_until IS NULL AND v.attribute_id = ${attribute.amount}::uuid WHERE c.project_id = ${projectId}`,
        ),
      );
      const shown = byAmount.map((c) => Number(amounts.find((a) => a.id === c.id)?.amount));
      const sorted = [...shown].sort((a, b) => (direction === "asc" ? a - b : b - a));
      expect(shown).toEqual(sorted);
    }
    const due = await pages({ sort: "due", direction: "asc" });
    expect(due.map((c) => c.id)).toEqual(
      (await list({ sort: "due", direction: "asc" })).items.map((c) => c.id),
    );
    expect((await pages({ sort: "waiting", direction: "asc" })).length).toBe(due.length);
  });

  it("groups and sub-groups by a choice in its options' order, by state and by timeliness, with counts", async () => {
    type Grouped = Listed & {
      group_totals: { key: string; name: string; total: number }[] | null;
      sub_group_totals: { group_key: string; key: string; name: string; total: number }[] | null;
      group_keys: Record<string, string> | null;
      sub_group_keys: Record<string, string> | null;
    };
    const grouped = await h.run<Grouped>("list-cases", "admin", {
      project_id: projectId,
      limit: 200,
      group: "attribute",
      group_attribute: `attribute:${attribute.category}`,
      sub_group: "timeliness",
    });
    expect(grouped.group_totals?.map((g) => g.name)).toEqual([
      "Equipment",
      "Services",
      "Software",
      "",
    ]);
    expect(grouped.group_totals?.map((g) => g.key)).toEqual([
      options.Equipment,
      options.Services,
      options.Software,
      "",
    ]);
    const sum = (grouped.sub_group_totals ?? []).reduce((n, g) => n + g.total, 0);
    expect(sum).toBe(grouped.total);
    expect(new Set(grouped.sub_group_totals?.map((g) => g.name))).not.toContain("");
    // Rows come group by group, in the totals' order, each carrying its keys.
    const order = grouped.items.map((c) => grouped.group_keys?.[c.id]);
    expect(order).toEqual(
      [...order].sort(
        (a, b) =>
          (grouped.group_totals?.findIndex((g) => g.key === a) ?? 0) -
          (grouped.group_totals?.findIndex((g) => g.key === b) ?? 0),
      ),
    );
    expect(grouped.items.every((c) => typeof grouped.sub_group_keys?.[c.id] === "string")).toBe(
      true,
    );
    const refused = (input: Record<string, unknown>) =>
      list(input).then(
        () => "",
        (e: Error) => e.message,
      );
    expect(await refused({ group: "attribute" })).toBe("Choose the attribute to group by.");
    expect(
      await refused({ group: "attribute", group_attribute: `attribute:${attribute.amount}` }),
    ).toBe("Amount is not a set of values the list can group by.");
    expect(
      await refused({ sort: "attribute", sort_attribute: `attribute:${attribute.vendor}` }),
    ).toBe("Vendor has no order; choose a number, an amount, a date, or a time.");
    expect(await refused({ sub_group: "stage" })).toBe("Choose a grouping before a sub-grouping.");
  });

  it("groups by a field of several values, a case in each of its groups, saying how many show elsewhere", async () => {
    type Placed = Listed & {
      group_totals: { key: string; name: string; total: number; shared: number }[] | null;
      placements: { id: string; group_key: string; sub_group_key: string }[] | null;
      next_cursor: string | null;
    };
    const [object] = await h.sql("admin", (tx) =>
      rows<{ object_id: string }>(
        tx,
        sql`SELECT object_id FROM attributes WHERE id = ${attribute.vendor}::uuid`,
      ),
    );
    const areas = await h.run<{ id: string }>("create-attribute", "admin", {
      object_id: object?.object_id,
      name: "Areas",
      slug: "areas",
      type: "multi_select",
      config: {
        options: [
          { id: "north", label: "North" },
          { id: "south", label: "South" },
        ],
      },
    });
    const acme = ids.get("Acme Ltd") as { id: string; record_id: string };
    const bolt = ids.get("Bolt") as { id: string; record_id: string };
    const delta = ids.get("Delta") as { id: string; record_id: string };
    await h.run("update-record", "requester", {
      record_id: acme.record_id,
      values: { areas: [{ option_id: "north" }, { option_id: "south" }] },
    });
    await h.run("update-record", "requester", {
      record_id: bolt.record_id,
      values: { areas: [{ option_id: "south" }] },
    });
    const ours = {
      field: "record",
      op: "any_of",
      value: [acme.record_id, bolt.record_id, delta.record_id],
    };
    const input = {
      project_id: projectId,
      filter: ours,
      group: "attribute",
      group_attribute: `attribute:${areas.id}`,
      sort: "created",
      direction: "asc",
    };
    const grouped = await h.run<Placed>("list-cases", "admin", { ...input, limit: 50 });
    const placed = grouped.placements?.map((p) => [p.id, p.group_key]);
    expect(placed).toEqual([
      [acme.id, "north"],
      [acme.id, "south"],
      [bolt.id, "south"],
      [delta.id, ""],
    ]);
    // Each placement is its row: a case shows once in each of its groups.
    expect(grouped.items.map((c) => c.id)).toEqual(placed?.map(([id]) => id));
    expect(grouped.group_totals).toEqual([
      { key: "north", name: "North", total: 1, shared: 1 },
      { key: "south", name: "South", total: 2, shared: 1 },
      { key: "", name: "", total: 1, shared: 0 },
    ]);
    // The list's count is of cases, each once.
    expect(grouped.total).toBe(3);
    // Paged one placement at a time, each comes once, in the same order.
    const walked: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = await h.run<Placed>("list-cases", "admin", {
        ...input,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      walked.push(...(page.placements ?? []).map((p) => [p.id, p.group_key]));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(walked).toEqual(placed);
    // A list grouped by a field of one value places each case once, as before.
    const single = await h.run<Placed>("list-cases", "admin", {
      ...input,
      group_attribute: `attribute:${attribute.category}`,
      limit: 50,
    });
    expect(single.items).toHaveLength(3);
    expect(single.group_totals?.every((g) => g.shared === 0)).toBe(true);
  });

  it("groups by whom a case waits on: each role, then each person, then no one, a case in each (CL-4)", async () => {
    type Placed = Listed & {
      group_totals: { key: string; name: string; total: number; shared: number }[] | null;
      sub_group_totals: { key: string; name: string; total: number; shared: number }[] | null;
      placements: { id: string; group_key: string; sub_group_key: string }[] | null;
    };
    // Submitted at 30,000: Budget review asks the Finance role and Legal review the Legal role.
    const both = await h.submittedPurchase({ vendor: "Grouped two" });
    const one = ids.get("Crane") as { id: string; record_id: string };
    const input = {
      project_id: projectId,
      filter: { field: "record", op: "any_of", value: [both.record_id, one.record_id] },
      group: "waiting_on",
      sort: "created",
      direction: "asc",
      limit: 50,
    };
    const grouped = await h.run<Placed>("list-cases", "admin", input);
    expect(grouped.placements?.map((p) => [p.id, p.group_key])).toEqual([
      [both.id, "role:Finance"],
      [both.id, "role:Legal"],
      [one.id, "role:Requester"],
    ]);
    expect(grouped.group_totals).toEqual([
      { key: "role:Finance", name: "Finance role", total: 1, shared: 1 },
      { key: "role:Legal", name: "Legal role", total: 1, shared: 1 },
      { key: "role:Requester", name: "Requester role", total: 1, shared: 0 },
    ]);
    // As a sub-grouping under the process, the same groups in each.
    const sub = await h.run<Placed>("list-cases", "admin", {
      ...input,
      group: "process",
      sub_group: "waiting_on",
    });
    expect(sub.sub_group_totals?.map((g) => g.key)).toEqual([
      "role:Finance",
      "role:Legal",
      "role:Requester",
    ]);
    // Taken from its pool, Budget review names a person, whose group follows the roles (N5). A pool
    // of the reviewer alone offers no claim (only-you), so the admin joins it first.
    await h.grantRole("admin", "Finance");
    await h.run("claim-assignment", "reviewer", {
      project_id: projectId,
      case_id: both.id,
      requirement_id: "budget",
    });
    const named = await h.run<Placed>("list-cases", "admin", input);
    expect(named.group_totals?.map((g) => [g.key, g.name])).toEqual([
      ["role:Legal", "Legal role"],
      ["role:Requester", "Requester role"],
      [`actor:${h.people.reviewer.id}`, "Rowan Reviewer"],
    ]);
    // Paged one placement at a time, each comes once, in the same order.
    const walked: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = await h.run<Placed & { next_cursor: string | null }>("list-cases", "admin", {
        ...input,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      walked.push(...(page.placements ?? []).map((p) => [p.id, p.group_key]));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(walked).toEqual(named.placements?.map((p) => [p.id, p.group_key]));
  });

  it("filters by a role's pool and a person named, as the groups place them, counted under row security (RL-4)", async () => {
    type Counted = { items: { value: string; count: number }[] };
    // Submitted: Budget review asks the Finance role and Legal review the Legal role.
    const fresh = await h.submittedPurchase({ vendor: "Role filtered" });
    const mine = { field: "record", op: "any_of", value: [fresh.record_id] };
    const listed = async (person: "admin" | "requester", input: Record<string, unknown>) =>
      (
        await h.run<Listed>("list-cases", person, {
          project_id: projectId,
          limit: 200,
          ...input,
        })
      ).items.map((c) => c.id);
    expect(await listed("admin", { filter: mine, waiting_on_role: "Finance" })).toEqual([fresh.id]);
    const tree = (value: string) => ({
      and: [mine, { field: "waiting_on", op: "any_of", value: [value] }],
    });
    expect(await listed("admin", { filter: tree("role:Legal") })).toEqual([fresh.id]);
    expect(await listed("admin", { filter: tree("role:Approver") })).toEqual([]);
    // A pool's members are not the people it names: no assignment names the reviewer yet.
    expect(await listed("admin", { filter: tree(`actor:${h.people.reviewer.id}`) })).toEqual([]);
    // Each count is the list its filter shows, under the reader's own access.
    for (const person of ["admin", "requester"] as const) {
      const counted = await h.run<Counted>("count-case-values", person, {
        project_id: projectId,
        field: "waiting_on",
        values: ["role:Finance", "role:Legal"],
      });
      for (const { value, count } of counted.items)
        expect(count, `${person} ${value}`).toBe(
          (await listed(person, { filter: { field: "waiting_on", op: "any_of", value: [value] } }))
            .length,
        );
    }
    // Over requirements too: the Finance pool's one requirement on the case.
    const requirements = await h.run<{ items: { requirement_id: string }[] }>(
      "list-requirements",
      "admin",
      {
        project_id: projectId,
        filter: {
          and: [
            { field: "case", op: "matches", value: mine },
            { field: "waiting_on", op: "any_of", value: ["role:Finance"] },
          ],
        },
      },
    );
    expect(requirements.items.map((r) => r.requirement_id)).toEqual(["budget"]);
    // Said as the row says it.
    const said = await h.sql("admin", async (tx) => {
      const ctx = {
        tx,
        actor: { id: h.people.admin.id },
        session: { organizationId: h.organization.organizationId },
        now: h.clock.now(),
      } as unknown as OperationContext;
      return filterSentence(
        ctx,
        { field: "waiting_on", op: "any_of", value: ["role:Finance"] },
        await queryCatalog(ctx, { projectId }),
      );
    });
    expect(said).toBe("Waiting on is Finance role");
  });

  it("says a filter with the names a reader knows, as a package records it", async () => {
    const said = await h.sql("admin", async (tx) => {
      const ctx = {
        tx,
        actor: { id: h.people.admin.id },
        session: { organizationId: h.organization.organizationId },
        now: h.clock.now(),
      } as unknown as OperationContext;
      const catalog = await queryCatalog(ctx, { projectId });
      return filterSentence(
        ctx,
        {
          and: [
            { field: `attribute:${attribute.amount}`, op: "more_than", value: 10000 },
            {
              or: [
                {
                  field: `attribute:${attribute.category}`,
                  op: "any_of",
                  value: [options.Equipment as string, options.Software as string],
                },
                { not: { field: "state", op: "any_of", value: ["active"] } },
              ],
            },
            { field: "waiting_on", op: "any_of", value: [h.people.approver.id, "me"] },
          ],
        },
        catalog,
      );
    });
    expect(said).toBe(
      "Amount more than 10,000, (Category is any of Equipment or Software or not State is Active), and Waiting on is any of Ada Approver or me",
    );
  });

  it("says a start not before a day as on or after it, and any other field not before it, which matches an empty one too", async () => {
    // Quality K-3: only a Case's start always holds one value.
    const from = "2026-05-03T00:00:00.000Z";
    const said = await h.sql("admin", async (tx) => {
      const ctx = {
        tx,
        actor: { id: h.people.admin.id },
        session: { organizationId: h.organization.organizationId },
        now: h.clock.now(),
      } as unknown as OperationContext;
      const catalog = await queryCatalog(ctx, { projectId });
      const not = (field: string) =>
        filterSentence(ctx, { not: { field, op: "before", value: from } }, catalog);
      return [await not("started"), await not("finished")];
    });
    expect(said[0]).toMatch(/^Started on or after /);
    expect(said[1]).toMatch(/^not Ended before /);
  });

  it("names a requirement in a filter by its own Project's process, never another's (I-12)", async () => {
    // Another Project runs the same template with the budget review renamed in a newer version.
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Spending" });
    const enabled = await h.enable("purchase-request", other.id);
    const definition = purchaseRequestTemplate.process.definition;
    await h.run("save-process-version", "admin", {
      project_id: other.id,
      process_id: enabled.process.id,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "budget" ? { ...r, name: "Spend check" } : r,
        ),
      },
    });
    const said = (place: string) =>
      h.sql("admin", async (tx) => {
        const ctx = {
          tx,
          actor: { id: h.people.admin.id },
          session: { organizationId: h.organization.organizationId },
          now: h.clock.now(),
        } as unknown as OperationContext;
        const catalog = await queryCatalog(ctx, { projectId: place });
        return filterSentence(
          ctx,
          { field: "requirement", op: "any_of", value: ["budget"] },
          catalog,
          "requirements",
        );
      });
    expect(await said(projectId)).toBe("Step is Budget review");
    expect(await said(other.id)).toBe("Step is Spend check");
  });

  it("compiles Requirement and Decision filters, a Case filter nested in each", async () => {
    const decided = await h.purchaseToApproval({ vendor: "Nested" });
    const caseFilter: QueryFilter = { field: "attribute:vendor", op: "contains", value: "Nested" };
    const count = async (subject: "requirements" | "decisions", filter: QueryFilter) =>
      h.sql("admin", async (tx) => {
        const ctx = {
          tx,
          actor: { id: h.people.admin.id },
          session: { organizationId: h.organization.organizationId },
          now: h.clock.now(),
        } as unknown as OperationContext;
        const { where } = await queryWhere(ctx, {
          subject,
          place: { projectId },
          filters: [{ filter, path: ["filter"] }],
          asOf: null,
        });
        const from =
          subject === "requirements"
            ? sql`case_requirements cr JOIN cases c ON c.id = cr.case_id`
            : sql`decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id JOIN cases c ON c.id = d.case_id`;
        return (
          await rows<{ n: number }>(
            tx,
            sql`SELECT count(*)::int AS n FROM ${from} WHERE c.project_id = ${projectId} AND ${where}`,
          )
        )[0]?.n;
      });
    const nested: QueryFilter = { field: "case", op: "matches", value: caseFilter };
    expect(
      await count("decisions", {
        and: [nested, { field: "decided_by", op: "any_of", value: [h.people.reviewer.id] }],
      }),
    ).toBe(2);
    expect(
      await count("requirements", {
        and: [nested, { field: "status", op: "any_of", value: ["open"] }],
      }),
    ).toBe(1);
    expect(
      await count("requirements", {
        and: [nested, { field: "timeliness", op: "any_of", value: ["on_time", "late", "no_due"] }],
      }),
    ).toBeGreaterThan(0);
    expect(decided.case.id).toBeTruthy();
  });

  it("lists the decisions made under a policy version, named by its policy and number (AU-9)", async () => {
    await h.purchaseToApproval({ vendor: "Under policy" });
    const cited = await h.sql("admin", (tx) =>
      rows<{ id: string; n: number }>(
        tx,
        sql`SELECT v.id::text, count(d.id)::int AS n
              FROM policy_versions v JOIN policies p ON p.id = v.policy_id
              JOIN decisions d ON v.id = ANY(d.policy_version_ids)
             GROUP BY v.id ORDER BY count(d.id) DESC`,
      ),
    );
    const version = cited[0];
    expect(version?.n).toBeGreaterThan(0);
    const listed = await h.run<{ total: number; filter_words: string; items: unknown[] }>(
      "list-decisions",
      "admin",
      {
        project_id: projectId,
        filter: { field: "policy_version", op: "any_of", value: [version?.id] },
      },
    );
    expect(listed.total).toBe(version?.n);
    expect(listed.filter_words).toMatch(/^Policy version is .+, version 1$/);
    const none = await h.run<{ total: number }>("list-decisions", "admin", {
      project_id: projectId,
      filter: { field: "policy_version", op: "none_of", value: [version?.id] },
    });
    const all = await h.run<{ total: number }>("list-decisions", "admin", {
      project_id: projectId,
    });
    expect(none.total + listed.total).toBe(all.total);
  });

  it("reads a boolean filter spelled as text as the boolean itself", async () => {
    // One case overdue, so true and false list different cases and a filter read as absent fails.
    const late = (await h.startPurchase({ amount: "10", vendor: "Late" })).case.id;
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE case_requirements SET due_at = ${new Date(h.clock.now().getTime() - 3_600_000)}
             WHERE case_id = ${late} AND status = 'open'`,
      ),
    );
    const ids = async (overdue: boolean) => (await list({ overdue })).items.map((c) => c.id);
    expect(await ids(true)).toEqual([late]);
    expect(await ids(false)).not.toContain(late);
    expect((await ids(false)).length).toBeGreaterThan(0);
    for (const spelled of ["true", "false"])
      expect((await list({ overdue: spelled })).items.map((c) => c.id)).toEqual(
        (await list({ overdue: spelled === "true" })).items.map((c) => c.id),
      );
    await expect(list({ overdue: "maybe" })).rejects.toSatisfy((e) => isServiceError(e, "invalid"));
  });

  it("pages a stage filter across rows that do not match", async () => {
    const started = [];
    for (let i = 0; i < 3; i++)
      started.push(await h.startPurchase({ amount: "10", vendor: `S${i}` }));
    const done = started[1] as (typeof started)[number];
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: done.case.id,
      reason: "Not needed.",
    });
    const pages = await h.runAll<{ items: { id: string }[]; next_cursor: string | null }>(
      "list-cases",
      "admin",
      { project_id: projectId, stage_id: "review", limit: 2 },
    );
    expect(pages[0]?.items).toHaveLength(2);
    const all = pages.flatMap((p) => p.items.map((i) => i.id));
    expect(all).not.toContain(done.case.id);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual(
      expect.arrayContaining([
        (started[0] as (typeof started)[number]).case.id,
        (started[2] as (typeof started)[number]).case.id,
      ]),
    );
    const none = await h.run<{ items: unknown[]; next_cursor: string | null }>(
      "list-cases",
      "admin",
      { project_id: projectId, stage_id: "nope", limit: 2 },
    );
    expect(none.items).toEqual([]);
    expect(none.next_cursor).toBeNull();
  });

  it("shows an amount column at its attribute's decimal places, a list being for scanning", async () => {
    const { objectId } = await h.installPurchaseRequest();
    await setDecimalPlaces(h, objectId, "amount", 0);
    try {
      const started = await h.startPurchase({ amount: "1250.50", vendor: "Columned" });
      const key = `attribute:${attribute.amount}`;
      const listed = await list({ columns: [key] });
      expect(listed.column_values?.[started.case.id]?.[key]).toBe("1,251 USD");
    } finally {
      await setDecimalPlaces(h, objectId, "amount", null);
    }
  });
});

const formatted = (d: Date) => {
  const month = d.toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} UTC`;
};
