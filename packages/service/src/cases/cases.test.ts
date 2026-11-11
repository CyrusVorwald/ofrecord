import { findings as finding, noOneCanAct, refusals } from "@ofrecord/engine";
import { purchaseRequest } from "@ofrecord/engine/fixtures/purchase-request";
import type { PreviewResult, Requirement } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { isServiceError, type ServiceError } from "../errors.ts";
import type { CallerContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import {
  createHarness,
  type Harness,
  hasDatabase,
  inlineReview,
  isClean,
  isNotFound,
  refusedWith,
  type StartedCase,
} from "../testing/harness.ts";
import { projectionReport, repairProjections } from "./projections.ts";

type CommandResult = StartedCase;
type Evaluation = StartedCase["evaluation"];
type Preview = z.infer<typeof PreviewResult>;

const status = (e: Evaluation, id: string) => e.requirements.find((r) => r.id === id)?.status;

describe.skipIf(!hasDatabase())("cases", () => {
  let h: Harness;
  /** The Admin acting now, as a repair records it. */
  const adminScope = () => ({
    organizationId: h.organization.organizationId,
    actorId: h.people.admin.id,
    now: h.clock.now(),
  });
  let projectId: string;
  let processId: string;
  let processVersionId: string;
  let c: CommandResult;

  beforeAll(async () => {
    h = await createHarness();
    const installed = await h.installPurchaseRequest();
    projectId = installed.projectId;
    processId = installed.processId;
    processVersionId = installed.processVersionId;
  });
  afterAll(async () => {
    await h?.close();
  });

  it("starts a case from inline intake values, creating the record and the intake response", async () => {
    c = await h.run<CommandResult>("start-case", "requester", {
      project_id: projectId,
      process_id: processId,
      intake_values: {
        amount: { amount: "30000.00", currency: "USD" },
        item: "Laptops Inc",
        vendor: "Laptops Inc",
        urgent: false,
        category: { option_id: "equipment" },
        reason: "Replacement laptops",
      },
    });
    expect(c.case.number).toBe(1);
    expect(c.case.version).toBe(1);
    expect(c.history_id).toBeTruthy();
    expect(c.xid).toBeTruthy();
    expect(status(c.evaluation, "documents")).toBe("open");
    expect(status(c.evaluation, "budget")).toBe("blocked");
    expect(status(c.evaluation, "legal")).toBe("blocked");
    expect(status(c.evaluation, "approval")).toBe("blocked");
    expect(c.evaluation.stages.find((s) => s.id === "review")?.status).toBe("active");
    const record = await h.run<{ items: { values: Record<string, unknown> }[] }>(
      "get-records-by-ids",
      "requester",
      { ids: [c.case.record_id] },
    );
    expect(record.items[0]?.values.vendor).toBe("Laptops Inc");
    const listed = await h.run<{
      items: { id: string; title: string; process_name: string; summary: unknown }[];
    }>("list-cases", "reviewer", { project_id: projectId });
    expect(listed.items[0]).toMatchObject({
      title: "Laptops Inc",
      process_name: "Purchase request",
    });
    expect(listed.items[0]?.summary).toEqual({
      active_stages: [{ id: "review", name: "Review" }],
      // The reviewer takes no part in the case yet, so does not follow it.
      following: false,
      // Nor did they start it, and they do not manage assignments, so they may not remind.
      may_remind: false,
      open_requirements: [
        {
          id: "documents",
          name: "Quote",
          due_at: null,
          due_text: null,
          due_short: null,
          overdue: false,
          waiting_on_actor_ids: [],
          waiting_on_role: "Requester",
          // The reviewer does not hold the Requester role.
          waiting_on_you: false,
          waiting_on: "waiting on anyone with the Requester role",
          waiting_on_short: "Requester role",
          no_one_able: false,
          no_one_able_reason: null,
        },
      ],
      overdue: false,
    });
    await expect(
      h.run("start-case", "requester", { project_id: projectId, process_id: processId }),
    ).rejects.toSatisfy(
      // The shared schema words the issue, and its own test pins it: here, where it lands.
      (e) =>
        isServiceError(e, "invalid") &&
        JSON.stringify((e.details.issues as { path: unknown[] }[])[0]?.path) ===
          JSON.stringify(["intake_values"]),
    );
  });

  it("binds documents, decides the submission, and opens the reviews with a deadline job", async () => {
    const quote = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      versions: 2,
    });
    const justification = await h.seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
    });
    // A Version that is not the Document's current one is stale but may still be bound; a received one may not.
    const bound = await h.run<CommandResult>("add-evidence", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      kind: "document",
      document_version_id: quote.versionIds[0],
      requirement_id: "documents",
    });
    expect(bound.case.version).toBe(2);
    // The same Version bound again is refused, and the Case keeps one item of it (api T:T-5).
    const twice = await h
      .run("add-evidence", "requester", {
        project_id: projectId,
        case_id: c.case.id,
        kind: "document",
        document_version_id: quote.versionIds[0],
        requirement_id: "documents",
      })
      .catch((e: unknown) => e);
    expect(refusedWith("evidence-already-added")(twice)).toBe(true);
    expect((twice as ServiceError).details.refusal).toEqual(
      refusals.evidenceAlreadyAdded("Quote", "Quote"),
    );
    const held = await h.sql("admin", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM evidence WHERE case_id = ${c.case.id} AND document_version_id = ${quote.versionIds[0]}`,
      ),
    );
    expect(held).toEqual([{ n: 1 }]);
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      kind: "document",
      document_version_id: justification.versionIds[0],
      requirement_id: "documents",
    });
    const submitted = await h.decide<CommandResult>("requester", c.case.id, "documents", "Submit");
    expect(status(submitted.evaluation, "documents")).toBe("satisfied");
    expect(status(submitted.evaluation, "budget")).toBe("open");
    expect(status(submitted.evaluation, "legal")).toBe("open");
    const jobs = await h.sql("admin", (tx) =>
      rows<{ kind: string; key: string; run_at: Date }>(
        tx,
        // Budget review's: Legal review and Approval, due in business days, have their own.
        sql`SELECT kind, key, run_at FROM jobs WHERE kind = 'deadline'
              AND payload->>'case_requirement_id' IN (SELECT id::text FROM case_requirements WHERE requirement_id = 'budget')
            ORDER BY created_at`,
      ),
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.key).toMatch(/^deadline:/);
    expect(new Date(jobs[0]?.run_at as Date).getTime()).toBe(
      h.clock.now().getTime() + 72 * 3_600_000,
    );
    const mine = await h.run<{
      items: { requirement_id: string; assignee_actor_id: string | null }[];
    }>("list-assignments", "reviewer", { mine: true });
    expect(mine.items.map((a) => a.requirement_id).sort()).toEqual(["budget", "legal"]);
    const assignment = await h.run<{
      assignment: { requirement_id: string };
      requirement: { name: string };
    }>("get-assignment", "reviewer", {
      assignment_id: (
        await h.run<{ items: { id: string }[] }>("list-assignments", "reviewer", {
          case_id: c.case.id,
        })
      ).items[0]?.id,
    });
    expect(assignment.requirement.name).toBeTruthy();
  });

  it("explains why the caller may act on each requirement, and says nothing where they may not", async () => {
    const fresh = await h.startPurchase({ amount: "500" });
    const explained = await h.run<{
      requirements: { id: string; actions: string[]; why_you_may_act: string | null }[];
      ended_sentence: string | null;
    }>("explain-case", "requester", { project_id: projectId, case_id: fresh.case.id });
    expect(explained.ended_sentence).toBeNull();
    const documents = explained.requirements.find((r) => r.id === "documents");
    expect(documents?.why_you_may_act).toMatch(/^You hold the Requester role in .+\.$/);
    for (const r of explained.requirements.filter((r) => r.actions.length === 0)) {
      expect(r.why_you_may_act, r.id).toBeNull();
    }
  });

  it("previews a decision with its confirmation text and writes nothing", async () => {
    const preview = await h.run<Preview>(
      "decide",
      "reviewer",
      { project_id: projectId, case_id: c.case.id, requirement_id: "budget", outcome: "Approve" },
      { dryRun: true },
    );
    expect(preview.dry_run).toBe(true);
    expect(preview.confirmation).toBe(
      "Approve satisfies Budget review. Waiting on you for Legal review.",
    );
    const after = await h.run<{ case: { version: number } }>("get-case", "reviewer", {
      project_id: projectId,
      case_id: c.case.id,
    });
    expect(after.case.version).toBe(4);
  });

  it("names the requirement a new version asks to reconfirm, since add-evidence's template names the document", async () => {
    const started = await h.startPurchase({ amount: "30000", vendor: "Reconfirm by name" });
    const { quote } = await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    const next = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      documentId: quote.documentId,
    });
    const preview = await h.run<Preview>(
      "add-evidence",
      "requester",
      {
        project_id: projectId,
        case_id: started.case.id,
        kind: "document",
        document_version_id: next.versionIds.at(-1),
        requirement_id: "documents",
      },
      { dryRun: true },
    );
    expect(preview.confirmation).toBe(
      "Adding Quote requires Quote to reconfirm. Waiting on you for Quote.",
    );
  });

  it("refuses an ineligible decider with a plain reason and records the refusal in the audit log", async () => {
    await expect(
      h.decide<CommandResult>("approver", c.case.id, "budget", "Approve"),
    ).rejects.toSatisfy(refusedWith("not-eligible"));
    const audits = await h.sql("admin", (tx) =>
      rows<{ kind: string; detail: { code: string } }>(
        tx,
        sql`SELECT kind, detail FROM audit_events WHERE kind = 'command_refused'`,
      ),
    );
    expect(audits.map((a) => a.detail.code)).toContain("not-eligible");
    await expect(
      h.decide<CommandResult>("reviewer", c.case.id, "budget", "Approve", { expected_version: 1 }),
    ).rejects.toSatisfy(
      (e) =>
        isServiceError(e, "conflict") &&
        (e.details.current as { case: { version: number } }).case.version === 4,
    );
  });

  it("serializes racing decisions under the case lock and replays an idempotent repeat", async () => {
    await h.grantRole("approver", "Finance");
    const [a, b] = await Promise.all([
      h.decide<CommandResult>("reviewer", c.case.id, "budget", "Approve", { rationale: "   " }),
      h.decide<CommandResult>("approver", c.case.id, "budget", "Approve"),
    ]);
    expect(new Set([a.case.version, b.case.version]).size).toBe(2);
    // A reason of only spaces is no reason, and is not stored.
    const stored = await h.sql("admin", (tx) =>
      rows<{ rationale: string | null }>(
        tx,
        sql`SELECT rationale FROM decisions WHERE history_id = ${a.history_id}`,
      ),
    );
    expect(stored).toEqual([{ rationale: null }]);
    expect(status(a.evaluation, "budget")).toBe("satisfied");
    expect(status(b.evaluation, "budget")).toBe("satisfied");
    const key = `decide-legal-${Date.now()}`;
    const first = await h.runFull(
      "decide",
      "reviewer",
      { project_id: projectId, case_id: c.case.id, requirement_id: "legal", outcome: "Approve" },
      { idempotencyKey: key },
    );
    const again = await h.runFull(
      "decide",
      "reviewer",
      { project_id: projectId, case_id: c.case.id, requirement_id: "legal", outcome: "Approve" },
      { idempotencyKey: key },
    );
    expect(again.replayed).toBe(true);
    expect((again.body as CommandResult).history_id).toBe((first.body as CommandResult).history_id);
    const history = await h.run<{ items: { command: string }[] }>("get-case-history", "reviewer", {
      project_id: projectId,
      case_id: c.case.id,
    });
    expect(history.items.filter((e) => e.command === "decide")).toHaveLength(4);
  });

  it("adds a requirement mid-case, supersedes a cited version, and reconfirms", async () => {
    const added = await h.run<CommandResult>("add-requirement", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      reason: "Security review needed for laptops.",
      requirement: inlineReview("security", "Security review", "Legal", ["documents"]),
    });
    expect(status(added.evaluation, "security")).toBe("open");
    expect(added.difference.introduced).toContain("security");
    expect(added.difference.sentences.join(" ")).toContain("Security review");
    const quote = await h.sql("admin", (tx) =>
      rows<{ document_version_id: string }>(
        tx,
        sql`SELECT document_version_id FROM evidence WHERE case_id = ${c.case.id} AND document_version_id IS NOT NULL ORDER BY created_at LIMIT 1`,
      ),
    );
    const newer = await h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT dv2.id FROM document_versions dv1 JOIN document_versions dv2 ON dv2.document_id = dv1.document_id AND dv2.version_number = 2 WHERE dv1.id = ${quote[0]?.document_version_id}`,
      ),
    );
    const rebound = await h.run<CommandResult>("add-evidence", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      kind: "document",
      document_version_id: newer[0]?.id,
      requirement_id: "documents",
    });
    expect(status(rebound.evaluation, "documents")).toBe("needs_reconfirmation");
    const decisions = await h.run<{
      decisions: { id: string; requirement_id: string; superseded_by_history_id: string | null }[];
    }>("get-case", "requester", {
      project_id: projectId,
      case_id: c.case.id,
    });
    const submission = decisions.decisions.find((d) => d.requirement_id === "documents");
    const reconfirmed = await h.run<CommandResult>("reconfirm", "requester", {
      project_id: projectId,
      case_id: c.case.id,
      decision_id: submission?.id,
    });
    expect(status(reconfirmed.evaluation, "documents")).toBe("satisfied");
    // The reviews cited the replaced quote too, so each is reconfirmed.
    for (const id of ["budget", "legal"]) {
      expect(status(reconfirmed.evaluation, id)).toBe("needs_reconfirmation");
      const review = decisions.decisions.findLast((d) => d.requirement_id === id);
      await h.run("reconfirm", "reviewer", {
        project_id: projectId,
        case_id: c.case.id,
        decision_id: review?.id,
      });
    }
    // A reconfirmation chose no Outcome, so its sentence says what it did.
    const after = await h.run<{
      decisions: { reconfirms_decision_id: string | null; sentence: string }[];
    }>("get-case", "requester", { project_id: projectId, case_id: c.case.id });
    expect(
      after.decisions.find((d) => d.reconfirms_decision_id === submission?.id)?.sentence,
    ).toMatch(/^You reconfirmed the decision on \d+ \w+ \d{4}\.$/);
    await expect(
      h.run("reconfirm", "requester", {
        project_id: projectId,
        case_id: c.case.id,
        decision_id: submission?.id,
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "refused"));
  });

  it("reassigns, waives, reopens, and removes with the right authority", async () => {
    await expect(
      h.run("reassign", "admin", {
        project_id: projectId,
        case_id: c.case.id,
        requirement_id: "security",
        assignee_actor_ids: [h.people.approver.id],
      }),
    ).rejects.toSatisfy(refusedWith("reassign-not-eligible"));
    const reassigned = await h.run<CommandResult>("reassign", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "security",
      assignee_actor_ids: [h.people.reviewer.id],
    });
    expect(reassigned.history_id).toBeTruthy();
    const assignments = await h.run<{
      items: { requirement_id: string; assignee_actor_id: string | null }[];
    }>("list-assignments", "admin", { case_id: c.case.id });
    expect(assignments.items.find((a) => a.requirement_id === "security")?.assignee_actor_id).toBe(
      h.people.reviewer.id,
    );
    await expect(
      h.run("remove-requirement", "admin", {
        project_id: projectId,
        case_id: c.case.id,
        requirement_id: "legal",
        reason: "no",
      }),
    ).rejects.toSatisfy(refusedWith("mandatory"));
    const waived = await h.run<CommandResult>("waive-requirement", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "security",
      reason: "Covered by the vendor's certification.",
    });
    expect(status(waived.evaluation, "security")).toBe("waived");
    const reopened = await h.run<CommandResult>("reopen-requirement", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "security",
      reason: "Certification lapsed.",
    });
    expect(status(reopened.evaluation, "security")).toBe("open");
    const removed = await h.run<CommandResult>("remove-requirement", "admin", {
      project_id: projectId,
      case_id: c.case.id,
      requirement_id: "security",
      reason: "Not needed after all.",
    });
    expect(status(removed.evaluation, "security")).toBe("withdrawn");
    await expect(
      h.run("waive-requirement", "requester", {
        project_id: projectId,
        case_id: c.case.id,
        requirement_id: "legal",
        reason: "x",
      }),
    ).rejects.toSatisfy(refusedWith("not-permitted"));
  });

  it("ends the case on the final approval and keeps the projections consistent with history", async () => {
    const before = await h.run<{ evaluation: Evaluation }>("get-case", "approver", {
      project_id: projectId,
      case_id: c.case.id,
    });
    expect(before.evaluation.milestones.find((m) => m.id === "reviewed")?.reached).toBe(true);
    expect(status(before.evaluation, "approval")).toBe("open");
    const approved = await h.decide<CommandResult>("approver", c.case.id, "approval", "Approve");
    expect(approved.case.final_state).toBe("approved");
    expect(approved.evaluation.ended?.state).toBe("approved");
    await expect(
      h.decide<CommandResult>("approver", c.case.id, "approval", "Approve"),
    ).rejects.toSatisfy(refusedWith("case-ended"));
    const explained = await h.run<{ ended_sentence: string | null; blockers: string[] }>(
      "explain-case",
      "approver",
      { project_id: projectId, case_id: c.case.id },
    );
    // The engine's own sentence, the same one the blockers carry.
    expect(explained.ended_sentence).toMatch(
      /^This case ended on \d{1,2} [A-Z][a-z]+ \d{4} as approved\.$/,
    );
    expect(explained.blockers).toEqual([explained.ended_sentence]);
    const history = await h.run<{ items: { sequence: number; command: string; xid: string }[] }>(
      "get-case-history",
      "approver",
      { project_id: projectId, case_id: c.case.id },
    );
    expect(history.items.map((e) => e.sequence)).toEqual(history.items.map((_, i) => i + 1));
    expect(history.items.map((e) => e.command)).toContain("add_requirement");
    const decisions = await h.run<{
      decisions: {
        actor_display_name_snapshot: string;
        requirement_name_snapshot: string;
        policy_version_ids: string[];
        authority: string;
      }[];
    }>("get-case", "approver", { project_id: projectId, case_id: c.case.id });
    const final = decisions.decisions.find((d) => d.requirement_name_snapshot === "Approval");
    expect(final?.actor_display_name_snapshot).toBe("Ada Approver");
    expect(final?.policy_version_ids).toHaveLength(1);
    expect(final?.authority).toBeTruthy();
    const open = await h.run<{ items: unknown[] }>("list-assignments", "admin", {
      case_id: c.case.id,
    });
    expect(open.items).toEqual([]);
    const evidence = await h.run<{ items: { id: string }[] }>("list-evidence", "requester", {
      project_id: projectId,
      case_id: c.case.id,
    });
    expect(evidence.items.length).toBeGreaterThanOrEqual(4);
    const one = await h.run<{ id: string }>("get-evidence", "requester", {
      evidence_id: evidence.items[0]?.id,
    });
    expect(one.id).toBe(evidence.items[0]?.id);
    const report = await h.sql("admin", (tx) =>
      projectionReport(tx, { caseId: c.case.id, now: h.clock.now() }),
    );
    expect(isClean(report), JSON.stringify(report)).toBe(true);
  });

  it("repairs a corrupted projection from history", async () => {
    await h.sql("admin", (tx) =>
      tx.execute(
        sql`UPDATE case_requirements SET status = 'open' WHERE case_id = ${c.case.id} AND requirement_id = 'budget'`,
      ),
    );
    const dirty = await h.inContext("admin", (ctx) =>
      repairProjections(ctx, adminScope(), c.case.id),
    );
    expect(dirty.requirements).toMatchObject([
      { requirement_id: "budget", stored: "open", expected: "satisfied" },
    ]);
    const clean = await h.sql("admin", (tx) =>
      projectionReport(tx, { caseId: c.case.id, now: h.clock.now() }),
    );
    expect(isClean(clean)).toBe(true);
  });

  it("keeps in-flight cases on their version until migrated, and records the migration with its preview", async () => {
    const second = await h.startPurchase({ amount: "1000", vendor: "Pens", reason: "Pens" });
    expect(second.case.process_version_id).toBe(processVersionId);
    const current = await h.run<{ current_version: { definition: Record<string, unknown> } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const definition = current.current_version.definition as {
      requirements: unknown[];
      milestones: { id: string; requires: string[] }[];
    };
    const v2 = await h.run<{ id: string; version_number: number }>(
      "save-process-version",
      "admin",
      {
        project_id: projectId,
        process_id: processId,
        definition: {
          ...definition,
          requirements: [
            ...definition.requirements,
            inlineReview("inventory", "Inventory check", "Finance", ["documents"]),
          ],
          milestones: definition.milestones.map((m) =>
            m.id === "reviewed" ? { ...m, requires: [...m.requires, "inventory"] } : m,
          ),
        },
      },
    );
    const still = await h.run<{ case: { process_version_id: string }; evaluation: Evaluation }>(
      "get-case",
      "requester",
      { project_id: projectId, case_id: second.case.id },
    );
    expect(still.case.process_version_id).toBe(processVersionId);
    expect(status(still.evaluation, "inventory")).toBeUndefined();
    const preview = await h.run<Preview>(
      "migrate-case",
      "admin",
      { project_id: projectId, case_id: second.case.id, process_version_id: v2.id },
      { dryRun: true },
    );
    expect(preview.confirmation).toContain("version 2");
    expect(preview.difference.sentences.join(" ")).toContain("Inventory check");
    // The Finance pool is asked for the new review as for Budget review, so someone can act on it.
    const after = preview.after.requirements;
    const pool = (id: string) => after.find((r) => r.id === id)?.eligible;
    expect(pool("inventory")).toEqual(pool("budget"));
    expect(pool("inventory")?.length).toBeGreaterThan(0);
    const migrated = await h.run<CommandResult>("migrate-case", "admin", {
      project_id: projectId,
      case_id: second.case.id,
      process_version_id: v2.id,
    });
    for (const answer of [preview, migrated]) {
      expect(answer.difference.noOneAble).toEqual([]);
    }
    expect(migrated.case.process_version_id).toBe(v2.id);
    expect(status(migrated.evaluation, "inventory")).toBe("blocked");
    const history = await h.run<{
      items: {
        command: string;
        process_version_id: string;
        detail: { migration?: { added: string[] } };
      }[];
    }>("get-case-history", "admin", {
      project_id: projectId,
      case_id: second.case.id,
    });
    const entry = history.items.find((e) => e.command === "migrate_case");
    expect(entry?.process_version_id).toBe(v2.id);
    expect(entry?.detail.migration?.added).toEqual(["inventory"]);
    await expect(
      h.run("migrate-case", "admin", {
        project_id: projectId,
        case_id: second.case.id,
        process_version_id: v2.id,
      }),
    ).rejects.toSatisfy(refusedWith("not-newer"));
    // A refusal the service composes is audited as the engine's are.
    expect(
      (await h.auditDetails<{ code: string }>("command_refused", second.case.id)).map(
        (d) => d.code,
      ),
    ).toEqual(["not-newer"]);
    // Migrating to a newer version that changes nothing advances the pointer without history.
    const v3 = await h.run<{ id: string }>("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: {
        ...definition,
        requirements: [
          ...definition.requirements,
          inlineReview("inventory", "Inventory check", "Finance", ["documents"]),
        ],
        milestones: definition.milestones.map((m) =>
          m.id === "reviewed" ? { ...m, requires: [...m.requires, "inventory"] } : m,
        ),
        description: "Same content.",
      },
    });
    const pointer = await h.run<CommandResult>("migrate-case", "admin", {
      project_id: projectId,
      case_id: second.case.id,
      process_version_id: v3.id,
    });
    expect(pointer.history_id).toBeNull();
    expect(pointer.case.process_version_id).toBe(v3.id);
    // An ended Case refuses even a migration that changes nothing, and keeps its version.
    const same = await h.run<{ id: string }>("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: { ...definition, description: "As the first." },
    });
    await expect(
      h.run("migrate-case", "admin", {
        project_id: projectId,
        case_id: c.case.id,
        process_version_id: same.id,
      }),
    ).rejects.toSatisfy(refusedWith("case-ended"));
    const ended = await h.run<CommandResult>("get-case", "admin", {
      project_id: projectId,
      case_id: c.case.id,
    });
    expect(ended.case.process_version_id).toBe(processVersionId);
  });

  it("re-evaluates open cases in jobs when a record attribute changes, and records only when something changed", async () => {
    const third = await h.startPurchase({ amount: "40000", vendor: "Servers", reason: "Servers" });
    expect(status(third.evaluation, "legal")).toBe("blocked");
    await h.run("update-record", "requester", {
      record_id: third.case.record_id,
      values: { vendor: "Servers Ltd" },
    });
    await h.drain();
    let history = await h.run<{
      items: { command: string; actor_id: string; detail: { changed_attributes?: string[] } }[];
    }>("get-case-history", "requester", {
      project_id: projectId,
      case_id: third.case.id,
    });
    expect(history.items.map((e) => e.command)).toEqual(["start_case"]);
    await h.run("update-record", "requester", {
      record_id: third.case.record_id,
      values: { amount: { amount: "1000", currency: "USD" } },
    });
    const read = () =>
      h.run<{
        items: { command: string; actor_id: string; detail: { changed_attributes?: string[] } }[];
      }>("get-case-history", "requester", { project_id: projectId, case_id: third.case.id });
    // The request answers before the case changes; the job it queued changes it.
    expect((await read()).items.map((e) => e.command)).toEqual(["start_case"]);
    expect(await h.drain()).toBeGreaterThan(0);
    history = await read();
    expect(history.items.map((e) => e.command)).toEqual(["start_case", "reevaluate"]);
    expect(history.items[1]?.actor_id).toBe(h.organization.systemActorId);
    expect(history.items[1]?.detail.changed_attributes).toEqual(["amount"]);
    const after = await h.run<{ evaluation: Evaluation }>("get-case", "requester", {
      project_id: projectId,
      case_id: third.case.id,
    });
    expect(status(after.evaluation, "legal")).toBe("withdrawn");
  });

  it("sets a case fact on a process attribute, refuses a record attribute, and closes a case with a reason", async () => {
    const priority = await h.run<{ id: string }>("create-attribute", "admin", {
      process_id: processId,
      name: "Priority",
      slug: "priority",
      type: "select",
      config: {
        options: [
          { id: "high", label: "High" },
          { id: "low", label: "Low" },
        ],
      },
    });
    expect(priority.id).toBeTruthy();
    await expect(
      h.run("create-attribute", "admin", {
        process_id: processId,
        name: "Amount again",
        slug: "amount",
        type: "number",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "conflict"));
    const fourth = await h.startPurchase({ amount: "10", vendor: "Mugs", reason: "Mugs" });
    const set = await h.run<CommandResult>("set-fact", "requester", {
      project_id: projectId,
      case_id: fourth.case.id,
      attribute: "priority",
      value: { option_id: "high" },
    });
    expect(set.history_id).toBeTruthy();
    const history = await h.run<{
      items: { command: string; attribute_value_id: string | null }[];
    }>("get-case-history", "requester", { project_id: projectId, case_id: fourth.case.id });
    expect(history.items.find((e) => e.command === "set_fact")?.attribute_value_id).toBeTruthy();
    await expect(
      h.run("set-fact", "requester", {
        project_id: projectId,
        case_id: fourth.case.id,
        attribute: "vendor",
        value: "x",
      }),
    ).rejects.toSatisfy(refusedWith("record-attribute"));
    await expect(
      h.run("close-case", "requester", {
        project_id: projectId,
        case_id: fourth.case.id,
        reason: "Not needed.",
      }),
    ).rejects.toSatisfy((e) => isServiceError(e, "refused"));
    const closed = await h.run<CommandResult>("close-case", "admin", {
      project_id: projectId,
      case_id: fourth.case.id,
      reason: "Not needed.",
    });
    expect(closed.case.final_state).toBe("closed");
    const listed = await h.run<{ items: { id: string }[] }>("list-cases", "admin", {
      project_id: projectId,
      final_state: "closed",
    });
    expect(listed.items.map((x) => x.id)).toEqual([fourth.case.id]);
    // Its open requirement ended with it, so the requirement filter no longer lists it.
    const stillOpen = await h.run<{ items: { id: string }[] }>("list-cases", "admin", {
      project_id: projectId,
      requirement_id: "documents",
    });
    expect(stillOpen.items.map((x) => x.id)).not.toContain(fourth.case.id);
  });

  it("cites every current evidence item in a decision, whatever the body names", async () => {
    const started = await h.startPurchase({ amount: "30000" });
    const { quote } = await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    type Read = {
      decision_evidence_ids: string[];
      decisions: { id: string; requirement_id: string; evidence_ids: string[] }[];
    };
    const read = () =>
      h.run<Read>("get-case", "reviewer", { project_id: projectId, case_id: started.case.id });
    const before = await read();
    expect(before.decision_evidence_ids).toHaveLength(3);
    await h.decide("reviewer", started.case.id, "budget", "Approve");
    await h.decide("reviewer", started.case.id, "legal", "Approve");
    const cited = (r: Read, id: string) => r.decisions.findLast((d) => d.requirement_id === id);
    expect(cited(await read(), "budget")?.evidence_ids).toEqual(before.decision_evidence_ids);
    // A newer quote takes the place of the one bound; a later decision cites it.
    const newer = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      documentId: quote.documentId,
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: newer.versionIds[0],
      requirement_id: "documents",
    });
    const rebound = await read();
    expect(rebound.decision_evidence_ids).not.toEqual(before.decision_evidence_ids);
    const reconfirm = (person: "requester" | "reviewer", id: string, dryRun = false) =>
      h.run<Preview>(
        "reconfirm",
        person,
        { project_id: projectId, case_id: started.case.id, decision_id: cited(rebound, id)?.id },
        { dryRun },
      );
    // Its preview says what reconfirming does: the submission stands again and the reviews ask next.
    expect((await reconfirm("requester", "documents", true)).confirmation).toMatch(
      /^Reconfirming the decision on Quote satisfies Quote and opens Budget review and Legal review\. Waiting on Rowan Reviewer/,
    );
    await reconfirm("requester", "documents");
    await reconfirm("reviewer", "budget");
    await reconfirm("reviewer", "legal");
    await h.decide("approver", started.case.id, "approval", "Approve");
    expect(cited(await read(), "approval")?.evidence_ids).toEqual(rebound.decision_evidence_ids);
  });

  it("clears a case fact, naming what was cleared, and names every value a multi-value fact was set to", async () => {
    for (const a of [
      { name: "Code", slug: "code", type: "text" },
      { name: "Contacts", slug: "contacts", type: "email", is_multi_value: true },
    ]) {
      await h.run("create-attribute", "admin", { process_id: processId, ...a });
    }
    const started = await h.startPurchase({ amount: "10", vendor: "Cups", reason: "Cups" });
    const set = (attribute: string, value: unknown) =>
      h.run<CommandResult>("set-fact", "requester", {
        project_id: projectId,
        case_id: started.case.id,
        attribute,
        value,
      });
    const lastEntry = async () => {
      const history = await h.run<{
        items: { command: string; attribute_value_id: string | null; sentence: string }[];
      }>("get-case-history", "requester", { project_id: projectId, case_id: started.case.id });
      return history.items.filter((e) => e.command === "set_fact").at(-1);
    };
    const active = (slug: string) =>
      h.sql("admin", (tx) =>
        rows(
          tx,
          sql`SELECT v.id FROM attribute_values v JOIN attributes a ON a.id = v.attribute_id
               WHERE v.case_id = ${started.case.id} AND a.slug = ${slug} AND v.active_until IS NULL`,
        ),
      );
    await set("contacts", ["a@b.co", "c@d.co"]);
    expect((await lastEntry())?.sentence).toBe(
      "You set Contacts to a@b.co, c@d.co through the API.",
    );
    for (const [slug, first, empty] of [
      ["code", "C1", null],
      ["contacts", ["a@b.co"], []],
      ["contacts", ["a@b.co"], null],
    ] as const) {
      const before = await set(slug, first);
      const cleared = await set(slug, empty);
      expect(cleared.case.version).toBe(before.case.version + 1);
      expect(await active(slug)).toHaveLength(0);
      const entry = await lastEntry();
      expect(entry?.attribute_value_id).toBeNull();
      expect(entry?.sentence).toBe(
        `You cleared ${slug === "code" ? "Code" : "Contacts"} through the API.`,
      );
    }
  });

  it("answers not found across organizations and reads deterministically as of a time", async () => {
    const other = await createHarness();
    try {
      await expect(
        other.run("get-case", "admin", {
          project_id: other.organization.projectId,
          case_id: c.case.id,
        }),
      ).rejects.toSatisfy(isNotFound);
      await expect(
        other.run("decide", "admin", {
          project_id: other.organization.projectId,
          case_id: c.case.id,
          requirement_id: "x",
          outcome: "Approve",
        }),
      ).rejects.toSatisfy(isNotFound);
    } finally {
      await other.close();
    }
    const live = await h.run<{ case: { started_at: string } }>("get-case", "requester", {
      project_id: projectId,
      case_id: c.case.id,
    });
    const read = (as_of: string) =>
      h.run("get-case", "requester", { project_id: projectId, case_id: c.case.id, as_of });
    // As of the latest entry, after its decisions and evidence, two reads agree.
    const { items } = await h.run<{ items: { occurred_at: string }[] }>(
      "get-case-history",
      "requester",
      { project_id: projectId, case_id: c.case.id, limit: 200 },
    );
    const latest = items.at(-1)?.occurred_at ?? "";
    expect(items.length).toBeGreaterThan(2);
    expect(JSON.stringify(await read(latest))).toBe(JSON.stringify(await read(latest)));
    // Before it started, the case did not exist.
    const before = new Date(Date.parse(live.case.started_at) - 3_600_000).toISOString();
    await expect(read(before)).rejects.toSatisfy(isNotFound);
  });

  it("a pool of a role asks only its holders who can read the case, and the starter", async () => {
    // A second requester, who holds the Requester Role and reads only their own cases.
    const sasha = await h.addMember("sasha", "Sasha Second");
    const intake_values = {
      amount: { amount: "40.00", currency: "USD" },
      item: "Ink Co",
      vendor: "Ink Co",
      reason: "Ink",
    };
    const eligible = (e: Evaluation, id: string) =>
      e.requirements.find((r) => r.id === id)?.eligible;
    const riley = await h.run<CommandResult>("start-case", "requester", {
      project_id: projectId,
      process_id: processId,
      intake_values,
    });
    // The purchase request's documents pool asks the requester who started it and no other.
    expect(eligible(riley.evaluation, "documents")).toEqual([h.people.requester.id]);
    const theirs = await h.run<CommandResult>("start-case", sasha, {
      project_id: projectId,
      process_id: processId,
      intake_values,
    });
    expect(eligible(theirs.evaluation, "documents")).toEqual([sasha.actor.id]);
    // The inbox and the case list wait on each requester for their own case only.
    const waitingOn = async (caller: CallerContext | "requester") => {
      const inbox = await h.run<{ items: { case_id: string }[] }>("list-assignments", caller, {
        mine: true,
      });
      const cases = await h.run<{ items: { id: string }[] }>("list-cases", caller, {
        project_id: projectId,
        assignee_actor_id: "me",
      });
      return [...inbox.items.map((a) => a.case_id), ...cases.items.map((c) => c.id)];
    };
    const sashaWaits = await waitingOn(sasha);
    expect(sashaWaits.filter((id) => id === theirs.case.id)).toHaveLength(2);
    expect(sashaWaits).not.toContain(riley.case.id);
    const rileyWaits = await waitingOn("requester");
    expect(rileyWaits.filter((id) => id === riley.case.id)).toHaveLength(2);
    expect(rileyWaits).not.toContain(theirs.case.id);
    // An inline Requirement's pool asks the starter too.
    const added = await h.run<CommandResult>("add-requirement", "admin", {
      project_id: projectId,
      case_id: riley.case.id,
      reason: "The requester confirms delivery.",
      requirement: {
        id: "received",
        name: "Delivery received",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { role: "Requester" },
      },
    });
    expect(eligible(added.evaluation, "received")).toEqual([h.people.requester.id]);
    const told = await h.sql("system", (tx) =>
      rows<{ actor_id: string }>(
        tx,
        sql`SELECT actor_id FROM notifications WHERE case_id = ${riley.case.id} AND kind = 'assigned'`,
      ),
    );
    expect(told.map((n) => n.actor_id)).toEqual([h.people.requester.id]);
    // A case an administrator starts asks no requester, and says so.
    const byAdmin = await h.run<CommandResult>("start-case", "admin", {
      project_id: projectId,
      process_id: processId,
      intake_values,
    });
    const documents = byAdmin.evaluation.requirements.find((r) => r.id === "documents");
    expect(documents?.eligible).toEqual([]);
    expect(documents && noOneCanAct(documents)).toBe(true);
    // A holder who reads every case is asked though they did not start it.
    await h.grantRole("reviewer", "Requester");
    const read = await h.run<{ evaluation: Evaluation }>("get-case", "admin", {
      project_id: projectId,
      case_id: riley.case.id,
    });
    expect(eligible(read.evaluation, "documents")).toEqual(
      [h.people.requester.id, h.people.reviewer.id].sort(),
    );
    await h.revokeGrants("reviewer", { role: "Requester" });
  });

  it("gives an inline Requirement with a members policy a named Assignment", async () => {
    const started = await h.startPurchase({ amount: "50.00", vendor: "Paper Co", reason: "Paper" });
    const added = await h.run<CommandResult>("add-requirement", "admin", {
      project_id: projectId,
      case_id: started.case.id,
      reason: "The office manager confirms delivery.",
      requirement: {
        id: "delivery",
        name: "Delivery confirmed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: ["approver@example.com"] },
      },
    });
    const delivery = added.evaluation.requirements.find((r) => r.id === "delivery");
    expect(delivery?.eligible).toEqual([h.people.approver.id]);
    const assignments = await h.sql("admin", (tx) =>
      rows<{ assignee_actor_id: string | null; status: string }>(
        tx,
        sql`SELECT a.assignee_actor_id, a.status FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${started.case.id} AND cr.requirement_id = 'delivery'`,
      ),
    );
    expect(assignments).toEqual([{ assignee_actor_id: h.people.approver.id, status: "open" }]);
    const report = await h.sql("admin", (tx) =>
      projectionReport(tx, { caseId: started.case.id, now: h.clock.now() }),
    );
    expect(isClean(report)).toBe(true);
  });

  it("cites the Project's Policy over the Organization's of the same slug", async () => {
    const policy = async (name: string, effectiveFrom: string, project?: string) => {
      const created = await h.run<{ id: string }>("create-policy", "admin", {
        ...(project ? { project_id: project } : {}),
        name,
        slug: "delivery-rule",
      });
      return (
        await h.run<{ id: string }>("save-policy-version", "admin", {
          policy_id: created.id,
          text: `${name}.`,
          effective_from: effectiveFrom,
        })
      ).id;
    };
    const local = await policy("Local delivery rule", "2020-01-01", projectId);
    await policy("Delivery rule", "2021-01-01");
    const started = await h.startPurchase({ amount: "50.00", vendor: "Paper Co", reason: "Paper" });
    await h.run("add-requirement", "admin", {
      project_id: projectId,
      case_id: started.case.id,
      reason: "The office manager confirms delivery.",
      requirement: {
        id: "delivery",
        name: "Delivery confirmed",
        kind: "acknowledgement",
        satisfiedBy: { any: true },
        assignment: { members: ["approver@example.com"] },
        cites: ["delivery-rule"],
      },
    });
    await h.decide("approver", started.case.id, "delivery", "Acknowledge");
    const read = await h.run<{
      decisions: { requirement_id: string; policy_version_ids: string[] }[];
    }>("get-case", "admin", { project_id: projectId, case_id: started.case.id });
    expect(read.decisions.find((d) => d.requirement_id === "delivery")?.policy_version_ids).toEqual(
      [local],
    );
  });

  it("never carries a decision to a part that takes an id an earlier version gave another part", async () => {
    const { objectId } = await h.installPurchaseRequest();
    const process = await h.run<{ id: string }>("create-process", "admin", {
      project_id: projectId,
      object_id: objectId,
      name: "Office purchase",
      slug: "office-purchase",
    });
    const save = (...added: Requirement[]) =>
      h.run<{ id: string }>("save-process-version", "admin", {
        project_id: projectId,
        process_id: process.id,
        definition: {
          ...purchaseRequest,
          requirements: [...purchaseRequest.requirements, ...added],
        },
      });
    const review = (id: string, name: string, role: string) =>
      inlineReview(id, name, role, ["documents"]);
    // The editor gives a new part the lowest id its draft leaves free.
    await save(review("requirement-2", "Insurance review", "Finance"));
    const started = await h.startPurchase({ amount: "1000", processId: process.id });
    await h.bindQuoteAndJustification(started.case.id);
    await h.decide("requester", started.case.id, "documents", "Submit");
    const decided = await h.decide<CommandResult>(
      "reviewer",
      started.case.id,
      "requirement-2",
      "Approve",
    );
    expect(status(decided.evaluation, "requirement-2")).toBe("satisfied");
    await save();
    // A later version gives the id back to Insurance review alone, exactly as version 1 had it.
    const check = (requirement: Requirement) =>
      h.run<{ findings: { code: string; message: string }[] }>("check-process", "admin", {
        project_id: projectId,
        object_id: objectId,
        process_id: process.id,
        definition: {
          ...purchaseRequest,
          requirements: [...purchaseRequest.requirements, requirement],
        },
      });
    const duplicates = async (requirement: Requirement) =>
      (await check(requirement)).findings.filter((f) => f.code === "duplicate-id");
    expect(await duplicates(review("requirement-2", "Insurance review", "Finance"))).toEqual([]);
    const reused = review("requirement-2", "Site visit", "Legal");
    // The engine's finding, naming the part an earlier version gave the id.
    expect(await duplicates(reused)).toEqual([
      finding.retiredId(
        { id: "requirement-2", name: "Site visit" },
        "requirement",
        "Insurance review",
      ),
    ]);
    await expect(save(reused)).rejects.toSatisfy(refusedWith("blocking-findings"));
    // Under an id no version held, the Insurance review decision says nothing about the site visit.
    const v3 = await save(review("requirement-3", "Site visit", "Legal"));
    const migrated = await h.run<CommandResult>("migrate-case", "admin", {
      project_id: projectId,
      case_id: started.case.id,
      process_version_id: v3.id,
    });
    expect(migrated.history_id).not.toBeNull();
    expect(status(migrated.evaluation, "requirement-2")).toBe("withdrawn");
    expect(status(migrated.evaluation, "requirement-3")).toBe("open");
  });

  it("lists a case in the stages the engine says are active after a move to a version that changes only its Stages, now and as of the move", async () => {
    const { objectId } = await h.installPurchaseRequest();
    const process = await h.run<{ id: string }>("create-process", "admin", {
      project_id: projectId,
      object_id: objectId,
      name: "Staged purchase",
      slug: "staged-purchase",
    });
    const save = (definition: Record<string, unknown>) =>
      h.run<{ id: string }>("save-process-version", "admin", {
        project_id: projectId,
        process_id: process.id,
        definition,
      });
    await save(purchaseRequest);
    const started = await h.startPurchase({ amount: "1000", processId: process.id });
    // A version that adds a Milestone needing nothing and a Stage it opens adds, removes, and
    // tightens no Requirement, yet the move records an entry, since the Stages change (review N3).
    const v2 = await save({
      ...purchaseRequest,
      milestones: [...purchaseRequest.milestones, { id: "logged", name: "Logged", requires: [] }],
      stages: [
        ...(purchaseRequest.stages ?? []),
        {
          id: "triage",
          name: "Triage",
          requirements: [],
          entersWhen: "logged",
          completesAt: "approved",
        },
      ],
    });
    h.clock.advance(60_000);
    const before = new Date(h.clock.now().getTime() - 1);
    const movedAt = h.clock.now();
    const moved = await h.run<CommandResult>("migrate-case", "admin", {
      project_id: projectId,
      case_id: started.case.id,
      process_version_id: v2.id,
    });
    expect(moved.history_id).not.toBeNull();
    h.clock.advance(60_000);
    const active = moved.evaluation.stages.filter((s) => s.status === "active").map((s) => s.id);
    expect(active).toEqual(["review", "triage"]);
    type Listed = { items: { id: string; summary: { active_stages: { id: string }[] } }[] };
    const listed = await h.run<Listed>("list-cases", "admin", {
      project_id: projectId,
      process_id: process.id,
      limit: 200,
    });
    const row = listed.items.find((i) => i.id === started.case.id);
    expect(row?.summary.active_stages.map((s) => s.id)).toEqual(active);
    const filtered = await h.run<Listed>("list-cases", "admin", {
      project_id: projectId,
      process_id: process.id,
      limit: 200,
      filter: { field: "stage", op: "any_of", value: ["triage"] },
    });
    expect(filtered.items.map((i) => i.id)).toEqual([started.case.id]);
    const clean = await h.sql("admin", (tx) =>
      projectionReport(tx, { caseId: started.case.id, now: h.clock.now() }),
    );
    expect(isClean(clean)).toBe(true);
    // As of the move the list shows the Stage it opened, and just before it, not (review N3).
    const stagesAsOf = async (at: Date) =>
      (
        await h.run<Listed>("list-cases", "admin", {
          project_id: projectId,
          process_id: process.id,
          limit: 200,
          as_of: at.toISOString(),
        })
      ).items
        .find((i) => i.id === started.case.id)
        ?.summary.active_stages.map((s) => s.id);
    expect(await stagesAsOf(movedAt)).toEqual(["review", "triage"]);
    expect(await stagesAsOf(before)).toEqual(["review"]);
    // A repair of drifted Stages tells a client holding the case to read it again (review N2).
    await h.sql("admin", (tx) =>
      tx.execute(sql`UPDATE cases SET stage_ids = '{review}' WHERE id = ${started.case.id}`),
    );
    await h.inContext("admin", (ctx) => repairProjections(ctx, adminScope(), started.case.id));
    const updated = await h.sql("admin", (tx) =>
      rows<{ payload: { changed: string[] } }>(
        tx,
        sql`SELECT payload FROM events WHERE type = 'case.updated' AND case_id = ${started.case.id}`,
      ),
    );
    expect(updated.map((e) => e.payload.changed)).toEqual([["stages"]]);
  });
});
