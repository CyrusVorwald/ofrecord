import { foldItems, groupItems, markDrill } from "@ofrecord/engine";
import type { getInsight } from "@ofrecord/schemas/contracts/insights";
import {
  type InsightMeasure,
  insightMeasures,
  measures,
  OTHER_GROUP,
} from "@ofrecord/schemas/insights";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { readAllCases } from "../permissions.ts";
import { isClockField } from "../query/index.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { aggregate, burnUpSeries } from "./aggregate.ts";
import { computeInsight, type InsightInput, type ReadingLimits, readingRows } from "./compute.ts";
import { readRows } from "./rows.ts";

type Insight = z.output<typeof getInsight.output>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * How a reading is counted and cached (R2-1, R2-20): the counts aggregated in Postgres equal the
 * engine's grouping of the same rows, a slice by size folds to its largest groups and "Other", every
 * mark drills by a filter to exactly its count, a reading past its bounds is refused with a
 * sentence, and the cache serves a reading again until something it reads may have changed.
 */
describe.skipIf(!hasDatabase())("readings", () => {
  let h: Harness;
  let projectId: string;
  let otherProject: { projectId: string; processId: string };
  let category: string;

  /** An operation's context as the registry gives one, enough for a reading. */
  const contextOf = (tx: Tx, person: Person): OperationContext => {
    const reads = person === "requester" ? new Set<string>() : new Set([readAllCases]);
    return {
      tx,
      actor: { id: h.people[person].id },
      session: { organizationId: h.organization.organizationId },
      now: h.clock.now(),
      release: "test",
      channel: "web",
      permissions: { organization: reads, project: () => reads },
    } as unknown as OperationContext;
  };
  const compute = (
    person: Person,
    input: Record<string, unknown>,
    limits: Partial<ReadingLimits> = {},
  ) =>
    h.sql(person, (tx) =>
      computeInsight(
        contextOf(tx, person),
        { project_id: projectId, ...input } as InsightInput,
        (input.as_of as Date | undefined) ?? null,
        { keep: true, limits },
      ),
    );
  const read = (person: Person, input: Record<string, unknown>) =>
    h.run<Insight>("get-insight", person, { project_id: projectId, ...input }, { channel: "web" });
  const started = async (amount: string, vendor: string, value?: string) => {
    const c = (await h.startPurchase({ amount, vendor })).case as { id: string; record_id: string };
    if (value)
      await h.run("update-record", "requester", {
        record_id: c.record_id,
        values: { category: { option_id: value } },
      });
    return c;
  };
  const submitted = async (caseId: string) => {
    await h.bindQuoteAndJustification(caseId);
    await h.decide("requester", caseId, "documents", "Submit");
  };
  /** A Draft the approver's assistant made on a case at approval. */
  const drafted = async () => {
    const c = await h.purchaseToApproval();
    const made = await h.runFull<{ draft: { id: string } }>(
      "decide",
      "approver",
      {
        project_id: projectId,
        case_id: c.case.id,
        requirement_id: "approval",
        outcome: "Approve",
        rationale: "In budget.",
      },
      { channel: "mcp:claude-code" },
    );
    return made.body.draft.id;
  };

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await h.installPurchaseRequest());
    const found = await h.sql("admin", (tx) =>
      rows<{ id: string; config: { options?: { id: string; label: string }[] } }>(
        tx,
        sql`SELECT a.id, a.config FROM attributes a JOIN objects o ON o.id = a.object_id
             WHERE o.slug = 'purchase-request' AND o.project_id = ${projectId} AND a.slug = 'category'`,
      ),
    );
    category = found[0]?.id as string;
    const option = Object.fromEntries(
      (found[0]?.config.options ?? []).map((o) => [o.label, o.id]),
    ) as Record<string, string>;
    const a = await started("500", "Acme", option.Equipment);
    h.clock.advance(2 * DAY);
    await started("900", "Bolt", option.Equipment);
    const c = await started("70000", "Crane", option.Services);
    h.clock.advance(3 * DAY);
    await started("20", "Delta");
    await started("4000", "Echo", option.Software);
    await submitted(a.id);
    await submitted(c.id);
    h.clock.advance(HOUR);
    await h.run("discard-draft", "approver", { draft_id: await drafted() }, { channel: "web" });
    h.clock.advance(HOUR);
    const other = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    const enabled = await h.enable("purchase-request", other.id);
    otherProject = { projectId: other.id, processId: enabled.process.id };
    h.clock.advance(HOUR);
  });
  afterAll(async () => {
    await h?.close();
  });

  describe("counted in Postgres, as the engine groups the same rows", () => {
    const specs: [string, Person, Record<string, unknown>][] = [
      ["cases by state", "admin", { measure: "cases" }],
      [
        "cases by an Attribute, some empty",
        "admin",
        { measure: "cases", slice: `attribute:${"category"}` },
      ],
      ["cases by stage, several each", "admin", { measure: "cases", slice: "stage" }],
      [
        "cases by the day they started",
        "admin",
        { measure: "cases", slice: "started", bucket: "day" },
      ],
      ["requirements by timeliness at now", "admin", { measure: "requirements" }],
      ["a requester's own requirements", "requester", { measure: "requirements" }],
      [
        "cases waiting on me",
        "reviewer",
        { measure: "cases", filter: { field: "waiting_on", op: "any_of", value: ["me"] } },
      ],
      ["agents' decisions", "admin", { measure: "decided_by_agent" }],
      ["what became of Drafts", "admin", { measure: "draft_outcomes" }],
    ];

    /** The SQL's groups, digest, and ids for a reading, beside the engine's over `readRows`. */
    const both = (person: Person, input: Record<string, unknown>, cap: number) =>
      h.sql(person, async (tx) => {
        const ctx = contextOf(tx, person);
        const asOf = (input.as_of as Date | undefined) ?? null;
        const { rows: q, fold } = await readingRows(
          ctx,
          { project_id: projectId, ...input } as InsightInput,
          asOf,
          cap,
        );
        const found = await aggregate(tx, { rows: q, fold, points: 2000, keep: true });
        const read = await readRows(tx, q);
        const items = foldItems(
          read.map((r) => ({
            id: r.id,
            groups: r.slice.length ? r.slice.map((k) => k ?? "") : [""],
            segment: r.segment,
            value: null,
          })),
          fold,
        );
        const engine = groupItems(items, []).map((g) => ({
          key: g.key,
          count: g.count,
          segments: g.segments.map((s) => `${s.key}:${s.count}`).sort(),
        }));
        const cells = new Map<string, { count: number; segments: string[] }>();
        for (const c of found.cells) {
          const g = cells.get(c.key) ?? { count: 0, segments: [] };
          g.count += c.count;
          if (c.segment !== null) g.segments.push(`${c.segment}:${c.count}`);
          cells.set(c.key, g);
        }
        const ids = [...new Set(read.map((r) => r.id))].sort();
        return {
          sql: [...cells].map(([key, g]) => ({ key, count: g.count, segments: g.segments.sort() })),
          engine,
          digest: [found.digest, sha256Hex(ids.join(","))],
          ids: [found.ids, ids],
          total: [found.total, read.length],
        };
      });

    const byKey = <T extends { key: string }>(list: T[]) =>
      [...list].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

    for (const [name, person, input] of specs)
      it(`${name}, now and as of an instant before later rows`, async () => {
        const slice = input.slice === "attribute:category" ? `attribute:${category}` : input.slice;
        const given = { ...input, ...(slice ? { slice } : {}) };
        for (const at of [{}, { as_of: new Date(h.clock.now().getTime() - 4 * DAY) }]) {
          const got = await both(person, { ...given, ...at }, 50);
          expect(byKey(got.sql)).toEqual(byKey(got.engine));
          expect(got.digest[0]).toBe(got.digest[1]);
          expect(got.ids[0]).toEqual(got.ids[1]);
          expect(got.total[0]).toBe(got.total[1]);
        }
      });

    it("folds a slice and its segments to the largest, ties broken by key, as the engine does", async () => {
      for (const cap of [1, 2]) {
        const got = await both(
          "admin",
          { measure: "cases", slice: `attribute:${category}`, segment: "started_by" },
          cap,
        );
        expect(byKey(got.sql)).toEqual(byKey(got.engine));
        expect(got.sql.some((g) => g.key === OTHER_GROUP)).toBe(true);
      }
    });

    it("puts the statement limit back once a reading is read", async () => {
      const limits = await h.sql("admin", async (tx) => {
        const before = await rows<{ s: string }>(
          tx,
          sql`SELECT current_setting('statement_timeout') AS s`,
        );
        await computeInsight(
          contextOf(tx, "admin"),
          { project_id: projectId, measure: "cases" } as InsightInput,
          null,
        );
        const after = await rows<{ s: string }>(
          tx,
          sql`SELECT current_setting('statement_timeout') AS s`,
        );
        return [before[0]?.s, after[0]?.s];
      });
      expect(limits[1]).toBe(limits[0]);
    });
  });

  it("keeps a slice's largest groups and the rest as Other, and every mark drills to its count", async () => {
    const slice = `attribute:${category}`;
    const limits = { groups: 1 };
    const whole = await compute("admin", { measure: "cases", slice, segment: "state" }, limits);
    const keys = whole.insight.groups.map((g) => g.key);
    expect(keys).toContain(OTHER_GROUP);
    expect(keys).toContain("");
    expect(whole.insight.groups.find((g) => g.key === OTHER_GROUP)?.name).toBe("Other");
    const reading = {
      slice: { key: slice, kind: "choice" as const },
      segment: { key: "state" },
      bucket: null,
      timeZone: "UTC",
      groups: whole.insight.groups,
      segments: whole.insight.segments,
    };
    for (const g of whole.insight.groups) {
      const drilled = await compute(
        "admin",
        { measure: "cases", slice: "none", drill: markDrill(reading, { group: g.key }) },
        limits,
      );
      expect(drilled.insight.total, g.name).toBe(g.count);
      for (const s of g.segments) {
        const both = markDrill(reading, { group: g.key, segment: s.key });
        const inner = await compute(
          "admin",
          { measure: "cases", slice: "none", drill: both },
          limits,
        );
        expect(inner.insight.total, `${g.name}, ${s.name}`).toBe(s.count);
      }
    }
  });

  it("drills into a date bucket and a measure's own segment by a filter", async () => {
    const byMonth = await read("admin", { measure: "cases", slice: "started", bucket: "week" });
    const reading = {
      slice: { key: "started", kind: "instant" as const },
      segment: null,
      bucket: "week" as const,
      timeZone: "UTC",
      groups: byMonth.groups,
      segments: [],
    };
    for (const g of byMonth.groups) {
      const drilled = await read("admin", {
        measure: "cases",
        slice: "none",
        drill: markDrill(reading, { group: g.key }),
      });
      expect(drilled.total, g.name).toBe(g.count);
    }
    const drafts = await read("admin", { measure: "draft_outcomes" });
    const own = { ...reading, slice: null, segment: { key: "draft_outcome" }, bucket: null };
    for (const s of drafts.groups.flatMap((g) => g.segments)) {
      const drilled = await read("admin", {
        measure: "draft_outcomes",
        drill: markDrill({ ...own, segments: drafts.segments }, { segment: s.key }),
      });
      expect(drilled.total, s.name).toBe(s.count);
    }
    await expect(
      read("admin", {
        measure: "draft_outcomes",
        drill: { field: "draft_outcome", op: "none_of", value: ["discarded"] },
      }),
    ).rejects.toMatchObject({ message: "Drill into Draft outcome with is any of." });
  });

  it("names an Attribute's empty group with the name as its author wrote it (I-7)", async () => {
    const insight = await read("admin", { measure: "cases", slice: `attribute:${category}` });
    const empty = insight.groups.find((g) => g.key === "");
    expect(insight.slice?.name).toMatch(/^[A-Z]/);
    expect(empty?.name).toBe(`No ${insight.slice?.name}`);
  });

  it("refuses a reading of the history over more cases than it can read quickly", async () => {
    const refused = await compute("admin", { measure: "time_to_decide" }, { historyCases: 1 }).then(
      () => "answered",
      (e: unknown) => (isServiceError(e) ? e.message : String(e)),
    );
    expect(refused).toBe("This reading covers more than 1 case. Add filters or a shorter window.");
  });

  it("draws a burn-up's buckets from the first to the last, counted from the start, the newest kept", async () => {
    const series = (
      values: [string | null, string | null][],
      bucket: "week" | "day",
      last: string,
      max = 400,
    ) =>
      h.sql("admin", (tx) =>
        burnUpSeries(tx, {
          rows: sql`SELECT * FROM (VALUES ${sql.join(
            values.map(([o, c]) => sql`(${o}::text, ${c}::text)`),
            sql`, `,
          )}) v(opened, closed)`,
          bucket,
          last,
          max,
        }),
      );
    expect(
      await series(
        [
          ["2026-09-28", "2026-10-12"],
          ["2026-09-28", null],
          ["2026-10-12", "2026-10-12"],
          ["2026-10-26", null],
        ],
        "week",
        "2026-10-19",
      ),
    ).toEqual([
      { key: "2026-09-28", opened: 2, closed: 0 },
      { key: "2026-10-05", opened: 2, closed: 0 },
      { key: "2026-10-12", opened: 3, closed: 2 },
      { key: "2026-10-19", opened: 3, closed: 2 },
    ]);
    expect(await series([[null, null]], "week", "2026-10-19")).toEqual([]);
    expect(
      await series(
        [
          [null, "2026-10-12"],
          ["2026-10-05", null],
        ],
        "week",
        "2026-10-12",
      ),
    ).toEqual([
      { key: "2026-10-05", opened: 1, closed: 0 },
      { key: "2026-10-12", opened: 1, closed: 1 },
    ]);
    // A long history keeps its newest buckets, each still counted from the start.
    const long = await series([["2000-01-01", null]], "day", "2026-10-19");
    expect(long).toHaveLength(400);
    expect(long.at(-1)).toEqual({ key: "2026-10-19", opened: 1, closed: 0 });
  });

  describe("the cache", () => {
    it("serves a reading at now again after a change in another Project, and afresh after one in its own", async () => {
      const first = await read("admin", { measure: "cases" });
      h.clock.advance(2 * 60_000);
      await h.run("start-case", "admin", {
        project_id: otherProject.projectId,
        process_id: otherProject.processId,
        intake_values: {
          item: "Desk",
          amount: { amount: "10", currency: "USD" },
          vendor: "Far",
          reason: "A desk.",
        },
      });
      const again = await read("admin", { measure: "cases" });
      expect(again.computed_at).toBe(first.computed_at);
      await started("30", "Fox");
      const fresh = await read("admin", { measure: "cases" });
      expect(fresh.computed_at).not.toBe(first.computed_at);
      expect(fresh.total).toBe(first.total + 1);
    });

    it("reads time open afresh a minute later, while a count is served again", async () => {
      const count = await read("admin", { measure: "cases" });
      const open = await read("admin", { measure: "time_open" });
      h.clock.advance(2 * 60_000);
      expect((await read("admin", { measure: "cases" })).computed_at).toBe(count.computed_at);
      expect((await read("admin", { measure: "time_open" })).computed_at).not.toBe(
        open.computed_at,
      );
    });

    it("reads Draft outcomes afresh after another person discards a Draft, within a minute", async () => {
      const before = await read("admin", { measure: "draft_outcomes" });
      await h.run("discard-draft", "approver", { draft_id: await drafted() }, { channel: "web" });
      h.clock.advance(60_000);
      const after = await read("admin", { measure: "draft_outcomes" });
      expect(after.total).toBe(before.total + 1);
    });

    it("keys a reading as of an instant not yet settled as one at now", async () => {
      const asOf = new Date(h.clock.now().getTime() - 10_000).toISOString();
      const first = await read("admin", { measure: "cases", as_of: asOf });
      h.clock.advance(5_000);
      await started("31", "Golf");
      const again = await read("admin", { measure: "cases", as_of: asOf });
      expect(again.computed_at).not.toBe(first.computed_at);
    });
  });

  /** Whether a measure says its answer moves with the clock, itself or by its default fields. */
  const saysClock = (m: InsightMeasure) => {
    const d = measures[m];
    return (
      d.clock === true || [d.slice, d.segment].some((k) => k != null && isClockField(d.subject, k))
    );
  };

  // Last: it moves the clock days on.
  it("marks every measure whose answer changes with the clock alone", async () => {
    const answer = async (measure: InsightMeasure) => {
      const stages = measures[measure].stages ? { stages: ["review"] } : {};
      const i = await read("admin", { measure, as_of: h.clock.now().toISOString(), ...stages });
      const series = i.series.map((s) => [s.key, s.opened, s.closed]);
      return JSON.stringify([i.groups, series, i.lines, i.total, i.points.map((p) => p.value)]);
    };
    const first = new Map<InsightMeasure, string>();
    for (const m of insightMeasures) first.set(m, await answer(m));
    h.clock.advance(8 * DAY);
    const changed: InsightMeasure[] = [];
    for (const m of insightMeasures) if ((await answer(m)) !== first.get(m)) changed.push(m);
    expect(changed.filter((m) => !saysClock(m))).toEqual([]);
    expect(changed).toEqual(
      expect.arrayContaining(["time_open", "time_in_stage", "opened_and_decided"]),
    );
  });
});

/** A Project of many cases, for the bounds a reading of it meets. */
describe.skipIf(!hasDatabase())("readings of many cases", () => {
  let h: Harness;
  let projectId: string;

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await h.installPurchaseRequest());
    const c = (await h.startPurchase({ amount: "10", vendor: "Seed" })).case as { id: string };
    // Copies of one case, each a day earlier, written under the admin's session as an import would.
    await h.sql("admin", async (tx) => {
      // Each row's triggers run under the session, so the seed takes longer than a request may.
      await tx.execute(sql`SELECT set_config('statement_timeout', '0', true)`);
      const columns = (
        await rows<{ name: string }>(
          tx,
          sql`SELECT column_name AS name FROM information_schema.columns
               WHERE table_name = 'cases' AND table_schema = current_schema() AND is_generated = 'NEVER'
               ORDER BY ordinal_position`,
        )
      ).map((r) => r.name);
      const copied: Record<string, string> = {
        id: "gen_random_uuid()",
        number: "c.number + g",
        started_at: "c.started_at - make_interval(days => g)",
        created_at: "c.created_at - make_interval(days => g)",
      };
      const value = (name: string) => sql.raw(copied[name] ?? `c.${name}`);
      await tx.execute(
        sql`INSERT INTO cases (${sql.raw(columns.join(", "))})
            SELECT ${sql.join(columns.map(value), sql`, `)} FROM cases c, generate_series(1, 5000) g
             WHERE c.id = ${c.id}`,
      );
    });
    await h.db.execute(sql`ANALYZE cases`);
  }, 120_000);
  afterAll(async () => {
    await h?.close();
  });

  const compute = (input: Record<string, unknown>, limits: Partial<ReadingLimits> = {}) =>
    h
      .sql("admin", (tx) =>
        computeInsight(
          {
            tx,
            actor: { id: h.people.admin.id },
            session: { organizationId: h.organization.organizationId },
            now: h.clock.now(),
            release: "test",
            permissions: {
              organization: new Set([readAllCases]),
              project: () => new Set([readAllCases]),
            },
          } as unknown as OperationContext,
          { project_id: projectId, ...input } as InsightInput,
          null,
          { limits },
        ),
      )
      .then(
        () => "answered",
        (e: unknown) => (isServiceError(e) ? e.message : String(e)),
      );

  it("refuses a reading past its statement limit with a sentence", async () => {
    const started = performance.now();
    expect(await compute({ measure: "cases", slice: "stage" })).toBe("answered");
    // The heavy statement takes well over the lowered limit on this many cases.
    expect(performance.now() - started).toBeGreaterThan(20);
    expect(await compute({ measure: "cases", slice: "stage" }, { timeoutMs: 5 })).toBe(
      "This reading is too large to read quickly. Add filters or a shorter window.",
    );
  });

  it("refuses a date slice of more buckets than a chart draws, naming a coarser one", async () => {
    expect(await compute({ measure: "cases", slice: "started", bucket: "day" })).toBe(
      "This reading has more than 400 days. Count it by week or month.",
    );
    expect(await compute({ measure: "cases", slice: "started", bucket: "year" })).toBe("answered");
  });
});
