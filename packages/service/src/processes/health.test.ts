import { canonical } from "@ofrecord/engine";
import type { CaseDetail } from "@ofrecord/schemas";
import type { getProcessHealth } from "@ofrecord/schemas/contracts/processes";
import { UNDO_HOLD_MS } from "@ofrecord/schemas/undo";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError } from "../errors.ts";
import { rows } from "../session/index.ts";
import { bindQuote } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";
import { processHealth } from "./health.ts";

type Health = z.output<typeof getProcessHealth.output>;

const HOUR = 3_600_000;

/**
 * Process health (docs/assisted-submission.md, Process health): spans from opened to satisfied by
 * nearest rank, what is open and overdue, how often a Requirement is returned and for what, and
 * where cases wait, as of an instant, over the cases the caller can see.
 */
describe.skipIf(!hasDatabase())("process health", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let end: Date;

  let start: Date;

  const health = (person: Person, asOf = end, since?: Date) =>
    h.run<Health>("get-process-health", person, {
      project_id: projectId,
      process_id: processId,
      as_of: asOf.toISOString(),
      ...(since ? { since: since.toISOString() } : {}),
    });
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
    start = h.clock.now();
    // Submitted in 2 hours, returned with asks, submitted again in 1, and reviewed 8 hours after it opened.
    const returned = await started();
    wait(2);
    await submit(returned);
    wait(3);
    await h.decide("reviewer", returned, "budget", "Return", {
      rationale: "The quote is old.",
      asks: [
        { about: { document: "quote" }, origin: "named" },
        { about: { other: true }, origin: "named", text: "Say who signs." },
      ],
    });
    wait(1);
    // The Return's document ask is answered by a new quote, new bytes, before the second submission.
    const newQuote = await bindQuote(h, returned, "Quote, updated after the Return");
    await submit(returned);
    // The reviewer opens the new quote after the Return and before the approval.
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
    // Submitted in 10 hours, then its budget review left open past its 72 hours.
    const late = await started();
    wait(10);
    await submit(late);
    // Started by the admin and never submitted.
    await h.startPurchase({ amount: "100", by: "admin" });
    wait(80);
    end = h.clock.now();
  });
  afterAll(async () => {
    await h?.close();
  });

  it("measures spans by nearest rank, open and overdue, returns, and waiting, the same bytes twice", async () => {
    const first = await health("admin");
    expect(canonical(await health("admin"))).toBe(canonical(first));
    const of = (id: string) => first.totals.requirements.find((r) => r.requirement_id === id);
    expect(first.totals.cases).toBe(3);
    // What it counts over, in the words of every case query's coverage (`coverageNote`).
    expect(first.coverage).toMatch(
      /^Counted over 3 cases you can read now, as of .+\. Decisions by people on review and approval steps\.$/,
    );
    expect(of("documents")).toEqual({
      requirement_id: "documents",
      requirement_name: "Quote",
      satisfied: 3,
      hours_to_satisfy: { median: 2, p90: 10 },
      hours_to_decide: { median: 2, p90: 10 },
      open: 1,
      open_hours: { median: 80, p90: 80, longest: 80 },
      overdue: 0,
      returnable: true,
      submitted: 2,
      returned_at_least_once: 1,
      returned_share: 0.5,
      top_asks: [
        { about: { document: "quote" }, label: "Quote", count: 1 },
        { about: { other: true }, label: "Something else", count: 1 },
      ],
    });
    expect(of("budget")).toMatchObject({
      satisfied: 1,
      hours_to_satisfy: { median: 8, p90: 8 },
      // 3 hours to the Return, then 4 from the second submission to the approval.
      hours_to_decide: { median: 3, p90: 4 },
      open: 1,
      open_hours: { longest: 80 },
      overdue: 1,
      returnable: false,
      submitted: null,
      top_asks: null,
    });
    expect(of("legal")).toMatchObject({
      satisfied: 0,
      hours_to_satisfy: { median: null, p90: null },
      hours_to_decide: { median: null, p90: null },
      open: 0,
    });
    expect(first.totals.stages).toEqual([
      { stage_id: "review", stage_name: "Review", cases_waiting: 2 },
      { stage_id: "decision", stage_name: "Decision", cases_waiting: 1 },
    ]);
    expect(first.by_version.map((v) => [v.version_number, v.cases])).toEqual([[1, 3]]);
  });

  it("measures the judgements: hours to decide, cases returned, and evidence opened before deciding", async () => {
    const { totals, by_version } = await health("admin");
    const measures = {
      judgements: 2,
      hours_to_decide: { median: 3, p90: 4 },
      cases_judged: 1,
      cases_returned: 1,
      returned_share: 1,
      naming_evidence: 2,
      // Opened after the Return, so it counts for the approval alone.
      opened_evidence: 1,
      opened_evidence_share: 0.5,
      citing_page: 0,
      drafts: {
        sent_as_is: 0,
        edited: 0,
        discarded: 0,
        hours_to_resolve: { median: null, p90: null },
      },
    };
    expect(totals.measures).toEqual(measures);
    expect(by_version[0]?.measures).toEqual(measures);
  });

  it("says what changed: the weeks since against as many before, each judgement in the window it was made", async () => {
    const since = new Date(start.getTime() + 6 * HOUR);
    const { changed } = await health("admin", end, since);
    const length = end.getTime() - since.getTime();
    expect(changed.since).toBe(since.toISOString());
    expect(changed.before).toMatchObject({
      from: new Date(since.getTime() - length).toISOString(),
      to: since.toISOString(),
      judgements: 1,
      hours_to_decide: { median: 3, p90: 3 },
      cases_judged: 1,
      cases_returned: 1,
      returned_share: 1,
      opened_evidence_share: 0,
    });
    expect(changed.after).toMatchObject({
      from: since.toISOString(),
      to: end.toISOString(),
      judgements: 1,
      hours_to_decide: { median: 4, p90: 4 },
      cases_judged: 1,
      cases_returned: 0,
      returned_share: 0,
      opened_evidence: 1,
      opened_evidence_share: 1,
    });
    // By default the last four weeks, against the four before: nothing was judged before them.
    const plain = await health("admin");
    expect(plain.changed.since).toBe(new Date(end.getTime() - 28 * 24 * HOUR).toISOString());
    expect(plain.changed.before).toMatchObject({
      judgements: 0,
      hours_to_decide: { median: null, p90: null },
      cases_judged: 0,
      returned_share: null,
      opened_evidence_share: null,
    });
    expect(plain.changed.after).toMatchObject({ judgements: 2, cases_returned: 1 });
  });

  // Diff review 4: as long a window before a since from year 1 would start before year 1, which no
  // instant an answer carries may (quality schemas A-17); it starts at year 1, the input's own bound.
  it("starts the window before an early since at year 1", async () => {
    const { changed } = await health("admin", end, new Date("0001-01-01T00:00:00Z"));
    expect(changed.before).toMatchObject({
      from: "0001-01-01T00:00:00.000Z",
      to: "0001-01-01T00:00:00.000Z",
    });
  });

  it("refuses a since that is not before as of", async () => {
    const refused = await health("admin", end, end).catch((e: unknown) => e);
    expect(isServiceError(refused, "invalid")).toBe(true);
  });

  it("counts only the cases the caller can see", async () => {
    const own = await health("requester");
    expect(own.totals.cases).toBe(2);
    expect(own.totals.requirements.find((r) => r.requirement_id === "documents")?.open).toBe(0);
    expect(own.totals.stages.find((s) => s.stage_id === "review")?.cases_waiting).toBe(1);
  });

  it("counts a deadline from the first opening, so a return past it reads overdue as on the case page", async () => {
    await h.reviseProcess((definition) => ({
      ...definition,
      requirements: definition.requirements.map((r) =>
        r.id === "documents" ? { ...r, deadlineHours: 4 } : r,
      ),
    }));
    const caseId = await started();
    wait(1);
    await submit(caseId);
    wait(2);
    await h.decide("reviewer", caseId, "budget", "Return", { rationale: "The quote is old." });
    wait(2);
    const read = await h.run<CaseDetail>("get-case", "admin", {
      project_id: projectId,
      case_id: caseId,
    });
    const documents = read.evaluation.requirements.find((r) => r.id === "documents");
    expect([documents?.status, documents?.overdue]).toEqual(["open", true]);
    const after = await health("admin", h.clock.now());
    expect(after.by_version.map((v) => [v.version_number, v.requirements[0]?.overdue])).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });

  it("health counts a reopened case as waiting in its stage", async () => {
    const caseId = await started();
    const at = { project_id: projectId, case_id: caseId };
    await h.run("close-case", "admin", { ...at, reason: "Paused." });
    wait(1);
    const waiting = async () =>
      (await health("admin", h.clock.now())).totals.stages.find((s) => s.stage_id === "review")
        ?.cases_waiting;
    const closed = await waiting();
    await h.run("reopen-case", "admin", { ...at, reason: "Resumed." });
    wait(1);
    expect(await waiting()).toBe((closed ?? 0) + 1);
  });
  it("counts the fates of Wave 5 Drafts on its cases for every reader, never an open one", async () => {
    wait(1);
    const mcp = { channel: "mcp:claude-code" as const };
    const web = { channel: "web" as const };
    const drafted = async () => {
      const c = await h.purchaseToApproval();
      const at = { project_id: projectId, case_id: c.case.id };
      const made = await h.runFull<{ draft: { id: string } }>(
        "decide",
        "approver",
        { ...at, requirement_id: "approval", outcome: "Approve", rationale: "In budget." },
        mcp,
      );
      return { at, id: made.body.draft.id };
    };
    type Read = { input: Record<string, unknown>; base_version: number | null };
    const send = async (id: string, input?: Record<string, unknown>) => {
      const read = await h.run<Read>("get-draft", "approver", { draft_id: id }, web);
      await h.run(
        "send-draft",
        "approver",
        { draft_id: id, input: input ?? read.input, base_version: read.base_version },
        web,
      );
    };
    const asIs = await drafted();
    await send(asIs.id);
    const edited = await drafted();
    const read = await h.run<Read>("get-draft", "approver", { draft_id: edited.id }, web);
    const amended = { ...read.input, rationale: "The quote is current." };
    await h.run("update-draft", "approver", { draft_id: edited.id, input: amended }, web);
    await send(edited.id, amended);
    const discarded = await drafted();
    await h.run("discard-draft", "approver", { draft_id: discarded.id }, web);
    // A discard is counted once its Undo window passed (eow-c C8).
    h.clock.advance(UNDO_HOLD_MS);
    await h.drain();
    await h.runFull("create-comment", "approver", { case_id: asIs.at.case_id, body: "Open." }, mcp);
    wait(1);
    const now = h.clock.now();
    // Their instants are the database's, so they are read whole rather than in the test clock's windows.
    for (const person of ["approver", "admin", "requester"] as const) {
      const { drafts } = (await health(person, now)).totals.measures;
      expect(drafts, person).toMatchObject({ sent_as_is: 1, edited: 1, discarded: 1 });
      expect(drafts.hours_to_resolve.median, person).toBeGreaterThanOrEqual(0);
    }
    const kept = await h.sql("admin", (tx) =>
      rows<{ outcome: string; drafted_via: string }>(
        tx,
        sql`SELECT outcome, drafted_via FROM draft_outcomes WHERE draft_id = ${discarded.id}`,
      ),
    );
    expect(kept).toEqual([{ outcome: "discarded", drafted_via: "mcp:claude-code" }]);
  });

  it("reads the cases in pages and adds them up to the figures of one read", async () => {
    // Quality service H-13: health reads a Process's cases a page at a time, never its whole
    // history at once. One case a page splits every case the tests above made.
    const now = h.clock.now();
    const input = {
      project_id: projectId,
      process_id: processId,
      as_of: now,
      since: new Date(start.getTime() + HOUR),
    };
    for (const person of ["admin", "requester"] as const) {
      const [whole, paged] = await h.sql(person, async (tx) => [
        await processHealth({ tx, now }, input, 1_000),
        await processHealth({ tx, now }, input, 1),
      ]);
      expect(whole?.totals.cases, person).toBeGreaterThan(1);
      expect(canonical(paged), person).toBe(canonical(whole));
      expect(canonical(whole), person).toBe(canonical(await health(person, now, input.since)));
    }
  });
});
