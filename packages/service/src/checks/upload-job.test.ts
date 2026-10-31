import { CHECK_ADVICE, reviewerSentences, withChecksLine } from "@ofrecord/engine";
import { PortError } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { CaseDetail, EvidenceItem } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { bindQuote, purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";
import { versionChecks } from "./upload-job.ts";

const HOUR = 3_600_000;

/** A file added to a case is checked by a job, retried while the model does not answer (A). */
describe.skipIf(!hasDatabase())("the checks of a file added to a case", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let version = 0;
  /** A model of its own version, so no run an earlier test stored is reused. */
  const model = (options: Parameters<typeof scriptedModel>[0] = {}) => {
    version += 1;
    const m = scriptedModel({
      describe: { model: { name: "scripted", version: String(version) } },
      ...options,
    });
    h.useModel(m);
    return m;
  };
  const started = async (vendor: string) =>
    (await h.startPurchase({ amount: "100", vendor })).case.id;
  const runsOn = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{
        id: string;
        check_id: string;
        moment: string;
        result: string;
        unavailable_reason: string | null;
        inputs: { ref: { document_version_ids?: string[] } }[];
      }>(
        tx,
        sql`SELECT id, check_id, moment, result, unavailable_reason, inputs FROM check_runs WHERE case_id = ${caseId} ORDER BY id`,
      ),
    );
  const jobsFor = (versionId: string) =>
    h.sql("admin", (tx) =>
      rows<{ id: string }>(
        tx,
        sql`SELECT id FROM jobs WHERE kind = ${versionChecks.name} AND payload->>'document_version_id' = ${versionId}`,
      ),
    );

  beforeAll(async () => {
    h = await createHarness();
    ({ projectId, processId } = await purchaseWithChecks(h, {
      form: [yesNoCheck("vendor-named", [{ field: "vendor" }], { name: "Vendor named" })],
      quote: [
        yesNoCheck("quote-signed", [{ document: "quote" }], { name: "Quote signed" }),
        yesNoCheck("quote-dated", [{ document: "quote" }], { name: "Quote dated" }),
      ],
      documents: [yesNoCheck("reason-given", [{ field: "reason" }], { name: "Reason given" })],
    }));
  });
  afterAll(async () => {
    await h.close();
  });

  it("stores one upload run per check on the file's type, on its case", async () => {
    const m = model();
    const caseId = await started("Bound");
    const versionId = await bindQuote(h, caseId, "A signed quote.");
    await h.drain();
    const runs = await runsOn(caseId);
    expect(runs.map((r) => [r.check_id, r.moment, r.result])).toEqual([
      ["quote-signed", "upload", "clear"],
      ["quote-dated", "upload", "clear"],
    ]);
    expect(m.calls).toHaveLength(2);
    // The same file checked again on its case answers the stored runs.
    await h.sql("admin", (tx) =>
      versionChecks.enqueue(tx, scopeOf({ ...h.caller("admin"), now: h.clock.now() }), {
        project_id: projectId,
        case_id: caseId,
        document_version_id: versionId,
      }),
    );
    await h.drain();
    expect(await runsOn(caseId)).toHaveLength(2);
    expect(m.calls).toHaveLength(2);
  });

  it("asks again while the model does not answer, storing nothing, and stores what the last attempt got", async () => {
    const failing = model({ fail: "provider_error" });
    const caseId = await started("Away");
    await bindQuote(h, caseId, "A quote.");
    for (const attempt of [1, 2, 3]) {
      await h.drain();
      expect(failing.calls, `attempt ${attempt}`).toHaveLength(2 * attempt);
      expect(await runsOn(caseId)).toEqual([]);
      h.clock.advance(HOUR);
    }
    await h.drain();
    expect((await runsOn(caseId)).map((r) => [r.result, r.unavailable_reason])).toEqual([
      ["unavailable", "model_error"],
      ["unavailable", "model_error"],
    ]);
  });

  it("stores a refusal as could not run, refused, and never asks again", async () => {
    const refusing = model({ fail: "refused" });
    const caseId = await started("Refused");
    await bindQuote(h, caseId, "A refused quote.");
    await h.drain();
    h.clock.advance(HOUR);
    await h.drain();
    expect(refusing.calls).toHaveLength(2);
    expect((await runsOn(caseId)).map((r) => [r.result, r.unavailable_reason])).toEqual([
      ["unavailable", "refused"],
      ["unavailable", "refused"],
    ]);
  });

  it("keeps the runs an attempt answered, and asks the next only for those that timed out", async () => {
    let attempt = 0;
    const m = model({
      answers: {
        "quote-dated": () => {
          if (attempt < 2) throw new PortError("timeout", "The model did not answer in time.");
          return { type: "yes_no", yes: 0.9, confidence: 0.9 };
        },
      },
    });
    const caseId = await started("Mixed");
    await bindQuote(h, caseId, "A mixed quote.");
    attempt = 1;
    await h.drain();
    expect((await runsOn(caseId)).map((r) => [r.check_id, r.result])).toEqual([
      ["quote-signed", "clear"],
    ]);
    attempt = 2;
    h.clock.advance(HOUR);
    await h.drain();
    expect((await runsOn(caseId)).map((r) => [r.check_id, r.result])).toEqual([
      ["quote-signed", "clear"],
      ["quote-dated", "clear"],
    ]);
    expect(m.calls.map((c) => c.questions[0]?.id)).toEqual([
      "quote-signed",
      "quote-dated",
      "quote-dated",
    ]);
  });

  it("keeps a refusal as final when another check of the attempt timed out, so a retry asks only the timed out one (service C-1)", async () => {
    let attempt = 0;
    const m = model({
      answers: {
        "quote-signed": () => {
          throw new PortError("refused", "The model refused.");
        },
        "quote-dated": () => {
          if (attempt < 2) throw new PortError("timeout", "The model did not answer in time.");
          return { type: "yes_no", yes: 0.9, confidence: 0.9 };
        },
      },
    });
    const caseId = await started("Refused and late");
    await bindQuote(h, caseId, "A quote refused and late.");
    attempt = 1;
    await h.drain();
    attempt = 2;
    h.clock.advance(HOUR);
    await h.drain();
    expect((await runsOn(caseId)).map((r) => [r.check_id, r.unavailable_reason])).toEqual([
      ["quote-signed", "refused"],
      ["quote-dated", null],
    ]);
    expect(m.calls.map((c) => c.questions[0]?.id)).toEqual([
      "quote-signed",
      "quote-dated",
      "quote-dated",
    ]);
    const announced = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT 1 FROM events WHERE type = 'check_run.completed' AND case_id = ${caseId} AND payload->>'check_id' = 'quote-signed'`,
      ),
    );
    expect(announced).toHaveLength(1);
  });

  it("writes a run whose refusal trying again cannot change, and does not try again for it (service C-1)", async () => {
    const m = model({
      answers: {
        "quote-signed": () => {
          throw new PortError("access_revoked", "The model's key was revoked.");
        },
      },
    });
    const caseId = await started("Revoked");
    await bindQuote(h, caseId, "A quote under a revoked key.");
    await h.drain();
    h.clock.advance(HOUR);
    await h.drain();
    expect((await runsOn(caseId)).map((r) => [r.check_id, r.unavailable_reason])).toEqual([
      ["quote-signed", "model_error"],
      ["quote-dated", null],
    ]);
    expect(m.calls.map((c) => c.questions[0]?.id)).toEqual(["quote-signed", "quote-dated"]);
  });

  it("runs nothing with checks off", async () => {
    const m = model();
    await h.run("update-organization-settings", "admin", { checks_ceiling: "off" });
    try {
      const caseId = await started("Off");
      await bindQuote(h, caseId, "A quote.");
      await h.drain();
      expect(await runsOn(caseId)).toEqual([]);
      expect(m.calls).toEqual([]);
    } finally {
      await h.run("update-organization-settings", "admin", { checks_ceiling: null });
    }
  });

  it("checks only the file still on the case: a version replaced before its job ran has no run", async () => {
    model();
    const caseId = await started("Replaced");
    const { versionIds } = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      text: "A quote.",
      versions: 2,
    });
    for (const id of versionIds)
      await h.run("add-evidence", "requester", {
        project_id: projectId,
        case_id: caseId,
        kind: "document",
        document_version_id: id,
        requirement_id: "documents",
      });
    await h.drain();
    const read = (await runsOn(caseId)).map((r) => r.inputs[0]?.ref.document_version_ids);
    expect(read).toEqual([[versionIds[1]], [versionIds[1]]]);
  });

  it("enqueues nothing for a file whose type carries no check", async () => {
    model();
    const caseId = await started("Unchecked");
    const { versionIds } = await h.seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
      text: "Why.",
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionIds[0],
      requirement_id: "documents",
    });
    expect(await jobsFor(versionIds[0] as string)).toEqual([]);
  });

  it("enqueues the job for a file added on the emailed page too, which asks no model for a run stored (J-3)", async () => {
    const m = model();
    const caseId = await started("Emailed");
    const { versionIds } = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      text: "A quote.",
    });
    const versionId = versionIds[0] as string;
    await h.run(
      "add-evidence",
      "requester",
      {
        project_id: projectId,
        case_id: caseId,
        kind: "document",
        document_version_id: versionId,
        requirement_id: "documents",
      },
      { channel: "email" },
    );
    // Every channel's file is checked by its job; the page's own run, made first, is reused.
    expect(await jobsFor(versionId)).toHaveLength(1);
    await h.drain();
    const asked = m.calls.length;
    await h.drain();
    expect(m.calls).toHaveLength(asked);
  });

  it("shows each item the newest run of each check that read it, with the advice once any does", async () => {
    model();
    const values = {
      amount: { amount: "100", currency: "USD" },
      item: "Shown",
      vendor: "Shown",
      reason: "Why",
    };
    const intake = { project_id: projectId, process_id: processId };
    await h.run("run-checks", "requester", { ...intake, form: "purchase-request", values });
    const begun = await h.run<CaseDetail>("start-case", "requester", {
      ...intake,
      intake_values: values,
    });
    const caseId = begun.case.id;
    // The intake's run joined the case as it started, which the start's answer shows.
    expect(begun.evidence.map((e) => e.checks.length)).toEqual([1]);
    expect(begun.check_advice).toBe(CHECK_ADVICE);
    const versions = [
      await bindQuote(h, caseId, "A signed quote."),
      await bindQuote(h, caseId, "A second quote."),
    ];
    await bindQuote(h, await started("Elsewhere"), "A quote elsewhere.");
    await h.drain();
    const read = { project_id: projectId, case_id: caseId };
    const detail = await h.run<CaseDetail>("get-case", "reviewer", read);
    const clear = (name: string) => [name, [`The check ${name} found no concern. Confidence 90%.`]];
    expect(
      detail.evidence.map((e) => e.checks.map((c) => [c.check_name, c.reviewer_sentences])),
    ).toEqual([
      [clear("Vendor named")],
      [clear("Quote signed"), clear("Quote dated")],
      [clear("Quote signed"), clear("Quote dated")],
    ]);
    expect(detail.check_advice).toBe(CHECK_ADVICE);
    // A file's runs are those that read its own Version on this case.
    const readBy = await h.sql("admin", (tx) =>
      rows<{ id: string; version: string }>(
        tx,
        sql`SELECT id, inputs->0->'ref'->'document_version_ids'->>0 AS version FROM check_runs WHERE case_id = ${caseId} AND moment = 'upload'`,
      ),
    );
    for (const item of detail.evidence.slice(1)) {
      const mine = readBy.filter((r) => r.version === item.document_version_id).map((r) => r.id);
      expect(item.checks.map((c) => c.check_run_id).sort()).toEqual(mine.sort());
    }
    expect(versions).toEqual(detail.evidence.slice(1).map((e) => e.document_version_id));
    // The other reads that list evidence carry the same.
    const one = await h.run<EvidenceItem>("get-evidence", "reviewer", {
      evidence_id: detail.evidence[1]?.id,
    });
    expect(one.checks).toEqual(detail.evidence[1]?.checks);
    const listed = await h.run<{ items: EvidenceItem[] }>("list-evidence", "reviewer", read);
    expect(listed.items.map((e) => e.checks)).toEqual(detail.evidence.map((e) => e.checks));
  });

  it("shows the newest run of each check, and as of an instant the runs recorded by then", async () => {
    model();
    const caseId = await started("Newest");
    const versionId = await bindQuote(h, caseId, "A quote read twice.");
    const added = h.clock.now();
    h.clock.advance(60_000);
    await h.drain();
    const first = await runsOn(caseId);
    h.clock.advance(60_000);
    const between = h.clock.now();
    // A new model version asks again, so each check has a second, newer run.
    model();
    await h.sql("admin", (tx) =>
      versionChecks.enqueue(tx, scopeOf({ ...h.caller("admin"), now: h.clock.now() }), {
        project_id: projectId,
        case_id: caseId,
        document_version_id: versionId,
      }),
    );
    h.clock.advance(60_000);
    await h.drain();
    const newer = (await runsOn(caseId)).slice(first.length);
    const shown = async (asOf?: Date) =>
      (
        await h.run<CaseDetail>("get-case", "reviewer", {
          project_id: projectId,
          case_id: caseId,
          ...(asOf ? { as_of: asOf.toISOString() } : {}),
        })
      ).evidence
        .find((e) => e.document_version_id === versionId)
        ?.checks.map((c) => c.check_run_id);
    expect(await shown()).toEqual(newer.map((r) => r.id));
    expect(await shown(between)).toEqual(first.map((r) => r.id));
    expect(await shown(added)).toEqual([]);
  });

  it("shows a requirement's check that reads no file on the requirement, with the requester's sentence", async () => {
    model();
    const caseId = await started("Fileless");
    await bindQuote(h, caseId, "A quote.");
    await h.drain();
    await h.run("run-checks", "requester", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "documents",
    });
    const detail = await h.run<CaseDetail>("get-case", "reviewer", {
      project_id: projectId,
      case_id: caseId,
    });
    expect(detail.requirement_checks.documents).toMatchObject([
      {
        check_name: "Reason given",
        result: "clear",
        requester_sentence: null,
        reviewer_sentences: reviewerSentences({
          name: "Reason given",
          settingInForce: "advise",
          result: "clear",
          unavailableReason: null,
          confidence: 0.9,
          steering: false,
          cut: false,
        }),
      },
    ]);
    expect(detail.evidence.flatMap((e) => e.checks.map((c) => c.check_name))).not.toContain(
      "Reason given",
    );
    // Among the conditions of its decision, after its evidence (GitHub's merge box).
    const documents = detail.evaluation.requirements.find((r) => r.id === "documents");
    expect(documents?.checklist.map((l) => l.kind)).toEqual(["evidence", "checks"]);
    expect(documents?.checklist[1]).toEqual(
      withChecksLine([], [{ name: "Reason given", result: "clear" }])[0],
    );
  });

  it("says a check is still running until its job finishes, never that none found a concern", async () => {
    model();
    const caseId = await started("Running");
    await bindQuote(h, caseId, "A quote still being read.");
    const line = async () =>
      (
        await h.run<CaseDetail>("get-case", "reviewer", { project_id: projectId, case_id: caseId })
      ).evaluation.requirements
        .find((r) => r.id === "documents")
        ?.checklist.find((l) => l.kind === "checks");
    const shown = (result: "running" | "clear") =>
      withChecksLine(
        [],
        ["Check one", "Check two"].map((name) => ({ name, result })),
      )[0];
    expect(await line()).toEqual(shown("running"));
    await h.drain();
    expect(await line()).toEqual(shown("clear"));
  });
});
