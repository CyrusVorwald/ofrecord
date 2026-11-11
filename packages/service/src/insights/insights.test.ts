import { canonical, coverageNote, replaySentence, rowNoun } from "@ofrecord/engine";
import type {
  getInsight,
  getQueryRun,
  listDecisions,
  listRequirements,
  replayQueryRun,
} from "@ofrecord/schemas/contracts/insights";
import type { getProcessHealth } from "@ofrecord/schemas/contracts/processes";
import { CHOOSE_A_STAGE, measures } from "@ofrecord/schemas/insights";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { bindQuote } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

type Insight = z.output<typeof getInsight.output>;
type Health = z.output<typeof getProcessHealth.output>;
type Run = z.output<typeof getQueryRun.output>;
type Replayed = z.output<typeof replayQueryRun.output>;
type Decisions = z.output<typeof listDecisions.output>;

const HOUR = 3_600_000;

/** Where the Requirements list puts a row: open past due, open by due time, open with none, not started, closed. */
function urgency(status: string, timeliness: string, dueAt: string | null): number {
  if (status === "blocked") return 3;
  if (status !== "open" && status !== "needs_reconfirmation") return 4;
  if (timeliness === "overdue") return 0;
  return dueAt === null ? 2 : 1;
}

/**
 * Insights (docs/api-surface.md, Insights): the list's case query chooses the rows, slice M's
 * measures give their values, a slice is a field so its drill keeps its rows, and a reading that
 * leaves the screen is kept as a run that can be replayed.
 */
describe.skipIf(!hasDatabase())("insights", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let end: Date;
  let returned: string;

  const read = (person: Person, input: Record<string, unknown>, channel = "web") =>
    h.run<Insight>(
      "get-insight",
      person,
      { project_id: projectId, ...input },
      { channel: channel as "web" },
    );
  const at = (input: Record<string, unknown>) => ({ as_of: end.toISOString(), ...input });
  const wait = (hours: number) => h.clock.advance(hours * HOUR);
  const started = async () => {
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    await h.bindQuoteAndJustification(caseId);
    return caseId;
  };
  const submit = (caseId: string) => h.decide("requester", caseId, "documents", "Submit");

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId, processId } = await h.installPurchaseRequest());
    // As process health's own test: returned, then approved 4 hours after the second submission.
    returned = await started();
    wait(2);
    await submit(returned);
    wait(3);
    await h.decide("reviewer", returned, "budget", "Return", {
      rationale: "The quote is old.",
      asks: [{ about: { document: "quote" }, origin: "named" }],
    });
    wait(1);
    // The Return's document ask is answered by a new quote, new bytes, before the second submission.
    const newQuote = await bindQuote(h, returned, "Quote, updated after the Return");
    await submit(returned);
    wait(1);
    const [quote] = await h.sql("reviewer", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM evidence WHERE case_id = ${returned} AND document_version_id = ${newQuote}`,
      ),
    );
    await h.run(
      "record-case-open",
      "reviewer",
      { project_id: projectId, case_id: returned, evidence_id: quote?.id },
      { channel: "web" },
    );
    wait(3);
    await h.decide("reviewer", returned, "budget", "Approve");
    const late = await started();
    wait(10);
    await submit(late);
    await h.startPurchase({ amount: "100", by: "admin" });
    wait(80);
    end = h.clock.now();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("times decisions with slice M's spans, as process health does, by requirement with the median and the 90th", async () => {
    const insight = await read("admin", at({ measure: "time_to_decide" }));
    const health = await h.run<Health>("get-process-health", "admin", {
      project_id: projectId,
      process_id: processId,
      as_of: end.toISOString(),
    });
    expect(insight.chart).toBe("dots");
    expect(insight.slice).toEqual({ key: "requirement", name: "Step" });
    expect(insight.groups).toEqual([
      expect.objectContaining({
        key: "budget",
        name: "Budget review",
        count: 2,
        percentiles: [
          { p: 50, value: 3 },
          { p: 90, value: 4 },
        ],
        under: [
          { p: 50, count: 1 },
          { p: 90, count: 2 },
        ],
        over: 0,
      }),
    ]);
    expect(insight.lines).toEqual([
      { p: 50, value: health.totals.measures.hours_to_decide.median },
      { p: 90, value: health.totals.measures.hours_to_decide.p90 },
    ]);
    expect(insight.number).toBe(3);
    // Highest first, so a cap of the points keeps the outliers.
    expect(insight.points.map((p) => p.value)).toEqual([4, 3]);
    expect(insight.coverage.note).toBe(
      `Counted over 2 decisions you can read now, as of ${insight.coverage.note.split("as of ")[1]}`,
    );
  });

  it("counts judgements, returns, and evidence opened as process health counts them", async () => {
    const health = await h.run<Health>("get-process-health", "admin", {
      project_id: projectId,
      process_id: processId,
      as_of: end.toISOString(),
    });
    const m = health.totals.measures;
    expect((await read("admin", at({ measure: "decisions" }))).total).toBe(m.judgements);
    const returns = await read("admin", at({ measure: "returns" }));
    expect(returns.segment).toEqual({ key: "returned", name: "Returned" });
    expect(returns.total).toBe(m.cases_judged);
    // Each segment with its drill too, which the readings' own test holds.
    expect(returns.groups[0]?.segments).toMatchObject([
      { key: "returned", name: "Returned", count: m.cases_returned },
    ]);
    const evidence = await read("admin", at({ measure: "evidence_opened" }));
    expect(evidence.segment).toEqual({ key: "evidence", name: "Evidence" });
    expect(evidence.groups[0]?.segments).toMatchObject([
      { key: "opened", name: "Opened before deciding", count: m.opened_evidence },
      { key: "named_not_opened", name: "Named, not opened", count: 1 },
    ]);
  });

  it("reads time open and requirements by timeliness at the instant", async () => {
    const open = await read("admin", at({ measure: "time_open", slice: "none" }));
    expect(open.total).toBe(3);
    expect(open.groups[0]?.name).toBe("All");
    expect(Math.max(...open.points.map((p) => p.value ?? 0))).toBe(90);
    // `none` reads every row as one segment, as it reads one group for the slice.
    const unsplit = await read("admin", at({ measure: "requirements", segment: "none" }));
    expect(unsplit.segment).toBeNull();
    const timely = await read("admin", at({ measure: "requirements" }));
    expect(timely.segment).toEqual({ key: "timeliness", name: "On time or late" });
    const budget = timely.groups.find((g) => g.key === "budget");
    expect(budget?.segments.map((s) => s.key)).toEqual(expect.arrayContaining(["overdue"]));
  });

  it("reads the hours each case spent in the stages chosen, from history (CMP-9)", async () => {
    // The returned case left Review when its budget review was approved, 10 hours in, and has been
    // in Decision since; the other two have been in Review since they started, 90 and 80 hours.
    const review = await read("admin", at({ measure: "time_in_stage", stages: ["review"] }));
    expect(review.chart).toBe("dots");
    expect(review.slice).toEqual({ key: "process", name: "Process" });
    expect(review.points.map((p) => p.value).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      10, 80, 90,
    ]);
    expect(review.number).toBe(80);
    expect(review.coverage.note).toMatch(/^Counted over 3 cases you can read now/);
    // A query string carries one stage as a word, and the drill keeps the rows of the group.
    const drilled = await read(
      "admin",
      at({
        measure: "time_in_stage",
        stages: "review",
        drill: { field: "process", op: "any_of", value: [processId] },
      }),
    );
    expect(drilled.total).toBe(3);
    const decision = await read("admin", at({ measure: "time_in_stage", stages: ["decision"] }));
    expect(decision.points.map((p) => [p.case_id, p.value])).toEqual([[returned, 90]]);
    // Both stages: each case's whole time, the move from one to the next counted once.
    const both = await read(
      "admin",
      at({ measure: "time_in_stage", stages: ["review", "decision"] }),
    );
    expect(both.points.find((p) => p.case_id === returned)?.value).toBe(100);
    // A window keeps a case by when it left: the returned case left Review before it.
    const lately = await read(
      "admin",
      at({
        measure: "time_in_stage",
        stages: ["review"],
        since: new Date(end.getTime() - 50 * HOUR).toISOString(),
      }),
    );
    expect(lately.points.map((p) => p.value).sort()).toEqual([80, 90]);
    const never = await read("admin", at({ measure: "time_in_stage", stages: ["no-such-stage"] }));
    expect(never.total).toBe(0);
    expect(never.note).toBe(measures.time_in_stage.empty);
    await expect(read("admin", at({ measure: "time_in_stage" }))).rejects.toMatchObject({
      status: 400,
      message: CHOOSE_A_STAGE,
    });
  });

  it("drills with the slice's own condition, keeping exactly the rows of its group", async () => {
    const whole = await read("admin", at({ measure: "cases", slice: "process" }));
    for (const group of whole.groups) {
      const drilled = await read(
        "admin",
        at({
          measure: "cases",
          slice: "none",
          drill: { field: "process", op: "any_of", value: [group.key] },
        }),
      );
      expect(drilled.total).toBe(group.count);
    }
    const budget = await read(
      "admin",
      at({
        measure: "time_to_decide",
        drill: { field: "requirement", op: "any_of", value: ["documents"] },
      }),
    );
    expect(budget.total).toBe(0);
    expect(budget.note).toBe(measures.time_to_decide.empty);
  });

  it("buckets a date slice and draws a burn-up in weeks", async () => {
    const byDay = await read("admin", at({ measure: "cases", slice: "started", bucket: "day" }));
    expect(byDay.bucket).toBe("day");
    expect(byDay.groups.reduce((n, g) => n + g.count, 0)).toBe(3);
    const burn = await read("admin", at({ measure: "opened_and_closed" }));
    expect(burn.chart).toBe("burn_up");
    expect(burn.series.length).toBeGreaterThan(0);
    const last = burn.series.at(-1);
    expect(last?.opened).toBeGreaterThanOrEqual(last?.closed ?? 0);
  });

  // specRefusal's rules and sentences are the schemas' insights test's; here, that a read answers one.
  it("refuses a spec it cannot read, with specRefusal's sentence", async () => {
    const refused = async (input: Record<string, unknown>) => {
      try {
        await read("admin", input);
      } catch (error) {
        return isServiceError(error) ? error.message : String(error);
      }
      return "answered";
    };
    expect(await refused({ measure: "cases", segment: "started" })).toBe(
      "Cases cannot be split by Started.",
    );
  });

  it("counts only a requester's own cases and says so", async () => {
    const own = await read("requester", { measure: "cases", slice: "none" });
    // The requester started two of the three cases set up above; a live read has no as-of instant.
    expect(own.coverage.note).toBe(
      coverageNote({ subject: "cases", counted: 2, asOf: null, own: true }),
    );
    const all = await read("admin", { measure: "cases", slice: "none" });
    expect(all.coverage.note).toBe(
      coverageNote({ subject: "cases", counted: 3, asOf: null, own: false }),
    );
    expect(own.query_hash).not.toBe(all.query_hash);
  });

  it("answers the same bytes twice as of an instant, and agents' readings are kept as runs", async () => {
    const first = await read("admin", at({ measure: "time_to_decide" }));
    const again = await read("admin", at({ measure: "time_to_decide" }));
    expect(canonical(again)).toBe(canonical(first));
    expect(first.query_run_id).toBeNull();
    const agent = await read("admin", at({ measure: "time_to_decide" }), "mcp:test");
    expect(agent.query_run_id).not.toBeNull();
    const run = await h.run<Run>("get-query-run", "admin", {
      project_id: projectId,
      query_run_id: agent.query_run_id,
    });
    expect(run).toMatchObject({
      why: "agent",
      channel: "mcp:test",
      result_hash: first.result_hash,
    });
  });

  // A guard of the rule that a run is computed afresh with its rows, never read from the cache.
  it("keeps an agent's reading with the rows it counted even when the web read it first", async () => {
    const shown = await read("admin", at({ measure: "decisions", slice: "outcome" }));
    const agent = await read("admin", at({ measure: "decisions", slice: "outcome" }), "mcp:test");
    const run = await h.run<Run>("get-query-run", "admin", {
      project_id: projectId,
      query_run_id: agent.query_run_id,
    });
    expect(run.row_ids).toHaveLength(shown.total);
    expect(run.result_hash).toBe(shown.result_hash);
  });

  it("keeps a run, replays it to the same rows and numbers, and keeps it from a reader without read_all", async () => {
    const shown = await read("admin", at({ measure: "decisions", slice: "outcome" }));
    const kept = await h.run<Run>(
      "keep-query-run",
      "admin",
      { project_id: projectId, measure: "decisions", slice: "outcome", as_of: shown.as_of },
      { channel: "web" },
    );
    expect(kept).toMatchObject({
      why: "kept",
      result_hash: shown.result_hash,
      basis: { read: "all" },
      actor: { name: expect.any(String) },
    });
    expect(kept.row_ids).toHaveLength(2);
    expect(kept.filter_words).toBe("every row");
    const replayed = await h.run<Replayed>(
      "replay-query-run",
      "admin",
      { project_id: projectId, query_run_id: kept.id },
      { channel: "web" },
    );
    expect(replayed).toMatchObject({
      same_rows: true,
      same_numbers: true,
      sentence: replaySentence(
        { added: [], unreadable: [], no_longer_match: [], same_numbers: true },
        2,
        rowNoun("decisions"),
      ),
      run: { replays_run_id: kept.id },
    });
    await expect(
      h.run("get-query-run", "requester", { project_id: projectId, query_run_id: kept.id }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists the decisions a filter keeps, newest first, with evidence opened and the case", async () => {
    const list = await h.run<Decisions>("list-decisions", "admin", {
      project_id: projectId,
      filter: { field: "evidence", op: "any_of", value: ["opened"] },
    });
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({
      case_id: returned,
      requirement_id: "budget",
      outcome: "Approve",
      evidence_opened: 1,
      draft: null,
    });
    const nested = await h.run<Decisions>("list-decisions", "admin", {
      project_id: projectId,
      filter: {
        field: "case",
        op: "matches",
        value: { field: "state", op: "any_of", value: ["active"] },
      },
    });
    expect(nested.items.map((d) => d.decided_at)).toEqual(
      [...nested.items.map((d) => d.decided_at)].sort().reverse(),
    );
    // Each Decision's documents named and opened first, against a count read straight from the rows.
    const every = await h.run<Decisions>("list-decisions", "admin", { project_id: projectId });
    const counted = await h.sql("admin", (tx) =>
      rows<{ id: string; named: number; opened: number }>(
        tx,
        sql`SELECT d.id,
                   (SELECT count(*)::int FROM evidence e WHERE e.id = ANY(d.evidence_ids) AND e.document_version_id IS NOT NULL) AS named,
                   (SELECT count(DISTINCT e.id)::int FROM evidence e JOIN case_opens o ON o.case_id = e.case_id AND o.document_version_id = e.document_version_id
                     WHERE e.id = ANY(d.evidence_ids) AND o.actor_id = d.actor_id AND o.opened_at < d.occurred_at) AS opened
              FROM decisions d WHERE d.project_id = ${projectId}`,
      ),
    );
    const byId = new Map(counted.map((c) => [c.id, c]));
    expect(every.items.length).toBe(counted.length);
    for (const d of every.items)
      expect([d.evidence_named, d.evidence_opened]).toEqual([
        byId.get(d.id)?.named,
        byId.get(d.id)?.opened,
      ]);
    expect(counted.some((c) => c.named > 0 && c.opened > 0)).toBe(true);
    expect(counted.some((c) => c.named > 0 && c.opened === 0)).toBe(true);
  });

  it("keeps a reader's own reading and a View's default for everyone", async () => {
    const row = await h.run<{ insight: unknown }>(
      "set-view-preference",
      "reviewer",
      {
        project_id: projectId,
        view_key: "builtin:active",
        insight: { measure: "time_to_decide", display: "table" },
      },
      { channel: "web" },
    );
    expect(row.insight).toEqual({ measure: "time_to_decide", display: "table" });
  });

  it("lists the requirements a drill on requirements lands on, each as the filter judged it", async () => {
    const insight = await read("admin", at({ measure: "requirements" }));
    const budget = insight.groups.find((g) => g.key === "budget");
    const overdue = budget?.segments.find((s) => s.key === "overdue")?.count ?? 0;
    const list = await h.run<z.output<typeof listRequirements.output>>(
      "list-requirements",
      "admin",
      {
        project_id: projectId,
        as_of: end.toISOString(),
        filter: {
          and: [
            { field: "requirement", op: "any_of", value: ["budget"] },
            { field: "timeliness", op: "any_of", value: ["overdue"] },
          ],
        },
      },
    );
    expect(list.total).toBe(overdue);
    expect(
      list.items.every((r) => r.timeliness === "overdue" && r.requirement_name === "Budget review"),
    ).toBe(true);
    expect(list.filter_words).toContain("On time or late");
  });

  it("lists what needs a look first: open past due, open by due time, not started, then closed (CL-6)", async () => {
    const list = await h.run<z.output<typeof listRequirements.output>>(
      "list-requirements",
      "admin",
      { project_id: projectId, limit: 50 },
    );
    const rank = (r: (typeof list.items)[number]) => urgency(r.status, r.timeliness, r.due_at);
    const ranks = list.items.map(rank);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    // Within the open, by due time; within the closed, the most recent first.
    const dueOpen = list.items.filter((r) => rank(r) === 1).map((r) => r.due_at as string);
    expect(dueOpen).toEqual([...dueOpen].sort());
    const closed = list.items.filter((r) => rank(r) === 4).map((r) => r.closed_at ?? "");
    expect(closed).toEqual([...closed].sort().reverse());
    // An open one says whom it waits on, short, and a closed one nothing.
    const open = list.items.find((r) => r.status === "open");
    expect(open?.waiting_on_short).toBe("Finance role");
    expect(list.items.find((r) => rank(r) === 4)?.waiting_on_short ?? null).toBeNull();
    // Paged, the order holds across the cursor.
    const first = await h.run<z.output<typeof listRequirements.output>>(
      "list-requirements",
      "admin",
      { project_id: projectId, limit: 2 },
    );
    const second = await h.run<z.output<typeof listRequirements.output>>(
      "list-requirements",
      "admin",
      { project_id: projectId, limit: 2, cursor: first.next_cursor ?? undefined },
    );
    expect([...first.items, ...second.items].map((r) => r.id)).toEqual(
      list.items.slice(0, 4).map((r) => r.id),
    );
  });

  // Last, since it takes the reviewer's read_all away.
  it("replays as the person replaying, telling rows they cannot read from rows no longer matching (SA-3)", async () => {
    const shown = await read("reviewer", at({ measure: "cases", slice: "none" }));
    expect(shown.total).toBe(3);
    const kept = await h.run<Run>(
      "keep-query-run",
      "reviewer",
      { project_id: projectId, measure: "cases", slice: "none", as_of: shown.as_of },
      { channel: "web" },
    );
    // Every grant that reads all cases goes: the reviewer keeps only the cases they took part in.
    const grants = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT rg.id FROM role_grants rg JOIN members m ON m.id = rg.member_id JOIN roles r ON r.id = rg.role_id
             WHERE m.actor_id = ${h.people.reviewer.id} AND rg.revoked_at IS NULL
               AND 'project.cases.read_all' = ANY(r.permissions)`,
      ),
    );
    for (const g of grants) await h.run("revoke-role", "admin", { role_grant_id: g.id });
    // They stay in the Project, as a requester, who reads the cases they took part in.
    const { items: roles } = await h.run<{ items: { id: string; name: string }[] }>(
      "list-roles",
      "admin",
      {},
    );
    await h.run("grant-role", "admin", {
      member_id: h.people.reviewer.memberId,
      role_id: roles.find((r) => r.name === "Requester")?.id,
      project_id: projectId,
    });
    // An administrator, who reads every case, replays the reviewer's run as themself: the same rows,
    // never the reviewer's access lent to them or theirs to the reviewer.
    const byAdmin = await h.run<Replayed>(
      "replay-query-run",
      "admin",
      { project_id: projectId, query_run_id: kept.id },
      { channel: "web" },
    );
    expect(byAdmin).toMatchObject({
      same_rows: true,
      run: { basis: { actor_id: h.people.admin.id } },
    });
    const replayed = await h.run<Replayed>(
      "replay-query-run",
      "reviewer",
      { project_id: projectId, query_run_id: kept.id },
      { channel: "web" },
    );
    expect(replayed.same_rows).toBe(false);
    expect(replayed.unreadable.length).toBeGreaterThan(0);
    expect([...replayed.unreadable, ...replayed.no_longer_match].sort()).toEqual(
      [...replayed.removed].sort(),
    );
    expect(replayed.sentence).toMatch(
      /^Replayed: \d+ cases? counted then (is|are) not readable now/,
    );
    // The stored run is unchanged: it stays the proof.
    const again = await h.run<Run>("get-query-run", "admin", {
      project_id: projectId,
      query_run_id: kept.id,
    });
    expect(again.row_ids).toEqual(kept.row_ids);
  });

  it("names a requirement added by command by its own name, never its key (CL-2)", async () => {
    const caseId = await started();
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      reason: "The vendor holds this price until Friday.",
      requirement: {
        id: "expedited-sign-off",
        name: "Expedited sign-off",
        kind: "review",
        satisfiedBy: { any: true },
        assignment: { role: "Approver" },
      },
    });
    const list = await h.run<z.output<typeof listRequirements.output>>(
      "list-requirements",
      "admin",
      {
        project_id: projectId,
        filter: { field: "requirement", op: "any_of", value: ["expedited-sign-off"] },
      },
    );
    expect(list.items.map((r) => r.requirement_name)).toEqual(["Expedited sign-off"]);
    expect(list.items[0]?.waiting_on_short).toBe("Approver role");
    // An Insight's group of it says its name too, never its key (clarity critique, lists).
    const insight = await read("admin", { measure: "requirements" });
    expect(insight.groups.find((g) => g.key === "expedited-sign-off")?.name).toBe(
      "Expedited sign-off",
    );
  });
});
