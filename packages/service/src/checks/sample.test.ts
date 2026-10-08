import { createHash } from "node:crypto";
import type { CaseDetail, Check, CheckRunView, EvidenceCheck } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { answersOnTerms, purchaseWithChecks, sampledText, terms } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { decideChecks } from "./decide.ts";
import { sampleRate, selected } from "./sample.ts";

const SPOT_CHECK = "You are asked because this item was picked for a spot check.";
const LEFT = "A check looked at this and left it to a person.";

/** The sample is reproducible from the record, and blind until a person decides (A12). */
describe.skipIf(!hasDatabase())("sampling", () => {
  let h: Harness;
  let projectId: string;
  const admin = <T>(query: ReturnType<typeof sql>) => h.sql("admin", (tx) => rows<T>(tx, query));
  /** A quote holding `text`, new or a Version of `documentId`, added toward Terms acknowledged. */
  const bindTerms = async (caseId: string, text: string, documentId?: string) => {
    const seeded = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      text,
      by: "admin",
      ...(documentId ? { documentId } : {}),
    });
    await h.run("add-evidence", "admin", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: seeded.versionIds[0],
      requirement_id: "terms",
    });
    return seeded.documentId;
  };
  /** A case whose quote, in the sample or out of it, was added toward Terms acknowledged and checked. */
  const checked = async (sampled: boolean) => {
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    const documentId = await bindTerms(
      caseId,
      sampledText(caseId, "A signed and dated quote.", sampled),
    );
    await h.drain();
    return { caseId, documentId };
  };
  const signedResults = async (caseId: string) =>
    (
      await h.run<{ items: CheckRunView[] }>("list-check-runs", "reviewer", {
        project_id: projectId,
        case_id: caseId,
        check_id: "terms-signed",
      })
    ).items.map((r) => r.result);
  const noteFor = async (caseId: string, person: "reviewer" | "requester") =>
    (await h.run<CaseDetail>("get-case", person, { project_id: projectId, case_id: caseId }))
      .requirement_check_notes.terms;

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId } = await purchaseWithChecks(h, { requirements: [terms] }));
    h.useModel(answersOnTerms(1));
  });
  afterAll(async () => {
    await h.close();
  });

  it("A12: stores each run's sample flag as the record recomputes it", async () => {
    const cases = [
      (await checked(true)).caseId,
      (await checked(false)).caseId,
      (await checked(true)).caseId,
    ];
    const runs = await admin<{
      case_id: string;
      requirement_id: string;
      input_hash: string;
      setting_in_force: string;
      check_snapshot: Check;
      sampled: boolean;
    }>(
      sql`SELECT r.case_id, cr.requirement_id, r.input_hash, r.setting_in_force, r.check_snapshot, r.sampled
            FROM check_runs r JOIN case_requirements cr ON cr.id = r.case_requirement_id
           WHERE r.case_id = ANY(${`{${cases.join(",")}}`}::uuid[])`,
    );
    expect(runs).toHaveLength(6);
    // Recomputed as Sampling words it, apart from the service's own code.
    const fraction = (r: (typeof runs)[number]) =>
      Number(
        createHash("sha256")
          .update(`${r.case_id}\n${r.requirement_id}\n${r.input_hash}`, "utf8")
          .digest()
          .readBigUInt64BE(0),
      ) /
      2 ** 64;
    for (const r of runs) {
      const rate = Math.max(r.check_snapshot.sample ?? 0, h.deps.defaults.checks_sample_rate, 0.5);
      const recomputed = r.setting_in_force === "decide" && fraction(r) < rate;
      expect(r.sampled, `${r.case_id} ${r.check_snapshot.id}`).toBe(recomputed);
      expect(selected(r.case_id, r.requirement_id, r.input_hash, rate)).toBe(fraction(r) < rate);
      expect(sampleRate(r.check_snapshot, h.deps.defaults)).toBe(rate);
    }
    expect(
      runs
        .filter((r) => r.sampled)
        .map((r) => r.case_id)
        .sort(),
    ).toEqual([cases[0], cases[2]].sort());
    // A sampled item is left to its people.
    const decided = await admin(
      sql`SELECT id FROM decisions WHERE case_id = ANY(${`{${cases.join(",")}}`}::uuid[])`,
    );
    expect(decided).toHaveLength(1);
  });

  it("A12: shows a sampled run, and an older twin, without its result in every read until the person decides", async () => {
    // An older run of the same Check over the same quote, asked while the ceiling held it at require.
    await h.run("update-organization-settings", "admin", { checks_ceiling: "require" });
    const { caseId } = await checked(true);
    await h.run("run-checks", "admin", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "terms",
    });
    await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    await h.inContext("admin", (ctx) =>
      decideChecks.enqueue(ctx.tx, scopeOf(ctx), {
        project_id: projectId,
        case_id: caseId,
        requirement_id: "terms",
        history_id: caseId,
      }),
    );
    await h.drain();
    const signed = await admin<{ id: string; sampled: boolean; setting_in_force: string }>(
      sql`SELECT id, sampled, setting_in_force FROM check_runs WHERE case_id = ${caseId} AND check_id = 'terms-signed' ORDER BY id`,
    );
    expect(signed.map((r) => [r.setting_in_force, r.sampled])).toEqual([
      ["require", false],
      ["decide", true],
    ]);
    const sampledRun = signed[1]?.id as string;
    const assignment = (
      await admin<{ id: string }>(
        sql`SELECT a.id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
             WHERE a.case_id = ${caseId} AND cr.requirement_id = 'terms' AND a.status = 'open'`,
      )
    )[0]?.id;
    const results = (items: { checks: EvidenceCheck[] }[]) =>
      items.flatMap((e) => e.checks.map((c) => [c.check_id, c.result])).sort();
    const reads = async () => {
      const detail = await h.run<CaseDetail>("get-case", "reviewer", {
        project_id: projectId,
        case_id: caseId,
      });
      const read = await h.run<{
        evidence: { checks: EvidenceCheck[] }[];
        check_note: string | null;
      }>("get-assignment", "reviewer", { assignment_id: assignment });
      const one = await h.run<CheckRunView>("get-check-run", "reviewer", {
        project_id: projectId,
        check_run_id: sampledRun,
      });
      return {
        onCase: results(detail.evidence),
        onAssignment: results(read.evidence),
        listed: await signedResults(caseId),
        one: [one.result, one.confidence, one.reviewer_sentences],
        notes: [detail.requirement_check_notes.terms, read.check_note],
      };
    };
    expect(await reads()).toEqual({
      onCase: [
        ["terms-dated", "clear"],
        ["terms-signed", null],
      ],
      onAssignment: [
        ["terms-dated", "clear"],
        ["terms-signed", null],
      ],
      listed: [null, null],
      one: [null, null, []],
      notes: [SPOT_CHECK, SPOT_CHECK],
    });
    // Only the people it waits on are told it is in the sample.
    expect(await noteFor(caseId, "requester")).toBe(LEFT);
    const [event] = await admin<{ payload: { result: string | null } }>(
      sql`SELECT payload FROM events WHERE type = 'check_run.completed' AND payload->>'check_run_id' = ${sampledRun}`,
    );
    expect(event?.payload.result).toBeNull();

    const before = h.clock.now();
    h.clock.advance(1000);
    await h.decide("reviewer", caseId, "terms", "Acknowledge");
    const after = await reads();
    expect(after.onCase).toEqual([
      ["terms-dated", "clear"],
      ["terms-signed", "clear"],
    ]);
    expect(after.listed).toEqual(["clear", "clear"]);
    expect(after.one[0]).toBe("clear");
    // As of an instant the reads agree with what was shown then, the same on every read.
    const asOf = async (at: Date) =>
      results(
        (
          await h.run<CaseDetail>("get-case", "admin", {
            project_id: projectId,
            case_id: caseId,
            as_of: at.toISOString(),
          })
        ).evidence,
      );
    for (const [at, shown] of [
      [before, null],
      [h.clock.now(), "clear"],
    ] as const) {
      const first = await asOf(at);
      expect(first).toContainEqual(["terms-signed", shown]);
      expect(await asOf(at)).toEqual(first);
    }
  });

  it("A12: shows a sampled result once its requirement is waived, with no decision", async () => {
    const { caseId } = await checked(true);
    expect(await signedResults(caseId)).toEqual([null]);
    await h.run("waive-requirement", "admin", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "terms",
      reason: "Not needed here.",
    });
    expect(await signedResults(caseId)).toEqual(["clear"]);
  });

  it("notes from the newest run since the requirement opened", async () => {
    const { caseId, documentId } = await checked(true);
    expect(await noteFor(caseId, "reviewer")).toBe(SPOT_CHECK);
    h.useModel(answersOnTerms(2, { confidence: 0.7 }));
    await bindTerms(
      caseId,
      sampledText(caseId, "A second signed and dated quote.", false),
      documentId,
    );
    await h.drain();
    expect(await noteFor(caseId, "reviewer")).toBe(LEFT);
  });
});
