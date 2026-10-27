import { createHash } from "node:crypto";
import type {
  CaseDetail,
  Check,
  CheckRunView,
  EvidenceCheck,
  ProcessDefinition,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import {
  addFile,
  answersOnTerms,
  hashOf,
  provingAt,
  purchaseWithChecks,
  type RunAt,
  sampledText,
  terms,
  withCeiling,
} from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { provingChecks } from "./accuracy.ts";
import { decideChecks } from "./decide.ts";
import { sampleRate, selected } from "./sample.ts";

vi.mock("./accuracy.ts", async (original) => {
  const actual = await original<typeof import("./accuracy.ts")>();
  return { ...actual, provingChecks: vi.fn(actual.provingChecks) };
});

const SPOT_CHECK = "You are asked because this item was picked for a spot check.";

/** Runs `step` for each of `n` indexes, six at a time, answering each one's result in order. */
async function inGroups<T>(n: number, step: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < n; from += 6)
    out.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(6, n - from) }, (_, k) => step(from + k)),
      )),
    );
  return out;
}
const LEFT = "A check looked at this and left it to a person.";

/** The sample is reproducible from the record, and blind until a person decides (A12). */
describe.skipIf(!hasDatabase())("sampling", () => {
  let h: Harness;
  let projectId: string;
  const admin = <T>(query: ReturnType<typeof sql>) => h.sql("admin", (tx) => rows<T>(tx, query));
  /** A quote holding `text`, new or a Version of `documentId`, added toward Terms acknowledged. */
  const bindTerms = async (caseId: string, text: string, documentId?: string) =>
    (
      await addFile(h, caseId, {
        text,
        requirementId: "terms",
        by: "admin",
        projectId,
        ...(documentId ? { documentId } : {}),
      })
    ).documentId;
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
    await h?.close();
  });

  it("A12: stores each run's sample flag as the record recomputes it", async () => {
    const cases = [
      (await checked(true)).caseId,
      (await checked(false)).caseId,
      (await checked(true)).caseId,
    ];
    const runs = await admin<
      RunAt & {
        requirement_id: string;
        input_hash: string;
        setting_in_force: string;
        sampled: boolean;
      }
    >(
      sql`SELECT r.case_id, cr.requirement_id, r.input_hash, r.setting_in_force, r.check_snapshot, r.sampled,
                 r.check_id, r.project_id, r.process_id, r.adapter, r.model_name, r.model_version, r.created_at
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
      const proving = await provingAt(h, r);
      const rate = Math.max(
        r.check_snapshot.sample ?? 0,
        h.deps.defaults.checks_sample_rate,
        proving ? 0.5 : 0,
      );
      const recomputed = r.setting_in_force === "decide" && fraction(r) < rate;
      expect(r.sampled, `${r.case_id} ${r.check_snapshot.id}`).toBe(recomputed);
      expect(selected(r.case_id, r.requirement_id, r.input_hash, rate)).toBe(fraction(r) < rate);
      expect(sampleRate(r.check_snapshot, h.deps.defaults, proving)).toBe(rate);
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
    const { caseId } = await withCeiling(h, "require", async () => {
      const older = await checked(true);
      await h.run("run-checks", "admin", {
        project_id: projectId,
        case_id: older.caseId,
        requirement_id: "terms",
      });
      return older;
    });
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

  /** The concern line on the emailed page that asks the reviewer to acknowledge the terms. */
  const concernsOnPage = async (caseId: string) => {
    const { link, secret } = await h.linkFor("reviewer", "Terms acknowledged is waiting on you.");
    expect(link.caseId).toBe(caseId);
    return (await h.service.emailLanding(link, secret)).requirement.concerns ?? [];
  };

  it("drops a concern on a file whose newer Version a hidden run read (service C-5)", async () => {
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    const documentId = await bindTerms(caseId, sampledText(caseId, "An unsigned quote.", false));
    await h.drain();
    expect((await concernsOnPage(caseId)).join(" ")).toContain("Terms signed");
    await bindTerms(caseId, sampledText(caseId, "A signed and dated quote.", true), documentId);
    await h.drain();
    expect(await concernsOnPage(caseId)).toEqual([]);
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

/**
 * Proving (docs/assisted-submission.md, Sampling): a `decide` Check samples at 0.5 until 60 of its
 * submissions are scored under the model in force, and again once the model or its question
 * changes (A12, A18).
 */
describe.skipIf(!hasDatabase())("proving", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  const SIGNED = "A signed and dated quote.";
  const signed = terms.checks?.[0] as Check;

  /** A case whose quote, added toward Terms acknowledged, holds `text` chosen by `pick`. */
  const checked = async (pick: (caseId: string) => string) => {
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    await addFile(h, caseId, {
      text: pick(caseId),
      requirementId: "terms",
      by: "admin",
      projectId,
    });
    await h.drain();
    return caseId;
  };
  /**
   * The run of `check` on a case whose quote is in the sample at the proving rate and out of it at
   * the profile's, so its flag says which rate it was sampled at.
   */
  const between = async (check = signed) => {
    const caseId = await checked((id) => {
      for (let i = 0; ; i++) {
        const text = sampledText(id, `${SIGNED} ${i}`, true, { check });
        if (!selected(id, "terms", hashOf(check, text), 0.1)) return text;
      }
    });
    const [run] = await h.sql("admin", (tx) =>
      rows<RunAt & { sampled: boolean }>(
        tx,
        sql`SELECT check_id, check_snapshot, case_id, project_id, process_id, adapter, model_name, model_version, created_at, sampled
              FROM check_runs WHERE case_id = ${caseId} AND check_id = 'terms-signed'`,
      ),
    );
    return run as RunAt & { sampled: boolean };
  };

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId, processId } = await purchaseWithChecks(h, { requirements: [terms] }));
    h.useModel(answersOnTerms(1));
  });
  afterAll(async () => {
    await h?.close();
  });

  it("A12, A18: samples at the proving rate until 60 submissions are scored, and again after a new model or question", async () => {
    // Sixty decisions by the check, each accepted when its case is closed. Each step is taken for
    // every case, a few at a time, and the checks run in one drain, as sixty submissions arriving
    // together would be: all sixty are checked while the check still proves, as one at a time were.
    const ids = await inGroups(60, async () => (await h.startPurchase({ amount: "100" })).case.id);
    const versions = await inGroups(60, async (i) => {
      const caseId = ids[i] as string;
      const seeded = await h.seedDocument({
        name: "Quote",
        typeSlug: "quote",
        projectId,
        text: sampledText(caseId, SIGNED, false),
        by: "admin",
      });
      return seeded.versionIds[0];
    });
    await inGroups(60, (i) =>
      h.run("add-evidence", "admin", {
        project_id: projectId,
        case_id: ids[i],
        kind: "document",
        document_version_id: versions[i],
        requirement_id: "terms",
      }),
    );
    await h.drain();
    await inGroups(60, (i) =>
      h.run("close-case", "admin", { project_id: projectId, case_id: ids[i], reason: "Done." }),
    );
    const proven = await between();
    expect(await provingAt(h, proven)).toBe(false);
    expect(proven.sampled).toBe(false);
    // A request whose every run is reused counts nothing, since proving is read for a run asked anew.
    vi.mocked(provingChecks).mockClear();
    await h.run("run-checks", "admin", {
      project_id: projectId,
      case_id: proven.case_id,
      requirement_id: "terms",
    });
    expect(provingChecks).not.toHaveBeenCalled();
    // Sixty-one scored, and the track record, like proving, reads the newest 60.
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: proven.case_id,
      reason: "Done.",
    });
    const read = await h.run<CaseDetail>("get-case", "admin", {
      project_id: projectId,
      case_id: proven.case_id,
    });
    expect(read.evidence.flatMap((e) => e.checks).map((c) => c.track_record)).toContain(
      "Reviewers agreed with this check in 60 of 60 scored runs.",
    );

    // A new model version starts proving again, and its runs name it.
    h.useModel(answersOnTerms(2));
    const swapped = await between();
    expect(swapped).toMatchObject({ model_version: "2", sampled: true });
    expect(await provingAt(h, swapped)).toBe(true);

    // So does a changed question under the first model.
    h.useModel(answersOnTerms(1));
    const asked = { ...signed, question: "Is the quote signed by both parties?" };
    const current = await h.run<{ current_version: { definition: ProcessDefinition } }>(
      "get-process",
      "admin",
      { project_id: projectId, process_id: processId },
    );
    const definition = current.current_version.definition;
    await h.run("save-process-version", "admin", {
      project_id: projectId,
      process_id: processId,
      definition: {
        ...definition,
        requirements: definition.requirements.map((r) =>
          r.id === "terms"
            ? { ...r, checks: r.checks?.map((c) => (c.id === signed.id ? asked : c)) }
            : r,
        ),
      },
    });
    const changed = await between(asked);
    expect(changed.sampled).toBe(true);
    expect(await provingAt(h, changed)).toBe(true);
    // Sixty cases is the rule's own count (A18), so this one case has two minutes, not thirty seconds.
  }, 120_000);
});
