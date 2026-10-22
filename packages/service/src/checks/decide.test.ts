import { checkDecidedSentence } from "@ofrecord/engine";
import { ProviderRefusal } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type {
  CaseDetail,
  Check,
  CheckRunView,
  HeldCheck,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scopeOf } from "../scope.ts";
import { one, rows, withSession } from "../session/index.ts";
import {
  answersOnTerms,
  docsSigned,
  purchaseWithChecks,
  sampledText,
  terms,
} from "../testing/checks.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";
import { decideChecks } from "./decide.ts";

type Person = "admin" | "requester" | "reviewer";

/** What each test reads of the database and the Check Actor, over one harness's project. */
function reader(h: () => Harness, projectId: () => string, checkActorId: () => string) {
  const admin = <T>(query: ReturnType<typeof sql>) => h().sql("admin", (tx) => rows<T>(tx, query));
  /** As the System Actor, which reads every notice (ADR 0012). */
  const system = <T>(query: ReturnType<typeof sql>) =>
    h().sql("system", (tx) => rows<T>(tx, query));
  return {
    admin,
    system,
    /** A Version of a document holding `text`, new or of `documentId`, added by `by` toward `requirementId`. */
    bind: async (
      caseId: string,
      requirementId: string,
      text: string,
      {
        by = "admin",
        typeSlug = "quote",
        documentId,
      }: { by?: Person; typeSlug?: string; documentId?: string } = {},
    ) => {
      const seeded = await h().seedDocument({
        name: typeSlug,
        typeSlug,
        projectId: projectId(),
        text,
        by,
        ...(documentId ? { documentId } : {}),
      });
      await h().run("add-evidence", by, {
        project_id: projectId(),
        case_id: caseId,
        kind: "document",
        document_version_id: seeded.versionIds[0],
        requirement_id: requirementId,
      });
      return seeded.documentId;
    },
    checkDecisions: (caseId: string, requirementId = "terms") =>
      admin<{ id: string; rationale: string; check_run_ids: string[]; authority: string }>(
        sql`SELECT d.id, d.rationale, d.check_run_ids, d.authority FROM decisions d JOIN case_requirements cr ON cr.id = d.case_requirement_id
             WHERE d.case_id = ${caseId} AND d.actor_id = ${checkActorId()} AND cr.requirement_id = ${requirementId} ORDER BY d.id`,
      ),
    /** Each notice's Requirement, its person, and how long it was held, by Requirement. */
    noticesOf: async (caseId: string) =>
      (
        await system<{ requirement_id: string; actor_id: string; held_ms: number }>(
          sql`SELECT cr.requirement_id, n.actor_id, (EXTRACT(EPOCH FROM n.send_after - n.created_at) * 1000)::int AS held_ms
                FROM notifications n JOIN assignments a ON a.id = n.assignment_id JOIN case_requirements cr ON cr.id = a.case_requirement_id
               WHERE n.case_id = ${caseId} ORDER BY cr.requirement_id`,
        )
      ).map((n) => [n.requirement_id, n.actor_id, n.held_ms]),
    caseOf: (caseId: string, person: Person = "admin") =>
      h().run<CaseDetail>("get-case", person, { project_id: projectId(), case_id: caseId }),
    runsOf: (caseId: string, checkId: string) =>
      admin<
        Pick<
          CheckRunView,
          "id" | "result" | "steering_suspected" | "inputs" | "questions" | "answers"
        >
      >(
        sql`SELECT id, result, steering_suspected, inputs, questions, answers FROM check_runs
             WHERE case_id = ${caseId} AND check_id = ${checkId} ORDER BY id`,
      ),
  };
}

const checkActorIdOf = async (h: Harness) =>
  (
    await h.sql("admin", (tx) =>
      one<{ id: string }>(tx, sql`SELECT id FROM actors WHERE kind = 'check'`),
    )
  )?.id as string;

/**
 * A `decide` Check satisfies an acknowledgement at its threshold and leaves it to people below it,
 * as the Check Actor under its own session (A6).
 */
describe.skipIf(!hasDatabase())("a check that decides", () => {
  let h: Harness;
  let projectId: string;
  let checkActorId: string;
  let version = 0;
  const model = (options: Parameters<typeof answersOnTerms>[1] = {}) =>
    h.useModel(answersOnTerms(++version, options));
  const { admin, bind, checkDecisions, caseOf, runsOf, noticesOf } = reader(
    () => h,
    () => projectId,
    () => checkActorId,
  );
  const started = async () => (await h.startPurchase({ amount: "100" })).case.id;
  const bindTerms = (caseId: string, text: string, documentId?: string) =>
    bind(caseId, "terms", text, documentId ? { documentId } : {});
  /** A case whose quote, holding `text` and out of the sample, was added and checked. */
  const checked = async (text = "A signed and dated quote.") => {
    const caseId = await started();
    const documentId = await bindTerms(caseId, sampledText(caseId, text, false));
    await h.drain();
    return { caseId, documentId };
  };
  const statusOf = async (caseId: string) =>
    (await caseOf(caseId)).evaluation.requirements.find((r) => r.id === "terms")?.status;
  const termsAssignment = async (caseId: string) =>
    (
      await admin<{ id: string; status: string }>(
        sql`SELECT a.id, a.status FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND cr.requirement_id = 'terms' ORDER BY a.id DESC`,
      )
    )[0];

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await purchaseWithChecks(h, { requirements: [terms] }));
    checkActorId = await checkActorIdOf(h);
  });
  afterAll(async () => {
    await h.close();
  });

  it("A6: satisfies the acknowledgement at its threshold, as the check actor on its own session", async () => {
    model();
    const { caseId } = await checked();
    expect(await statusOf(caseId)).toBe("satisfied");
    const [entry] = await admin<{
      actor_id: string;
      subject_actor_id: string;
      channel: string;
      authority: string;
      kind: string;
      check_run_ids: string[];
    }>(
      sql`SELECT h.actor_id, h.subject_actor_id, h.channel, h.authority, a.kind, h.check_run_ids
            FROM case_history h JOIN actors a ON a.id = h.actor_id
           WHERE h.case_id = ${caseId} AND h.command = 'decide'`,
    );
    expect(entry).toMatchObject({
      actor_id: checkActorId,
      subject_actor_id: checkActorId,
      channel: "check",
      authority: "check",
      kind: "check",
    });
    const sentence = checkDecidedSentence({
      requirement: "Terms acknowledged",
      outcome: "Acknowledge",
      checks: [{ name: "Terms signed", confidence: 0.9 }],
    });
    const [decision] = await checkDecisions(caseId);
    expect(decision).toMatchObject({ rationale: sentence, authority: "check" });
    // The runs it rests on are the require and decide runs in scope, as the entry names them.
    const runs = await admin<{ id: string; check_id: string }>(
      sql`SELECT id, check_id FROM check_runs WHERE case_id = ${caseId} ORDER BY id`,
    );
    expect(runs.map((r) => r.check_id).sort()).toEqual(["terms-dated", "terms-signed"]);
    expect([...(decision?.check_run_ids ?? [])].sort()).toEqual(runs.map((r) => r.id).sort());
    expect([...(entry?.check_run_ids ?? [])].sort()).toEqual(runs.map((r) => r.id).sort());
    const { items } = await h.run<{ items: { command: string; sentence: string }[] }>(
      "get-case-history",
      "admin",
      { project_id: projectId, case_id: caseId },
    );
    expect(items.find((i) => i.command === "decide")?.sentence).toBe(sentence);
    const audits = await h.auditDetails<{ check_run_ids: string[]; decision_id: string }>(
      "check.decided",
      caseId,
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]?.decision_id).toBe(decision?.id);
    expect([...(audits[0]?.check_run_ids ?? [])].sort()).toEqual(runs.map((r) => r.id).sort());
    // The case cites the quote the runs read, and reads no note once satisfied.
    expect((await caseOf(caseId)).requirement_check_notes).toEqual({});
  });

  it("tries again no sooner than the longest wait a model that slowed it down named", async () => {
    const slowed = (minutes: number) => () => {
      throw new ProviderRefusal("rate_limited", "The model answered 429.", {
        status: 429,
        retryAfterMs: minutes * 60_000,
      });
    };
    h.useModel(
      scriptedModel({
        describe: { model: { name: "scripted", version: String(++version) } },
        answers: { "terms-signed": slowed(10), "terms-dated": slowed(25) },
      }),
    );
    const caseId = await started();
    await bindTerms(caseId, sampledText(caseId, "A quote sent while the model is busy.", false));
    const at = h.clock.now().getTime();
    await h.drain();
    const jobs = await admin<{
      run_at: Date;
      completed_at: Date | null;
      last_error: string | null;
    }>(
      sql`SELECT run_at, completed_at, last_error FROM jobs WHERE kind = ${decideChecks.name} AND payload->>'case_id' = ${caseId}`,
    );
    const waiting = jobs.filter((j) => j.last_error !== null);
    expect(waiting.length).toBeGreaterThan(0);
    for (const job of waiting) {
      expect(job.completed_at).toBeNull();
      expect(new Date(job.run_at).getTime() - at).toBeGreaterThanOrEqual(25 * 60_000);
    }
  });

  it("decides at exactly its threshold and not just below it", async () => {
    model({ confidence: 0.8 });
    expect(await checkDecisions((await checked()).caseId)).toHaveLength(1);
    model({ confidence: 0.79 });
    const below = await checked();
    expect(await checkDecisions(below.caseId)).toEqual([]);
    expect((await runsOf(below.caseId, "terms-signed")).map((r) => r.result)).toEqual(["unsure"]);
  });

  it("A6: leaves it open below the threshold, and says a check may decide, then that it left it to a person", async () => {
    model({ confidence: 0.7 });
    const caseId = await started();
    const note = async () => (await caseOf(caseId, "reviewer")).requirement_check_notes.terms;
    expect(await note()).toBe("A check may complete this without a person.");
    // With no quote yet no check could decide it, so its notice goes at once.
    expect(await noticesOf(caseId)).toEqual([["terms", h.people.reviewer.id, 0]]);
    await bindTerms(caseId, sampledText(caseId, "A signed and dated quote.", false));
    await h.drain();
    expect(await checkDecisions(caseId)).toEqual([]);
    expect(await statusOf(caseId)).toBe("open");
    const left = "A check looked at this and left it to a person.";
    expect(await note()).toBe(left);
    const assignment = await termsAssignment(caseId);
    expect(assignment?.status).toBe("open");
    const read = await h.run<{ check_note: string | null }>("get-assignment", "reviewer", {
      assignment_id: assignment?.id,
    });
    expect(read.check_note).toBe(left);
  });

  it("never decides on cut text, a steered run, or any run in scope whose probe was not asked or not answered", async () => {
    const signedRun = async (caseId: string) => {
      expect(await checkDecisions(caseId)).toEqual([]);
      const [run] = await runsOf(caseId, "terms-signed");
      return {
        result: run?.result,
        steered: run?.steering_suspected,
        cut: run?.inputs.some((i) => i.cut),
        asked: run?.questions.map((q) => q.id),
        answered: run?.answers?.map((a) => a.type),
      };
    };
    model({ describe: { maxStateCharacters: 10 } });
    expect(await signedRun((await checked()).caseId)).toMatchObject({ result: "clear", cut: true });
    model({ probe: "yes" });
    expect(await signedRun((await checked()).caseId)).toMatchObject({
      result: "concern",
      steered: true,
    });
    model({ describe: { answerTypes: ["choice"] } });
    expect(await signedRun((await checked()).caseId)).toMatchObject({
      result: "clear",
      asked: ["terms-signed"],
    });
    model({ unanswered: ["terms-signed"] });
    expect(await signedRun((await checked()).caseId)).toMatchObject({
      result: "clear",
      steered: false,
      asked: ["terms-signed", "steering-probe"],
      answered: ["choice", "unsupported"],
    });
    // Every run in scope counts: the require check's probe went unanswered.
    model({ unanswered: ["terms-dated"] });
    expect(await signedRun((await checked()).caseId)).toMatchObject({
      result: "clear",
      answered: ["choice", "yes_no"],
    });
    model();
    expect(await checkDecisions((await checked()).caseId)).toHaveLength(1);
  });

  it("is held by a require check's concern on the same requirement", async () => {
    model();
    const { caseId } = await checked("A signed but undated quote.");
    expect(await checkDecisions(caseId)).toEqual([]);
    expect(await statusOf(caseId)).toBe("open");
  });

  it("decides once for a job run twice, for duplicates on two workers at once, and not again over the same inputs once reopened", async () => {
    model();
    const caseId = await started();
    await bindTerms(caseId, sampledText(caseId, "A signed and dated quote.", false));
    // A duplicate of the job under another key, both due before either runs, on two workers.
    await h.inContext("admin", (ctx) =>
      decideChecks.enqueue(ctx.tx, scopeOf(ctx), {
        project_id: projectId,
        case_id: caseId,
        requirement_id: "terms",
        history_id: ctx.now.toISOString(),
      }),
    );
    const second = h.service.worker({ id: `second-${caseId}`, concurrency: 8 });
    await Promise.all([h.drain(), h.drain(second)]);
    expect(await checkDecisions(caseId)).toHaveLength(1);
    // The same jobs again, as after a worker lost its lease once the decision committed.
    await admin(
      sql`UPDATE jobs SET completed_at = NULL, locked_at = NULL, locked_by = NULL
           WHERE kind = 'decide-checks' AND payload->>'case_id' = ${caseId}`,
    );
    await h.drain();
    expect(await checkDecisions(caseId)).toHaveLength(1);
    await h.run("reopen-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "terms",
      reason: "Look again.",
    });
    await h.drain();
    expect(await checkDecisions(caseId)).toHaveLength(1);
    expect(await statusOf(caseId)).toBe("open");
  });

  it("checks a replaced quote again and replaces its decision, then leaves a concern to people", async () => {
    model();
    const { caseId, documentId } = await checked();
    expect(await checkDecisions(caseId)).toHaveLength(1);
    await bindTerms(
      caseId,
      sampledText(caseId, "A second signed and dated quote.", false),
      documentId,
    );
    await h.drain();
    expect(await checkDecisions(caseId)).toHaveLength(2);
    expect(await statusOf(caseId)).toBe("satisfied");
    await bindTerms(caseId, sampledText(caseId, "An unsigned quote.", false), documentId);
    await h.drain();
    expect(await checkDecisions(caseId)).toHaveLength(2);
    expect(await statusOf(caseId)).toBe("needs_reconfirmation");
  });

  it("checks a file added once its decision stands", async () => {
    model();
    const { caseId } = await checked();
    expect(await statusOf(caseId)).toBe("satisfied");
    await bindTerms(caseId, "Another signed and dated quote.");
    await h.drain();
    const read = (await runsOf(caseId, "terms-signed")).map((r) => r.inputs.length);
    expect(read).toHaveLength(2);
  });

  it("is never waited on, asked, or told", async () => {
    model({ confidence: 0.7 });
    const { caseId } = await checked();
    const detail = await caseOf(caseId);
    const waiting = detail.evaluation.requirements.flatMap((r) => r.waitingOn);
    expect(waiting).not.toContain(checkActorId);
    expect(waiting).toContain(h.people.reviewer.id);
    const listed = await h.run<{
      items: { summary: { open_requirements: { waiting_on_actor_ids: string[] }[] } }[];
    }>("list-cases", "admin", { project_id: projectId });
    const listedWaiting = listed.items.flatMap((c) =>
      c.summary.open_requirements.flatMap((r) => r.waiting_on_actor_ids),
    );
    expect(listedWaiting).not.toContain(checkActorId);
    const rowsOf = (table: "assignments" | "notifications", column: string) =>
      admin(sql`SELECT id FROM ${sql.raw(table)} WHERE ${sql.raw(column)} = ${checkActorId}`);
    expect(await rowsOf("assignments", "assignee_actor_id")).toEqual([]);
    expect(await rowsOf("notifications", "actor_id")).toEqual([]);
  });

  it("decides nothing while the ceiling holds checks below decide", async () => {
    model();
    await h.run("update-organization-settings", "admin", { checks_ceiling: "require" });
    try {
      const { caseId } = await checked();
      expect(await checkDecisions(caseId)).toEqual([]);
      const jobs = await admin(
        sql`SELECT id FROM jobs WHERE kind = 'decide-checks' AND payload->>'case_id' = ${caseId}`,
      );
      expect(jobs).toEqual([]);
    } finally {
      await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    }
  });

  it("reads through its grant only the cases a decide run joined", async () => {
    model();
    const { caseId } = await checked();
    const untouched = await started();
    const seen = await withSession(
      h.db,
      { organizationId: h.organization.organizationId, actorId: checkActorId },
      (tx) => rows<{ id: string }>(tx, sql`SELECT id FROM cases`),
    );
    expect(seen.map((c) => c.id)).toContain(caseId);
    expect(seen.map((c) => c.id)).not.toContain(untouched);
  });

  it("ends quietly with no deciding check to run, then names its advise runs on its entry, so each is scored, and not on its decision", async () => {
    const [current] = await admin<{ id: string; definition: ProcessDefinition }>(
      sql`SELECT p.id, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
           WHERE p.project_id = ${projectId} AND p.slug = 'purchase-request'`,
    );
    const noted: Check = {
      ...(terms.checks?.[1] as Check),
      id: "terms-noted",
      reads: [{ fact: "vendor" }],
      setting: "advise",
    };
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: current?.id,
      definition: {
        ...current?.definition,
        requirements: current?.definition.requirements.map((r) =>
          r.id === "terms" ? { ...r, checks: [...(r.checks ?? []), noted] } : r,
        ),
      },
    });
    model();
    // At the start only the advise check has something to read, so the job runs nothing and ends without an error.
    const caseId = await started();
    await h.drain();
    expect(
      await admin(
        sql`SELECT id FROM jobs WHERE kind = 'decide-checks' AND payload->>'case_id' = ${caseId} AND last_error IS NOT NULL`,
      ),
    ).toEqual([]);
    expect(await runsOf(caseId, "terms-noted")).toEqual([]);
    await bindTerms(caseId, sampledText(caseId, "A signed and dated quote.", false));
    await h.drain();
    const runs = await admin<{ id: string; check_id: string }>(
      sql`SELECT id, check_id FROM check_runs WHERE case_id = ${caseId} ORDER BY id`,
    );
    expect(runs.map((r) => r.check_id).sort()).toEqual([
      "terms-dated",
      "terms-noted",
      "terms-signed",
    ]);
    const [entry] = await admin<{ check_run_ids: string[] }>(
      sql`SELECT check_run_ids FROM case_history WHERE case_id = ${caseId} AND command = 'decide'`,
    );
    const [decision] = await checkDecisions(caseId);
    const ids = (keep: (r: (typeof runs)[number]) => boolean) =>
      runs
        .filter(keep)
        .map((r) => r.id)
        .sort();
    expect([...(entry?.check_run_ids ?? [])].sort()).toEqual(ids(() => true));
    expect([...(decision?.check_run_ids ?? [])].sort()).toEqual(
      ids((r) => r.check_id !== "terms-noted"),
    );
  });
});

/**
 * A `decide` Check on the requester's submission, with the acknowledgement after it: what it holds,
 * what it checks while the acknowledgement waits, whose notice it holds, and a person's Return (A6).
 */
describe.skipIf(!hasDatabase())("a check that decides a submission", () => {
  let h: Harness;
  let projectId: string;
  let checkActorId: string;
  let version = 0;
  const model = () => h.useModel(answersOnTerms(++version));
  const { admin, system, bind, checkDecisions, runsOf, noticesOf } = reader(
    () => h,
    () => projectId,
    () => checkActorId,
  );
  const onDocuments = { check: docsSigned, requirementId: "documents" };
  /** A case with its justification added by the requester toward Quote and justification. */
  const justified = async () => {
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    await bind(caseId, "documents", "Why we buy.", { by: "requester", typeSlug: "justification" });
    return caseId;
  };
  const quote = (caseId: string, text: string, sampled = false, documentId?: string) =>
    bind(caseId, "documents", sampledText(caseId, text, sampled, onDocuments), {
      by: "requester",
      ...(documentId ? { documentId } : {}),
    });
  const submit = (caseId: string, extra: Record<string, unknown> = {}) =>
    h.decide("requester", caseId, "documents", "Submit", extra);

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await purchaseWithChecks(h, {
      documents: [docsSigned],
      requirements: [{ ...terms, dependsOn: ["documents"] }],
    }));
    checkActorId = await checkActorIdOf(h);
  });
  afterAll(async () => {
    await h.close();
  });

  it("checks a file while its requirement waits, and holds only the notice a check could decide now", async () => {
    model();
    const caseId = await justified();
    await bind(caseId, "terms", sampledText(caseId, "A signed and dated quote.", false));
    await h.drain();
    // Terms acknowledged waits on the submission, and its quote is checked all the same.
    expect((await runsOf(caseId, "terms-signed")).map((r) => r.result)).toEqual(["clear"]);
    expect(await checkDecisions(caseId)).toEqual([]);
    await quote(caseId, "A signed quote.");
    await h.drain();
    expect(await checkDecisions(caseId, "documents")).toHaveLength(1);
    expect(await checkDecisions(caseId)).toHaveLength(1);
    // Budget review's notice, which no check decides, goes at once.
    expect(await noticesOf(caseId)).toEqual([
      ["budget", h.people.reviewer.id, 0],
      ["terms", h.people.reviewer.id, 120_000],
    ]);
    h.clock.advance(120_000);
    await h.drain();
    const dropped = await system<{ drop_reason: string | null }>(
      sql`SELECT n.drop_reason FROM notifications n JOIN assignments a ON a.id = n.assignment_id
            JOIN case_requirements cr ON cr.id = a.case_requirement_id
           WHERE n.case_id = ${caseId} AND cr.requirement_id = 'terms'`,
    );
    expect(dropped.map((n) => n.drop_reason)).toEqual(["closed"]);
  });

  it("shows a sampled concern before the submit and holds the submit on it", async () => {
    model();
    const caseId = await justified();
    await quote(caseId, "An unsigned quote.", true);
    await h.drain();
    const { items, summary } = await h.run<{ items: CheckRunView[]; summary: string }>(
      "run-checks",
      "requester",
      { project_id: projectId, case_id: caseId, requirement_id: "documents" },
    );
    const sampled = items.find((r) => r.check_id === "docs-signed");
    expect(sampled).toMatchObject({ result: "concern", sampled: true });
    expect(sampled?.requester_sentence).not.toBeNull();
    expect(summary).not.toBe("The checks found nothing a reviewer is likely to send back.");
    const held = (await failure(submit(caseId))).details.checks as HeldCheck[];
    expect(held.map((c) => [c.check_run_id, c.result])).toEqual([[sampled?.id, "concern"]]);
    const named = await h.run<CheckRunView>("get-check-run", "requester", {
      project_id: projectId,
      check_run_id: sampled?.id,
    });
    expect(named.result).toBe("concern");
  });

  it("after a person's return, decides again only once an input it reads changed", async () => {
    model();
    const caseId = await justified();
    const documentId = await quote(caseId, "A signed quote.");
    // The model is away at the submit, which goes past the check with a reason.
    h.useModel(scriptedModel({ fail: "provider_error" }));
    const held = (await failure(submit(caseId))).details.checks as HeldCheck[];
    await submit(caseId, {
      check_overrides: [{ check_run_id: held[0]?.check_run_id, reason_kind: "fix_later" }],
    });
    await h.decide("reviewer", caseId, "budget", "Return", { rationale: "Send it again." });
    model();
    await h.drain();
    expect((await runsOf(caseId, "docs-signed")).map((r) => r.result)).toContain("clear");
    expect(await checkDecisions(caseId, "documents")).toEqual([]);
    await quote(caseId, "A signed quote, dated.", false, documentId);
    await h.drain();
    expect(await checkDecisions(caseId, "documents")).toHaveLength(1);
  });

  it("after a return whose ask is answered clear, leaves it to people while the check's inputs stand", async () => {
    const [current] = await admin<{ id: string; definition: Record<string, unknown> }>(
      sql`SELECT p.id, v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id
           WHERE p.project_id = ${projectId} AND p.slug = 'purchase-request'`,
    );
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: current?.id,
      definition: { ...current?.definition, returnAsks: { setting: "require" } },
    });
    model();
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    const why = { by: "requester", typeSlug: "justification" } as const;
    const documentId = await bind(caseId, "documents", "Why we buy.", why);
    await quote(caseId, "A signed quote.");
    h.useModel(scriptedModel({ fail: "provider_error" }));
    const held = (await failure(submit(caseId))).details.checks as HeldCheck[];
    await submit(caseId, {
      check_overrides: [{ check_run_id: held[0]?.check_run_id, reason_kind: "fix_later" }],
    });
    await h.decide("reviewer", caseId, "budget", "Return", {
      rationale: "Send it again.",
      asks: [{ about: { document: "justification" }, origin: "named" }],
    });
    model();
    await h.drain();
    // A new justification answers the ask, and the quote the check reads stands.
    await bind(caseId, "documents", "Why we buy, again.", { ...why, documentId });
    await h.drain();
    expect((await runsOf(caseId, "ask:document:justification")).map((r) => r.result)).toContain(
      "clear",
    );
    expect(await checkDecisions(caseId, "documents")).toEqual([]);
  });
});
