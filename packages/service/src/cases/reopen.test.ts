import type { CaseDetail, ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  type PurchaseRequest,
  refusedWith,
  untilWaiting,
} from "../testing/harness.ts";

type Answer = CaseDetail & { history_id: string | null };
type Entry = { command: string; sentence: string; detail: { changed_attributes?: string[] } };

const MINUTE = 60_000;

/**
 * `reopen-case` (docs/case-model.md, Case lifecycle), and the two Requirement fields that landed
 * beside it (docs/process-definition.md, Requirements and Discretionary Requirements): what the
 * service resolves for the engine and writes back.
 */
describe.skipIf(!hasDatabase())("reopen-case, requires.forms, and plannableBy", () => {
  let h: Harness;
  let purchase: PurchaseRequest & { processId: string };
  beforeAll(async () => {
    h = await createHarness();
    purchase = (await h.installPurchaseRequest()) as typeof purchase;
  });
  afterAll(async () => {
    await h.close();
  });

  const at = (caseId: string) => ({ project_id: purchase.projectId, case_id: caseId });
  const openAssignments = (caseId: string, requirementId: string) =>
    h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT a.id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND cr.requirement_id = ${requirementId} AND a.status = 'open'`,
      ),
    );
  const history = async (caseId: string) =>
    (await h.run<{ items: Entry[] }>("get-case-history", "admin", at(caseId))).items;

  it("reopen-case clears final_state and opens assignments", async () => {
    const started = await h.purchaseToApproval();
    const caseId = started.case.id;
    const rejected = await h.decide<Answer>("approver", caseId, "approval", "Reject", {
      rationale: "Too much.",
    });
    expect(rejected.case.final_state).toBe("rejected");
    expect(await openAssignments(caseId, "approval")).toEqual([]);
    h.clock.advance(MINUTE);
    const before = h.clock.now();
    h.clock.advance(MINUTE);
    const reopened = await h.run<Answer>("reopen-case", "admin", {
      ...at(caseId),
      reason: "A second quote came in.",
    });
    expect([reopened.case.final_state, reopened.case.ended_at]).toEqual([null, null]);
    const approval = reopened.evaluation.requirements.find((r) => r.id === "approval");
    expect(approval?.status).toBe("open");
    expect(await openAssignments(caseId, "approval")).toHaveLength(1);
    expect((await history(caseId)).at(-1)?.sentence).toBe(
      "You reopened the case through the API: A second quote came in.",
    );
    // As of before the reopening, the case row reads ended.
    const then = await h.run<CaseDetail>("get-case", "admin", {
      ...at(caseId),
      as_of: before.toISOString(),
    });
    expect(then.case.final_state).toBe("rejected");
    await expect(
      h.run("reopen-case", "admin", { ...at(caseId), reason: "Again." }),
    ).rejects.toSatisfy(refusedWith("not-ended"));
    await expect(
      h.run("reopen-case", "requester", { ...at(caseId), reason: "Again." }),
    ).rejects.toSatisfy(refusedWith("not-permitted"));
  });

  it("records the attributes that changed while the case was ended, so a decision reading one is reconfirmed", async () => {
    const started = await h.purchaseToApproval();
    const caseId = started.case.id;
    await h.run("close-case", "admin", { ...at(caseId), reason: "Paused." });
    h.clock.advance(MINUTE);
    await h.run("update-record", "requester", {
      record_id: started.case.record_id,
      values: { amount: { amount: "40000", currency: "USD" } },
    });
    h.clock.advance(MINUTE);
    const reopened = await h.run<Answer>("reopen-case", "admin", {
      ...at(caseId),
      reason: "Resumed.",
    });
    const legal = reopened.evaluation.requirements.find((r) => r.id === "legal");
    expect(legal?.status).toBe("needs_reconfirmation");
    const entry = (await history(caseId)).at(-1);
    expect(entry?.detail.changed_attributes).toEqual(["amount"]);
    expect(entry?.sentence).toBe(
      "You reopened the case through the API: Resumed. Amount changed while the case was ended.",
    );
  });

  it("reads the record under its lock, so an update committed while the reopen waits is recorded", async () => {
    const started = await h.purchaseToApproval();
    const caseId = started.case.id;
    const recordId = started.case.record_id;
    await h.run("close-case", "admin", { ...at(caseId), reason: "Paused." });
    h.clock.advance(MINUTE);
    const held = Promise.withResolvers<void>();
    const isLocked = Promise.withResolvers<void>();
    const holding = h.sql("admin", async (tx) => {
      await tx.execute(sql`SELECT 1 FROM records WHERE id = ${recordId} FOR UPDATE`);
      isLocked.resolve();
      await held.promise;
    });
    await isLocked.promise;
    const update = h.run("update-record", "requester", {
      record_id: recordId,
      values: { amount: { amount: "40000", currency: "USD" } },
    });
    await untilWaiting(h, sql`wait_event_type = 'Lock'`);
    // The reopen waits behind the update for the record before it locks the case.
    const reopen = h.run("reopen-case", "admin", { ...at(caseId), reason: "Resumed." });
    await untilWaiting(h, sql`wait_event_type = 'Lock'`, 2);
    await h.sql("admin", (tx) =>
      tx.execute(sql`SELECT 1 FROM cases WHERE id = ${caseId} FOR SHARE NOWAIT`),
    );
    held.resolve();
    await Promise.all([holding, update, reopen]);
    expect((await history(caseId)).at(-1)?.detail.changed_attributes).toEqual(["amount"]);
  });

  it("names the form a requirement asks for, and a plannableBy role adds it", async () => {
    const { current_version } = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: purchase.projectId, process_id: purchase.processId },
    );
    const { definition } = current_version;
    await h.run("save-process-version", "admin", {
      project_id: purchase.projectId,
      process_id: purchase.processId,
      definition: {
        ...definition,
        requirements: [
          ...definition.requirements,
          {
            id: "vendor-check",
            name: "Vendor check",
            kind: "submission",
            discretionary: true,
            plannableBy: ["Requester"],
            satisfiedBy: { any: true },
            assignment: { role: "Requester" },
            requires: { forms: ["purchase-request"] },
          },
        ],
      },
    });
    const started = await h.startPurchase({ amount: "100" });
    const caseId = started.case.id;
    const add = { ...at(caseId), requirement_id: "vendor-check", reason: "New vendor." };
    await expect(h.run("add-requirement", "reviewer", add)).rejects.toSatisfy(
      refusedWith("not-permitted"),
    );
    const added = await h.run<Answer>("add-requirement", "requester", add);
    const check = () => added.evaluation.requirements.find((r) => r.id === "vendor-check");
    expect(check()?.evidence.missing).toEqual(["The Purchase request form response is missing."]);
    const read = await h.run<CaseDetail>("get-case", "requester", at(caseId));
    const answered = await h.run<Answer>("add-evidence", "requester", {
      ...at(caseId),
      kind: "form_response",
      form_response_id: read.case.intake_form_response_id,
      requirement_id: "vendor-check",
    });
    expect(
      answered.evaluation.requirements.find((r) => r.id === "vendor-check")?.evidence.missing,
    ).toEqual([]);
  });
});
