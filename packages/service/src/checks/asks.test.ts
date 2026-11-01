import {
  ASKS_LINE,
  ASKS_UNAVAILABLE,
  askStandingSentence,
  askTally,
  askText,
  overrideConfirmation,
  refusals,
  returnedLead,
  returnedMissing,
} from "@ofrecord/engine";
import type { AnswerInput } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type {
  CaseDetail,
  HeldCheck,
  ProcessDefinition,
  ReturnedAsks,
  StoredReturnAsk,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { addFile, purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import { createHarness, failure, type Harness, hasDatabase } from "../testing/harness.ts";
import { RESUBMIT_QUESTIONS, SUGGEST_QUESTIONS } from "./asks.ts";
import { CHECK_RUNS_PER_MINUTE } from "./operations.ts";

/**
 * Return asks (docs/assisted-submission.md, Return asks; A10): the reviewer's reason suggests asks
 * from a closed list, the Return carries those kept, numbered and worded by the server, and the
 * resubmission is read against them in code and by the model; by hand when no model answers.
 */
describe.skipIf(!hasDatabase())("return asks", () => {
  let h: Harness;
  let projectId: string;
  const candidateKeys = [
    "check:vendor-on-quote",
    "document:quote",
    "document:justification",
    "field:item",
    "field:amount",
    "field:vendor",
    "field:urgent",
    "field:category",
  ];
  const no = { type: "yes_no", yes: 0.05, confidence: 0.95 } as const;
  const yes = { type: "yes_no", yes: 0.95, confidence: 0.95 } as const;
  /** Suggests the quote alone; each resubmission's question answers `resubmitted`. */
  const model = (resubmitted: Record<string, typeof yes | typeof no> = {}) => {
    const m = scriptedModel({
      answers: {
        ...Object.fromEntries(candidateKeys.map((k) => [`suggest:${k}`, no])),
        "suggest:document:quote": yes,
        "vendor-on-quote": (_, input: AnswerInput) =>
          input.state.some((s) => /acme/i.test(s.text)) ? yes : no,
        ...resubmitted,
      },
    });
    h.useModel(m);
    return m;
  };

  beforeAll(async () => {
    h = await createHarness();
    const installed = await purchaseWithChecks(h, {
      documents: [
        yesNoCheck("vendor-on-quote", [{ document: "quote" }], { name: "Vendor on quote" }),
      ],
    });
    projectId = installed.projectId;
  });
  afterAll(async () => {
    await h?.close();
  });

  const suggest = (caseId: string, rationale?: string, extra: Record<string, unknown> = {}) =>
    h.run<{
      candidates: {
        about: StoredReturnAsk["about"];
        label: string;
        text: string;
        suggested: boolean;
        check_run_id: string | null;
      }[];
      line: string;
    }>("suggest-return-asks", "approver", {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "approval",
      outcome: "Return",
      ...(rationale === undefined ? {} : { rationale }),
      ...extra,
    });
  /** Returns the case with `asks`; the clock then moves on, so what follows is after it. */
  const returnWith = async (
    caseId: string,
    asks: unknown[],
    rationale = "The quote is not signed.",
  ) => {
    await h.decide("approver", caseId, "approval", "Return", { rationale, asks });
    h.clock.advance(1000);
  };
  const runsOf = (caseId: string) =>
    h.sql("admin", (tx) =>
      rows<{
        check_id: string;
        attached_to: string;
        moment: string;
        decision_id: string | null;
        ask_id: string | null;
        case_requirement_id: string | null;
        result: string;
        inputs: { source: string; label: string; sent: boolean }[];
      }>(
        tx,
        sql`SELECT check_id, attached_to, moment, decision_id, ask_id, case_requirement_id, result, inputs
              FROM check_runs WHERE case_id = ${caseId} AND attached_to = 'return_ask' ORDER BY id`,
      ),
    );
  const storedAsks = (caseId: string) =>
    h.sql("admin", async (tx) =>
      (
        await rows<{ asks: StoredReturnAsk[] }>(
          tx,
          sql`SELECT asks FROM decisions WHERE case_id = ${caseId} AND effect = 'returns' ORDER BY id DESC`,
        )
      ).map((d) => d.asks),
    );
  const assignment = async (caseId: string) => {
    const detail = await h.run<CaseDetail>("get-case", "requester", {
      project_id: projectId,
      case_id: caseId,
    });
    const open = detail.assignments.find((a) => a.requirement_id === "documents");
    return h.run<{ returned_asks: ReturnedAsks | null }>("get-assignment", "requester", {
      assignment_id: open?.id,
    });
  };
  const asksOn = async (caseId: string, person: "approver" | "requester" = "approver") =>
    (await h.run<CaseDetail>("get-case", person, { project_id: projectId, case_id: caseId }))
      .returned_asks.documents;
  const quoteOf = async (caseId: string) => {
    const [quote] = await h.sql("admin", (tx) =>
      rows<{ document_id: string }>(
        tx,
        sql`SELECT e.document_id FROM evidence e JOIN documents d ON d.id = e.document_id
             WHERE e.case_id = ${caseId} AND d.document_type_slug = 'quote' LIMIT 1`,
      ),
    );
    return quote?.document_id as string;
  };
  const bindQuote = (caseId: string, versionId: string | undefined) =>
    h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: versionId,
      requirement_id: "documents",
    });
  /** A newer Version of the case's quote, holding `text`, added in its place. */
  const newQuote = async (caseId: string, text: string) => {
    await addFile(h, caseId, { text, documentId: await quoteOf(caseId), projectId });
  };
  /** A newer Version of the case's quote in a format no text Rendition reads, added in its place. */
  const unreadQuote = async (caseId: string) => {
    const documentId = await quoteOf(caseId);
    const type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const started = await h.run<{ file_id: string }>("create-document-version", "requester", {
      document_id: documentId,
      content_type: type,
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(`${h.organization.organizationId}/${started.file_id}`, bytes, type);
    const version = await h.run<{ id: string }>("confirm-document-version", "requester", {
      document_id: documentId,
      file_id: started.file_id,
      original_name: "quote.docx",
    });
    await h.drain();
    await bindQuote(caseId, version.id);
  };
  /** Values on the case's record, set or cleared by the requester. */
  const setRecord = async (caseId: string, values: Record<string, unknown>) => {
    const detail = await h.run<CaseDetail>("get-case", "requester", {
      project_id: projectId,
      case_id: caseId,
    });
    await h.run("update-record", "requester", { record_id: detail.case.record_id, values });
  };
  const setVendor = (caseId: string, vendor: string) => setRecord(caseId, { vendor });
  const resubmit = (caseId: string, extra: Record<string, unknown> = {}) =>
    h.decide("requester", caseId, "documents", "Submit", extra);
  /** A case at Approval, returned with the quote, the vendor, and words of the reviewer's own. */
  const returned = async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    const { candidates } = await suggest(c.id, "The quote is not signed.");
    const quote = candidates.find((x) => "document" in x.about && x.about.document === "quote");
    await returnWith(c.id, [
      { about: { document: "quote" }, origin: "suggested", check_run_id: quote?.check_run_id },
      { about: { field: "vendor" }, origin: "named" },
      { about: { other: true }, origin: "named", text: "Sign the second page." },
    ]);
    return c.id;
  };

  it("suggests from the reason, one fixed question a candidate, the reason and label as state", async () => {
    const m = model();
    const c = (await h.purchaseToApproval()).case;
    const reason = "The quote is not signed by Northwind.";
    const answer = await suggest(c.id, reason);
    expect(answer.line).toBe(ASKS_LINE);
    expect(answer.candidates.map((x) => [x.about, x.label, x.text, x.suggested])).toEqual([
      [
        { check: "vendor-on-quote" },
        "Vendor on quote",
        askText({ check: "Vendor on quote" }),
        false,
      ],
      [{ document: "quote" }, "Quote", askText({ document: "Quote", bound: true }), true],
      [
        { document: "justification" },
        "Justification",
        askText({ document: "Justification", bound: true }),
        false,
      ],
      [{ field: "item" }, "Item", askText({ field: "Item", filled: true }), false],
      [{ field: "amount" }, "Amount", askText({ field: "Amount", filled: true }), false],
      [{ field: "vendor" }, "Vendor", askText({ field: "Vendor", filled: true }), false],
      // Left empty at intake: the requester's to fill.
      [{ field: "urgent" }, "Urgent", askText({ field: "Urgent", filled: false }), false],
      [{ field: "category" }, "Category", askText({ field: "Category", filled: false }), false],
    ]);
    const runs = await runsOf(c.id);
    expect(runs.map((r) => r.check_id)).toEqual(candidateKeys.map((k) => `suggest:${k}`));
    expect(answer.candidates.every((x) => x.check_run_id)).toBe(true);
    for (const r of runs) {
      expect(r).toMatchObject({
        attached_to: "return_ask",
        moment: "return",
        decision_id: null,
        ask_id: null,
        case_requirement_id: null,
      });
      expect(r.inputs.map((i) => [i.source, i.label, i.sent])).toEqual([
        ["return_reason", "Reason for return", true],
        ["label", "What may be asked for", true],
      ]);
    }
    const kinds = { check: "check", document: "document", field: "field" } as const;
    const calls = m.calls.filter((call) => call.questions[0]?.id.startsWith("suggest:"));
    expect(calls).toHaveLength(candidateKeys.length);
    for (const call of calls) {
      // One question, picked by kind, and no steering probe: the state is the reason and a label.
      expect(call.questions).toHaveLength(1);
      const [question] = call.questions;
      const kind = question?.id.split(":")[1] as keyof typeof kinds;
      expect(question?.question).toBe(SUGGEST_QUESTIONS[kinds[kind]]);
      expect(question?.question).not.toContain("Northwind");
      expect(call.state.map((s) => [s.source, s.text])).toEqual([
        ["return_reason", reason],
        ["label", expect.any(String)],
      ]);
    }
    // Asked again over the same reason, the stored runs answer and no model is called.
    const before = m.calls.length;
    expect((await suggest(c.id, reason)).candidates.map((x) => x.check_run_id)).toEqual(
      answer.candidates.map((x) => x.check_run_id),
    );
    expect(m.calls.length).toBe(before);
  });

  it("answers the candidates and asks nothing over a blank reason", async () => {
    const m = model();
    const c = (await h.purchaseToApproval()).case;
    const calls = m.calls.length;
    for (const rationale of [undefined, "   "]) {
      const answer = await suggest(c.id, rationale);
      expect(answer.line).toBe(ASKS_LINE);
      expect(answer.candidates).toHaveLength(candidateKeys.length);
      expect(answer.candidates.every((x) => !x.suggested && x.check_run_id === null)).toBe(true);
    }
    expect(m.calls.length).toBe(calls);
    expect(await runsOf(c.id)).toEqual([]);
  });

  it("asks to fill a field left empty and to change one that holds a value", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    const urgent = async () =>
      (await suggest(c.id)).candidates.find((x) => "field" in x.about && x.about.field === "urgent")
        ?.text;
    // The intake left Urgent empty: still the requester's to give.
    expect(await urgent()).toBe(askText({ field: "Urgent", filled: false }));
    await setRecord(c.id, { urgent: true });
    expect(await urgent()).toBe(askText({ field: "Urgent", filled: true }));
    // A Return may ask for it either way.
    await setRecord(c.id, { urgent: null });
    await returnWith(c.id, [{ about: { field: "urgent" }, origin: "named" }]);
    expect((await asksOn(c.id))?.asks.map((a) => a.sentence)).toEqual([
      askStandingSentence("to_do", askText({ field: "Urgent", filled: false })),
    ]);
  });

  it("suggests nothing and says so when no model answers; with checks off it stores nothing", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    h.useModel(scriptedModel({ fail: "provider_error" }));
    const away = await suggest(c.id, "The quote is wrong.");
    expect(away.line).toBe(ASKS_UNAVAILABLE);
    expect(away.candidates.some((x) => x.suggested)).toBe(false);
    expect((await runsOf(c.id)).map((r) => r.result)).toEqual(
      candidateKeys.map(() => "unavailable"),
    );
    h.useModel(undefined);
    const off = await suggest(c.id, "The quote is wrong again.");
    expect(off.line).toBe(ASKS_UNAVAILABLE);
    expect(off.candidates.map((x) => x.text)).toEqual(away.candidates.map((x) => x.text));
    expect(await runsOf(c.id)).toHaveLength(candidateKeys.length);
  });

  it("refuses whoever may not return the requirement, or decided what it returns, and an outcome that does not return", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    const requester = await failure(
      h.run("suggest-return-asks", "requester", {
        project_id: projectId,
        case_id: c.id,
        requirement_id: "approval",
        outcome: "Return",
        rationale: "x",
      }),
    );
    expect(requester.details.refusal).toMatchObject({ code: "not-eligible" });
    await h.grantRole("requester", "Approver");
    const submitted = await failure(
      h.run("suggest-return-asks", "requester", {
        project_id: projectId,
        case_id: c.id,
        requirement_id: "approval",
        outcome: "Return",
      }),
    );
    await h.revokeGrants("requester", { role: "Approver" });
    expect(submitted.details.refusal).toMatchObject({ code: "separation-of-duties" });
    const approve = await failure(suggest(c.id, "Fine.", { outcome: "Approve" }));
    expect([approve.code, approve.details.issues]).toEqual([
      "invalid",
      [{ path: ["outcome"], message: "Only a return carries asks." }],
    ]);
  });

  it("refuses in the engine's words what the decision it would return could not be", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    const ask = (
      extra: Record<string, unknown>,
      person: Parameters<Harness["run"]>[1] = "approver",
    ) =>
      failure(
        h.run("suggest-return-asks", person, {
          project_id: projectId,
          case_id: c.id,
          requirement_id: "approval",
          outcome: "Return",
          rationale: "Not signed.",
          ...extra,
        }),
      );
    const refusedAs = async (
      extra: Record<string, unknown>,
      person?: Parameters<Harness["run"]>[1],
    ) => ((await ask(extra, person)).details.refusal as { code: string }).code;
    const refusalOf = async (
      extra: Record<string, unknown>,
      person?: Parameters<Harness["run"]>[1],
    ) => (await ask(extra, person)).details.refusal;
    expect(await refusalOf({ requirement_id: "nowhere" })).toEqual(refusals.unknownRequirement());
    expect(await refusedAs({ outcome: "Nope" })).toBe("unknown-outcome");
    const system = h.caller("admin", {
      actor: { id: h.organization.systemActorId, kind: "system", displayName: "System" },
      session: {
        organizationId: h.organization.organizationId,
        actorId: h.organization.systemActorId,
      },
    });
    expect(await refusedAs({}, system)).toBe("not-a-person");
    // A case whose Approval cites a policy with no version in force yet.
    const policy = await h.run<{ id: string }>("create-policy", "admin", {
      name: "Future rule",
      slug: "future-rule",
    });
    await h.run("save-policy-version", "admin", {
      policy_id: policy.id,
      text: "Applies from 2030.",
      effective_from: "2030-01-01",
    });
    const citing = (cites: (have: string[]) => string[]) =>
      h.reviseProcess((d) => ({
        ...d,
        requirements: d.requirements.map((r) =>
          r.id === "approval" ? { ...r, cites: cites(r.cites ?? []) } : r,
        ),
      }));
    await citing((have) => [...have, "future-rule"]);
    try {
      const future = (await h.purchaseToApproval({ vendor: "Future vendor" })).case;
      const early = await failure(
        h.run("suggest-return-asks", "approver", {
          project_id: projectId,
          case_id: future.id,
          requirement_id: "approval",
          outcome: "Return",
          rationale: "Not signed.",
        }),
      );
      expect(early.details.refusal).toMatchObject({ code: "no-policy-version" });
    } finally {
      await citing((have) => have.filter((slug) => slug !== "future-rule"));
    }
    await h.run("remove-requirement", "admin", {
      project_id: projectId,
      case_id: c.id,
      requirement_id: "budget",
      reason: "Paid from petty cash.",
    });
    expect(await refusalOf({ requirement_id: "budget" }, "reviewer")).toEqual(
      refusals.removedRequirement("Budget review", h.clock.now()),
    );
    await h.run("close-case", "admin", {
      project_id: projectId,
      case_id: c.id,
      reason: "Bought elsewhere.",
    });
    expect(await refusalOf({})).toEqual(refusals.ended("closed", h.clock.now()));
    // Before its documents are in, Approval waits on them.
    const fresh = (await h.startPurchase({ amount: "30000", vendor: "Early vendor" })).case;
    const early = await failure(
      h.run("suggest-return-asks", "approver", {
        project_id: projectId,
        case_id: fresh.id,
        requirement_id: "approval",
        outcome: "Return",
        rationale: "Too soon.",
      }),
    );
    expect(early.details.refusal).toMatchObject({ code: "blocked" });
    // Under its threshold, Legal review does not apply, so it takes no decision.
    const small = (await h.startPurchase({ amount: "700", vendor: "Small vendor" })).case;
    const inapplicable = await failure(
      h.run("suggest-return-asks", "reviewer", {
        project_id: projectId,
        case_id: small.id,
        requirement_id: "legal",
        outcome: "Return",
        rationale: "Not ours.",
      }),
    );
    expect(inapplicable.details.refusal).toMatchObject({ code: "not-open" });
  });

  it("stores the asks kept on the decision, numbered and worded by the server", async () => {
    const caseId = await returned();
    const [asks] = await storedAsks(caseId);
    expect(asks).toEqual([
      {
        id: "1",
        about: { document: "quote" },
        text: askText({ document: "Quote", bound: true }),
        origin: "suggested",
        check_run_id: expect.any(String),
      },
      {
        id: "2",
        about: { field: "vendor" },
        text: askText({ field: "Vendor", filled: true }),
        origin: "named",
      },
      { id: "3", about: { other: true }, text: "Sign the second page.", origin: "named" },
    ]);
  });

  it("refuses at its field an ask outside the list, twice, from another run or case or a run that said no, or off a return", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    const { candidates } = await suggest(c.id, "The quote is not signed.");
    const runOf = (key: string) => candidates.find((x) => JSON.stringify(x.about) === key);
    const issues = async (outcome: string, asks: unknown[]) =>
      (await failure(h.decide("approver", c.id, "approval", outcome, { rationale: "Why.", asks })))
        .details.issues;
    expect(
      await issues("Return", [
        { about: { field: "reason" }, origin: "named" },
        { about: { field: "vendor" }, origin: "named" },
        { about: { field: "vendor" }, origin: "named" },
        {
          about: { document: "justification" },
          origin: "suggested",
          check_run_id: runOf('{"document":"quote"}')?.check_run_id,
        },
      ]),
    ).toEqual([
      { path: ["asks", 0, "about"], message: "That is not something this return can ask for." },
      { path: ["asks", 2, "about"], message: "Each thing is asked for once." },
      { path: ["asks", 3, "check_run_id"], message: "That check run did not suggest this ask." },
    ]);
    const elsewhere = (await suggest((await h.purchaseToApproval()).case.id, "Unsigned."))
      .candidates;
    const notSuggested = "That check run did not suggest this ask.";
    expect(
      await issues("Return", [
        {
          about: { document: "quote" },
          origin: "suggested",
          check_run_id: elsewhere.find((x) => JSON.stringify(x.about) === '{"document":"quote"}')
            ?.check_run_id,
        },
        {
          about: { field: "vendor" },
          origin: "suggested",
          check_run_id: runOf('{"field":"vendor"}')?.check_run_id,
        },
      ]),
    ).toEqual([
      { path: ["asks", 0, "check_run_id"], message: notSuggested },
      { path: ["asks", 1, "check_run_id"], message: notSuggested },
    ]);
    expect(await issues("Approve", [{ about: { field: "vendor" }, origin: "named" }])).toEqual([
      { path: ["asks"], message: "Only a return carries asks." },
    ]);
    const typed = await failure(
      h.decide("approver", c.id, "approval", "Return", {
        asks: [{ about: { field: "vendor" }, origin: "named", text: "Change it." }],
      }),
    );
    // The shared schema words the issue, and its own test pins it: here, where it lands.
    expect(typed.details.issues).toMatchObject([
      { path: ["asks", 0, "text"], code: "invalid_value" },
    ]);
    // Words of the reviewer's own may repeat; nothing was recorded by the refusals.
    expect(await storedAsks(c.id)).toEqual([]);
    // An empty list is no asks, on any Outcome.
    await h.decide("approver", c.id, "approval", "Approve", { asks: [] });
  });

  it("reads the same quote added again as no new quote, as the engine does (clarity critique, requester)", async () => {
    model();
    const c = (await h.startPurchase({ amount: "900", vendor: "Northwind", item: "Same quote" }))
      .case;
    await addFile(h, c.id, { text: "Quote from Northwind, unsigned.", projectId });
    await h.decide("requester", c.id, "documents", "Submit");
    await h.decide("reviewer", c.id, "budget", "Approve");
    await returnWith(c.id, [{ about: { document: "quote" }, origin: "named" }]);
    // The very bytes sent back, added again as a new version.
    await newQuote(c.id, "Quote from Northwind, unsigned.");
    const same = await asksOn(c.id, "requester");
    expect(same?.asks.map((a) => a.standing)).toEqual(["to_do"]);
    const detail = await h.run<CaseDetail>("get-case", "requester", {
      project_id: projectId,
      case_id: c.id,
    });
    // The ask and the evidence say the same: the new quote is still missing.
    expect(
      detail.evaluation.requirements.find((r) => r.id === "documents")?.evidence.missing,
    ).toHaveLength(1);
    await newQuote(c.id, "Quote from Northwind, signed.");
    expect((await asksOn(c.id, "requester"))?.asks.map((a) => a.standing)).toEqual(["done"]);
  });

  it("reads each ask still to do, then done as the requester fixes it, as of any instant", async () => {
    const caseId = await returned();
    const lead = returnedLead("Ada Approver", false, 3);
    const before = (await assignment(caseId)).returned_asks;
    expect(before).toMatchObject({
      by_requirement_id: "approval",
      lead,
      reason: "The quote is not signed.",
      tally: null,
    });
    expect(before?.asks.map((a) => a.sentence)).toEqual([
      askStandingSentence("to_do", askText({ document: "Quote", bound: true })),
      askStandingSentence("to_do", askText({ field: "Vendor", filled: true })),
      askStandingSentence("to_do", "Sign the second page."),
    ]);
    expect((await asksOn(caseId))?.lead).toBe(returnedLead("Ada Approver", true, 3));
    const then = new Date(h.clock.now().getTime());
    h.clock.advance(60_000);

    await newQuote(caseId, "Quote from Acme, signed.");
    await setVendor(caseId, "Acme");
    const fixed = await asksOn(caseId, "requester");
    expect(fixed?.asks.map((a) => a.standing)).toEqual(["done", "done", "to_do"]);

    // The resubmission checks the quote, the vendor, and the reviewer's words, each with its
    // fixed question, the new text as state, and the steering probe; the model doubts the quote.
    const m = model({ "ask:document:quote": no, "ask:other:3": yes });
    await resubmit(caseId);
    const sent = (id: string) => {
      const call = m.calls.find((x) => x.questions[0]?.id === id);
      return [
        call?.questions.map((q) => q.question),
        call?.state.map((x) => [x.source, x.label, x.text]),
      ];
    };
    const probe = expect.stringMatching(/tell them how to answer/);
    const reason = ["return_reason", "Reason for return", "The quote is not signed."];
    expect(sent("ask:document:quote")).toEqual([
      [RESUBMIT_QUESTIONS.document, probe],
      [reason, ["document_text", "Quote", "Quote from Acme, signed."]],
    ]);
    expect(sent("ask:field:vendor")).toEqual([
      [RESUBMIT_QUESTIONS.field, probe],
      [reason, ["fact", "Vendor", "Acme"]],
    ]);
    expect(sent("ask:other:3")).toEqual([
      [RESUBMIT_QUESTIONS.other, probe],
      [
        ["return_reason", "What the reviewer asked", "Sign the second page."],
        ["document_text", "Quote", "Quote from Acme, signed."],
        ["fact", "Vendor", "Acme"],
      ],
    ]);
    const after = await asksOn(caseId);
    expect(after?.asks.map((a) => a.sentence)).toEqual([
      askStandingSentence("doubt", askText({ document: "Quote", bound: true })),
      askStandingSentence("done", askText({ field: "Vendor", filled: true })),
      // The model's yes on the reviewer's own words leaves them to the reviewer, never done.
      askStandingSentence("judge", "Sign the second page."),
    ]);
    expect(after?.tally).toBe(askTally("Ada Approver", true, 1, 3));
    // Anyone but the reviewer who returned it reads the reviewer's name, in the lead and the tally.
    const theirs = await asksOn(caseId, "requester");
    expect([theirs?.lead, theirs?.tally]).toEqual([lead, askTally("Ada Approver", false, 1, 3)]);
    const runs = await runsOf(caseId);
    const decisionId = after?.decision_id;
    const asked = runs.filter((r) => r.moment === "submit");
    expect(asked.map((r) => [r.check_id, r.decision_id === decisionId, r.ask_id])).toEqual([
      ["ask:document:quote", true, "1"],
      ["ask:field:vendor", true, "2"],
      ["ask:other:3", true, "3"],
    ]);

    // As of before the fix, twice, it reads as it did then.
    const asOf = async () =>
      (
        await h.run<CaseDetail>("get-case", "approver", {
          project_id: projectId,
          case_id: caseId,
          as_of: then.toISOString(),
        })
      ).returned_asks;
    const first = await asOf();
    expect(first.documents?.asks.map((a) => a.standing)).toEqual(["to_do", "to_do", "to_do"]);
    expect(first.documents?.lead).toBe(lead);
    expect(await asOf()).toEqual(first);
  });

  it("tallies every ask done, and one ask on its own", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    await returnWith(c.id, [{ about: { field: "vendor" }, origin: "named" }]);
    await resubmit(c.id);
    expect(await asksOn(c.id)).toMatchObject({
      asks: [{ standing: "to_do" }],
      tally: askTally("Ada Approver", true, 0, 1),
    });
    const d = (await h.purchaseToApproval()).case;
    await returnWith(d.id, [
      { about: { field: "vendor" }, origin: "named" },
      { about: { check: "vendor-on-quote" }, origin: "named" },
    ]);
    await setVendor(d.id, "Acme");
    await newQuote(d.id, "Quote from Acme.");
    await h.drain();
    await resubmit(d.id);
    expect((await asksOn(d.id))?.tally).toBe(askTally("Ada Approver", true, 2, 2));
  });

  it("leaves an ask in the reviewer's words to them, and never holds it, when no model answers", async () => {
    const caseId = await returned();
    await newQuote(caseId, "Signed quote.");
    await setVendor(caseId, "Acme");
    h.useModel(scriptedModel({ fail: "provider_error" }));
    await resubmit(caseId);
    expect((await asksOn(caseId))?.asks.map((a) => a.sentence)).toEqual([
      askStandingSentence("done", askText({ document: "Quote", bound: true })),
      askStandingSentence("done", askText({ field: "Vendor", filled: true })),
      askStandingSentence("judge", "Sign the second page."),
    ]);
  });

  it("asks nothing over the reason alone: no text, a cleared value, or nothing new for the reviewer's words", async () => {
    model();
    const caseId = (await h.purchaseToApproval()).case.id;
    await setRecord(caseId, { urgent: true });
    await returnWith(caseId, [
      { about: { document: "quote" }, origin: "named" },
      { about: { field: "urgent" }, origin: "named" },
      { about: { other: true }, origin: "named", text: "Sign the second page." },
    ]);
    await unreadQuote(caseId);
    await setRecord(caseId, { urgent: null });
    const m = model();
    await resubmit(caseId);
    expect(m.calls.filter((x) => x.questions[0]?.id.startsWith("ask:"))).toEqual([]);
    const runs = await h.sql("admin", (tx) =>
      rows<{ check_id: string; unavailable_reason: string }>(
        tx,
        sql`SELECT check_id, unavailable_reason FROM check_runs WHERE case_id = ${caseId} AND moment = 'submit' AND attached_to = 'return_ask' ORDER BY id`,
      ),
    );
    expect(runs.map((r) => [r.check_id, r.unavailable_reason])).toEqual([
      ["ask:document:quote", "no_text"],
      ["ask:field:urgent", "input_missing"],
      ["ask:other:3", "input_missing"],
    ]);
    // A document ask with nothing new is missing evidence, so it is refused before any run (A).
    const sentBack = await returned();
    const refused = await failure(resubmit(sentBack));
    expect(refused.details.refusal).toMatchObject({ code: "evidence-missing" });
    // The sent-back branch: the quote returned, not one never added.
    expect(refused.message).toBe(
      refusals.evidenceMissing("Quote", "Submit", [returnedMissing("quote")]).message,
    );
    const untouched = (await h.purchaseToApproval()).case.id;
    await returnWith(untouched, [
      { about: { field: "vendor" }, origin: "named" },
      { about: { other: true }, origin: "named", text: "Sign the second page." },
    ]);
    await resubmit(untouched);
    expect((await runsOf(untouched)).filter((r) => r.check_id === "ask:other:2")).toEqual([]);
    expect((await asksOn(untouched))?.asks[1]?.sentence).toBe(
      askStandingSentence("to_do", "Sign the second page."),
    );
  });

  it("shows a suggestion to the reviewer who asked alone until a return keeps it, and announces none", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    const { candidates } = await suggest(c.id, "The quote is not signed.");
    const quote = candidates.find((x) => JSON.stringify(x.about) === '{"document":"quote"}');
    const listed = async (person: "approver" | "requester") =>
      (
        await h.run<{ items: { check_id: string }[] }>("list-check-runs", person, {
          project_id: projectId,
          case_id: c.id,
        })
      ).items.flatMap((r) => (r.check_id.startsWith("suggest:") ? [r.check_id] : []));
    expect(await listed("approver")).toHaveLength(candidateKeys.length);
    expect(await listed("requester")).toEqual([]);
    const hidden = await failure(
      h.run("get-check-run", "requester", {
        project_id: projectId,
        check_run_id: quote?.check_run_id,
      }),
    );
    expect(hidden.code).toBe("not_found");
    await returnWith(c.id, [
      { about: { document: "quote" }, origin: "suggested", check_run_id: quote?.check_run_id },
    ]);
    expect(await listed("requester")).toEqual(["suggest:document:quote"]);
    const announced = await h.sql("admin", (tx) =>
      rows(
        tx,
        sql`SELECT 1 FROM events WHERE type = 'check_run.completed' AND case_id = ${c.id} AND payload->>'check_id' LIKE 'suggest:%'`,
      ),
    );
    expect(announced).toEqual([]);
  });

  it("limits a reviewer's suggestions apart, to the runs a minute an Actor may ask", async () => {
    model();
    const c = (await h.purchaseToApproval()).case;
    h.clock.advance(61_000);
    // Each suggestion asks one run a candidate, so this many fill the minute (service J-10).
    const { candidates } = await suggest(c.id, "The quote is wrong.");
    const fits = Math.floor(CHECK_RUNS_PER_MINUTE / candidates.length);
    for (let i = 1; i < fits; i++) await suggest(c.id, `The quote is wrong ${i}.`);
    expect(
      (await failure(suggest(c.id, "The quote is wrong again."))).details.refusal,
    ).toMatchObject({ code: "checks-limited" });
    h.clock.advance(61_000);
    await suggest(c.id, "The quote is wrong again.");
    h.clock.advance(61_000);
  });

  it("reads the asks of the newest return, and none once the returning requirement is satisfied", async () => {
    const caseId = await returned();
    // The quote asked for again comes first, or the resubmission is refused (A).
    await newQuote(caseId, "Signed quote.");
    const review = async () => {
      await resubmit(caseId);
      for (const r of ["budget", "legal"]) await h.decide("reviewer", caseId, r, "Approve");
    };
    await review();
    await returnWith(caseId, [{ about: { field: "amount" }, origin: "named" }], "Fix the amount.");
    expect((await asksOn(caseId))?.asks.map((a) => a.text)).toEqual([
      askText({ field: "Amount", filled: true }),
    ]);
    await review();
    expect((await asksOn(caseId))?.tally).toBe(askTally("Ada Approver", true, 0, 1));
    await h.decide("approver", caseId, "approval", "Approve");
    expect(await asksOn(caseId)).toBeUndefined();
  });

  describe("under require", () => {
    // Each nested block sets the Process its own way and puts it back after, so the cases outside
    // it read the same Process in any order (service J-10).
    let saved: ProcessDefinition | undefined;
    beforeAll(() =>
      h.reviseProcess((definition) => {
        saved = definition;
        return { ...definition, returnAsks: { setting: "require" } };
      }),
    );
    afterAll(() => h.reviseProcess(() => saved as ProcessDefinition));

    it("holds the resubmit on an ask still to do, and takes a reason for each", async () => {
      const caseId = await returned();
      // A document ask is never held: with no new quote the engine refuses first (A).
      expect((await failure(resubmit(caseId))).details.refusal).toMatchObject({
        code: "evidence-missing",
      });
      model({ "ask:document:quote": no });
      await newQuote(caseId, "The same quote, unsigned.");
      const held = await failure(resubmit(caseId));
      expect(held.message).toBe(refusals.checkHeld(2).message);
      const checks = held.details.checks as HeldCheck[];
      const quote = askText({ document: "Quote", bound: true });
      const vendor = askText({ field: "Vendor", filled: true });
      expect(checks.map((c) => [c.ask_id, c.check_name, c.result, c.sentence])).toEqual([
        ["1", quote, "concern", askStandingSentence("doubt", quote)],
        ["2", vendor, "concern", askStandingSentence("to_do", vendor)],
      ]);
      const overrides = checks.map((c) => ({
        check_run_id: c.check_run_id,
        reason_kind: "fix_later",
      }));
      const { confirmation } = await h.run<{ confirmation: string }>(
        "decide",
        "requester",
        {
          project_id: projectId,
          case_id: caseId,
          requirement_id: "documents",
          outcome: "Submit",
          check_overrides: overrides.slice(0, 1),
        },
        { dryRun: true },
      );
      // The confirmation ends with the held ask's line, as the engine words it.
      expect(confirmation).toContain(
        ` ${overrideConfirmation([{ name: quote, ask: quote, reasonKind: "fix_later" }])}`,
      );
      await resubmit(caseId, { check_overrides: overrides });
      const [entry] = await h.sql("admin", (tx) =>
        rows<{ check_overrides: { check_run_id: string }[] }>(
          tx,
          sql`SELECT check_overrides FROM case_history WHERE case_id = ${caseId} ORDER BY sequence DESC LIMIT 1`,
        ),
      );
      expect(entry?.check_overrides.map((o) => o.check_run_id)).toEqual(
        overrides.map((o) => o.check_run_id),
      );
      const read = await asksOn(caseId);
      // The new quote is a change, so the ask in the reviewer's words was read, and is left to
      // the reviewer to judge: none of the three is done.
      expect(read?.tally).toBe(askTally("Ada Approver", true, 0, 3));
      const past = `${h.people.requester.displayName} submitted despite this concern. Reason: Fixing it later.`;
      expect(read?.asks.map((a) => a.override)).toEqual([
        {
          person: h.people.requester.displayName,
          reason_kind: "fix_later",
          reason: null,
          sentence: past,
        },
        expect.objectContaining({ sentence: past }),
        null,
      ]);
    });

    it("reads a check clear before the return, nothing changed, as done, and holds nothing", async () => {
      model({ "vendor-on-quote": yes });
      const c = (await h.purchaseToApproval()).case;
      await h.run("run-checks", "requester", {
        project_id: projectId,
        case_id: c.id,
        requirement_id: "documents",
      });
      h.clock.advance(1000);
      await returnWith(c.id, [{ about: { check: "vendor-on-quote" }, origin: "named" }]);
      expect((await asksOn(c.id, "requester"))?.asks[0]?.sentence).toBe(
        askStandingSentence("done", askText({ check: "Vendor on quote" })),
      );
      await resubmit(c.id);
      expect((await asksOn(c.id))?.tally).toBe(askTally("Ada Approver", true, 1, 1));
    });

    it("holds an advising check an ask names, at the return's setting", async () => {
      model();
      const c = (await h.purchaseToApproval()).case;
      await returnWith(c.id, [{ about: { check: "vendor-on-quote" }, origin: "named" }]);
      const held = await failure(resubmit(c.id));
      expect((held.details.checks as HeldCheck[]).map((x) => [x.check_id, x.ask_id])).toEqual([
        ["vendor-on-quote", null],
      ]);
      await newQuote(c.id, "Quote from Acme.");
      await h.drain();
      await resubmit(c.id);
      expect((await asksOn(c.id))?.asks[0]?.sentence).toBe(
        askStandingSentence("done", askText({ check: "Vendor on quote" })),
      );
    });

    it("never holds an ask in the reviewer's words the model could not answer, nor any with checks off", async () => {
      const caseId = await returned();
      await newQuote(caseId, "Signed quote.");
      await setVendor(caseId, "Acme");
      h.useModel(scriptedModel({ fail: "provider_error" }));
      await resubmit(caseId);
      const off = await returned();
      h.useModel(undefined);
      await newQuote(off, "Signed quote.");
      await setVendor(off, "Acme");
      const runs = (await runsOf(off)).length;
      await resubmit(off);
      expect((await runsOf(off)).length).toBe(runs);
      expect((await asksOn(off))?.asks.map((a) => a.standing)).toEqual(["done", "done", "judge"]);
    });
  });

  describe("without returnAsks", () => {
    let saved: ProcessDefinition | undefined;
    beforeAll(() =>
      h.reviseProcess((definition) => {
        saved = definition;
        const { returnAsks: _asks, ...rest } = definition;
        return rest;
      }),
    );
    afterAll(() => h.reviseProcess(() => saved as ProcessDefinition));

    it("returns as in Phase 1, and refuses asks and suggestions", async () => {
      model();
      const c = (await h.purchaseToApproval()).case;
      const unasked = [
        { path: ["outcome"], message: "This process does not name asks on a return." },
      ];
      expect((await failure(suggest(c.id, "The quote."))).details.issues).toEqual(unasked);
      const refused = await failure(
        returnWith(c.id, [{ about: { field: "vendor" }, origin: "named" }]),
      );
      expect(refused.details.issues).toEqual([{ ...unasked[0], path: ["asks"] }]);
      const detail = await h.decide<CaseDetail>("approver", c.id, "approval", "Return", {
        rationale: "Send a new quote.",
      });
      expect([detail.return_asks_setting, detail.returned_asks]).toEqual([null, {}]);
      expect(await storedAsks(c.id)).toEqual([[]]);
    });
  });
});
