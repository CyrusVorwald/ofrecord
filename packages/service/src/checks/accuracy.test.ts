import { canonical } from "@ofrecord/engine";
import type { AnswerInput } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { HeldCheck, ProcessDefinition } from "@ofrecord/schemas";
import type { getCheckAccuracy } from "@ofrecord/schemas/contracts/checks";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { z } from "zod";
import { one } from "../session/index.ts";
import {
  bindQuote,
  purchaseWithChecks,
  sampledText,
  terms,
  yesNoCheck,
} from "../testing/checks.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  type Person,
} from "../testing/harness.ts";

type Accuracy = z.output<typeof getCheckAccuracy.output>;

const SIGNED = "A signed and dated quote.";
const UNSIGNED = "An unsigned quote, dated.";
const UNDATED = "A signed quote, undated.";

/**
 * Hits, misses, and false alarms follow the definitions, and the same `as_of` gives the same
 * figures (A11): a fixture history of eight cases, each ending one way, read twice.
 */
describe.skipIf(!hasDatabase())("check accuracy", () => {
  let h: Harness;
  let projectId: string;
  let processId: string;
  let objectId: string;
  /** Before the second case's return, and after everything. */
  let beforeReturn: Date;
  let end: Date;
  let hiddenCase: string;

  const says = (word: RegExp) => (_: unknown, input: AnswerInput) => ({
    type: "yes_no" as const,
    yes: input.state.some((s) => word.test(s.text)) ? 0.1 : 0.9,
    confidence: 0.9,
  });
  const choice = (word: RegExp) => (_: unknown, input: AnswerInput) => {
    const yes = !input.state.some((s) => word.test(s.text));
    return {
      type: "choice" as const,
      choices: [
        { id: "yes", probability: yes ? 0.9 : 0.1 },
        { id: "no", probability: yes ? 0.1 : 0.9 },
      ],
      confidence: 0.9,
    };
  };
  const model = scriptedModel({
    answers: {
      "docs-signed": says(/unsigned/),
      "quote-dated": says(/undated/),
      "terms-signed": choice(/unsigned/),
      "terms-dated": choice(/undated/),
    },
  });

  const accuracy = (person: Person, extra: Record<string, unknown> = {}) =>
    h.run<Accuracy>("get-check-accuracy", person, {
      project_id: projectId,
      process_id: processId,
      as_of: end.toISOString(),
      ...extra,
    });
  const ofCheck = (a: Accuracy, id: string) => a.checks.find((c) => c.check_id === id);

  /** A case with `text` on its quote and a justification, its quote checked. */
  const ready = async (text: string) => {
    const caseId = (await h.startPurchase({ amount: "100" })).case.id;
    await bindQuote(h, caseId, text);
    const { versionIds } = await h.seedDocument({
      name: "Justification",
      typeSlug: "justification",
      projectId,
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionIds[0],
      requirement_id: "documents",
    });
    await h.drain();
    return caseId;
  };
  const submit = (caseId: string, extra: Record<string, unknown> = {}) =>
    h.decide("requester", caseId, "documents", "Submit", extra);
  const submitted = async (text: string) => {
    const caseId = await ready(text);
    await submit(caseId);
    return caseId;
  };
  const approve = (caseId: string) => h.decide("reviewer", caseId, "budget", "Approve");
  const sendBack = (caseId: string, asks?: { about: Record<string, unknown> }[]) =>
    h.decide("reviewer", caseId, "budget", "Return", {
      rationale: "Fix the quote.",
      ...(asks ? { asks: asks.map((a) => ({ ...a, origin: "named" })) } : {}),
    });

  beforeAll(async () => {
    h = await createHarness();
    h.useModel(model);
    ({ projectId, processId, objectId } = await purchaseWithChecks(h, {
      form: [
        yesNoCheck("vendor-given", [{ field: "vendor" }], {
          name: "Vendor given",
          setting: "require",
        }),
      ],
      quote: [
        yesNoCheck("docs-signed", [{ document: "quote" }], { name: "Quote signed" }),
        yesNoCheck("quote-dated", [{ document: "quote" }], {
          name: "Quote dated",
          setting: "require",
        }),
      ],
      requirements: [terms],
    }));
    const step = () => h.clock.advance(60_000);
    // Clear, then accepted: both of its quote's checks hit.
    await approve(await submitted(SIGNED));
    step();
    // Clear, then returned for the check: a miss.
    const missed = await submitted(SIGNED);
    beforeReturn = h.clock.now();
    step();
    await sendBack(missed, [{ about: { check: "docs-signed" } }]);
    step();
    // A concern under advise, then returned for the check: a hit.
    await sendBack(await submitted(UNSIGNED), [{ about: { check: "docs-signed" } }]);
    step();
    // A concern submitted past with a reason, then accepted: a false alarm.
    const held = await ready(UNDATED);
    const [run] = (await failure(submit(held))).details.checks as HeldCheck[];
    await submit(held, {
      check_overrides: [{ check_run_id: run?.check_run_id, reason_kind: "check_wrong" }],
    });
    await approve(held);
    step();
    // Returned without asks, and for a document: neither is scored.
    await sendBack(await submitted(SIGNED));
    await sendBack(await submitted(SIGNED), [{ about: { document: "quote" } }]);
    step();
    // Still open.
    await submitted(SIGNED);
    // Rejected: the start's run is scored as rejected, the quote's as accepted.
    const rejected = await submitted(SIGNED);
    await approve(rejected);
    await h.decide("approver", rejected, "approval", "Reject", { rationale: "Not now." });
    step();
    // A case the admin started, whose run of a deciding check the sample holds hidden.
    hiddenCase = (await h.startPurchase({ amount: "100", by: "admin" })).case.id;
    const seeded = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId,
      text: sampledText(hiddenCase, SIGNED, true),
      by: "admin",
    });
    await h.run("add-evidence", "admin", {
      project_id: projectId,
      case_id: hiddenCase,
      kind: "document",
      document_version_id: seeded.versionIds[0],
      requirement_id: "terms",
    });
    await h.drain();
    step();
    end = h.clock.now();
  });
  afterAll(async () => {
    await h.close();
  });

  it("A11: follows the definitions for each check, and gives the same bytes for the same instant", async () => {
    const first = await accuracy("admin");
    expect(canonical(await accuracy("admin"))).toBe(canonical(first));
    expect(first.checks.map((c) => c.check_id)).toEqual([
      "docs-signed",
      "quote-dated",
      "terms-dated",
      "terms-signed",
      "vendor-given",
    ]);
    expect(ofCheck(first, "docs-signed")).toMatchObject({
      check_name: "Quote signed",
      attached_to: "document_type",
      setting: "advise",
      proving: null,
      figures: {
        runs: { clear: 8, concern: 1, unsure: 0, unavailable: 0, hidden: 0 },
        submissions: {
          returned_for_check: 2,
          returned_for_other_reason: 1,
          returned_without_asks: 1,
          accepted: 3,
          rejected: 0,
          open: 1,
        },
        hits: 4,
        misses: 1,
        false_alarms: 0,
        not_scored: 3,
        clear_hits: 3,
        from_sample: 0,
        accuracy: 0.8,
        agreement_when_clear: 0.75,
      },
    });
    expect(ofCheck(first, "quote-dated")?.figures).toMatchObject({
      runs: { clear: 8, concern: 1 },
      hits: 2,
      misses: 0,
      false_alarms: 1,
      not_scored: 5,
      accuracy: 2 / 3,
      agreement_when_clear: 1,
    });
    // The start's runs: any person's return on the case counts, and only an approved or closed end accepts.
    expect(ofCheck(first, "vendor-given")?.figures.submissions).toEqual({
      returned_for_check: 0,
      returned_for_other_reason: 3,
      returned_without_asks: 1,
      accepted: 0,
      rejected: 1,
      open: 4,
    });
    const version = ofCheck(first, "docs-signed")?.by_version;
    expect(version?.map((v) => [v.version_number, v.figures.hits])).toEqual([[2, 4]]);
    expect(ofCheck(first, "docs-signed")?.by_model).toEqual([
      expect.objectContaining({ adapter: "scripted", model_name: "scripted", model_version: "1" }),
    ]);
    expect(first.totals.hits).toBe(6);
  });

  it("A11: as of before a return gives the figures before it", async () => {
    const before = await accuracy("admin", {
      as_of: beforeReturn.toISOString(),
      check_id: "docs-signed",
    });
    expect(before.checks.map((c) => c.check_id)).toEqual(["docs-signed"]);
    expect(before.totals).toMatchObject({
      hits: 1,
      misses: 0,
      submissions: { accepted: 1, open: 1, returned_for_check: 0 },
    });
  });

  it("counts a result the sample hides as hidden, then scores it once a person decides", async () => {
    expect(ofCheck(await accuracy("admin"), "terms-signed")).toMatchObject({
      setting: "decide",
      proving: true,
      figures: { runs: { clear: 0, hidden: 1 }, hits: 0, from_sample: 0 },
    });
    h.clock.advance(60_000);
    await h.decide("reviewer", hiddenCase, "terms", "Acknowledge");
    h.clock.advance(60_000);
    const after = await accuracy("admin", { as_of: h.clock.now().toISOString() });
    expect(ofCheck(after, "terms-signed")?.figures).toMatchObject({
      runs: { clear: 1, hidden: 0 },
      hits: 1,
      from_sample: 1,
      agreement_when_clear: 1,
    });
  });

  it("counts only the cases the caller can see", async () => {
    const own = await accuracy("requester");
    expect(own.checks.map((c) => c.check_id)).not.toContain("terms-signed");
    expect(ofCheck(own, "vendor-given")?.figures.submissions.open).toBe(3);
    expect(ofCheck(own, "docs-signed")?.figures.hits).toBe(4);
  });

  it("carries the figures into verification and audits a changed setting with them", async () => {
    const current = await h.sql("admin", (tx) =>
      one<{ definition: ProcessDefinition }>(
        tx,
        sql`SELECT v.definition FROM processes p JOIN process_versions v ON v.id = p.current_version_id WHERE p.id = ${processId}`,
      ),
    );
    const base = current?.definition as ProcessDefinition;
    const withQuote = (patch: Record<string, unknown>) => ({
      ...base,
      documentTypes: base.documentTypes?.map((t) => ({
        ...t,
        checks: t.checks.map((c) => (c.id === "docs-signed" ? { ...c, ...patch } : c)),
      })),
    });
    const findings = async (definition: ProcessDefinition) =>
      (
        await h.run<{ findings: { code: string; message: string }[] }>("check-process", "admin", {
          project_id: projectId,
          object_id: objectId,
          process_id: processId,
          definition,
        })
      ).findings.filter((f) => f.code === "check-setting-raised" || f.code === "check-unproven");
    expect((await findings(withQuote({ setting: "require" }))).map((f) => f.message)).toEqual([
      "Quote signed moves from advise to require. Reviewers agreed with it in 4 of 5 scored runs.",
    ]);
    // A threshold alone raises nothing, and is audited with the figures.
    expect(await findings(withQuote({ threshold: 0.7 }))).toEqual([]);
    const saved = await h.run<{ id: string; verification_report: unknown }>(
      "save-process-version",
      "admin",
      { project_id: projectId, process_id: processId, definition: withQuote({ threshold: 0.7 }) },
    );
    expect(await h.auditDetails("check.setting_changed", saved.id)).toEqual([
      expect.objectContaining({
        check_id: "docs-signed",
        check_name: "Quote signed",
        from: { setting: "advise", threshold: null, sample: null },
        to: { setting: "advise", threshold: 0.7, sample: null },
        figures: { hits: 4, misses: 1, false_alarms: 0, scored: 5 },
      }),
    ]);
    // Moved to Terms acknowledged to decide, on its own track, it warns with its figures.
    const quote = base.documentTypes?.[0]?.checks.find((c) => c.id === "docs-signed");
    const deciding = {
      ...base,
      documentTypes: base.documentTypes?.map((t) => ({
        ...t,
        checks: t.checks.filter((c) => c.id !== "docs-signed"),
      })),
      requirements: base.requirements.map((r) =>
        r.id === "terms"
          ? { ...r, checks: [...(r.checks ?? []), { ...quote, setting: "decide", threshold: 0.8 }] }
          : r,
      ),
    } as ProcessDefinition;
    expect((await findings(deciding)).map((f) => f.message)).toContain(
      "Quote signed is set to decide but has 5 scored submissions.",
    );
  });
});
