import { canonical } from "@ofrecord/engine";
import type { CaseDetail, ProcessDefinition } from "@ofrecord/schemas";
import type { getProcessHealth } from "@ofrecord/schemas/contracts/processes";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { createHarness, type Harness, hasDatabase, type Person } from "../testing/harness.ts";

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

  const health = (person: Person, asOf = end) =>
    h.run<Health>("get-process-health", person, {
      project_id: projectId,
      process_id: processId,
      as_of: asOf.toISOString(),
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
    await submit(returned);
    wait(4);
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
    await h.close();
  });

  it("measures spans by nearest rank, open and overdue, returns, and waiting, the same bytes twice", async () => {
    const first = await health("admin");
    expect(canonical(await health("admin"))).toBe(canonical(first));
    const of = (id: string) => first.totals.requirements.find((r) => r.requirement_id === id);
    expect(first.totals.cases).toBe(3);
    expect(of("documents")).toEqual({
      requirement_id: "documents",
      requirement_name: "Quote and justification",
      satisfied: 3,
      hours_to_satisfy: { median: 2, p90: 10 },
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
      open: 0,
    });
    expect(first.totals.stages).toEqual([
      { stage_id: "review", stage_name: "Review", cases_waiting: 2 },
      { stage_id: "decision", stage_name: "Decision", cases_waiting: 1 },
    ]);
    expect(first.by_version.map((v) => [v.version_number, v.cases])).toEqual([[1, 3]]);
  });

  it("counts only the cases the caller can see", async () => {
    const own = await health("requester");
    expect(own.totals.cases).toBe(2);
    expect(own.totals.requirements.find((r) => r.requirement_id === "documents")?.open).toBe(0);
    expect(own.totals.stages.find((s) => s.stage_id === "review")?.cases_waiting).toBe(1);
  });

  it("counts a deadline from the first opening, so a return past it reads overdue as on the case page", async () => {
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const { definition } = current_version;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "documents" ? { ...r, deadlineHours: 4 } : r,
        ),
      },
    });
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
});
