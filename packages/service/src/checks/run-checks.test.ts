import { uuidv7 } from "@ofrecord/db/ids";
import {
  CHECK_ADVICE,
  requesterSentence,
  requesterSummary,
  reviewerSentences,
  type StoredRun,
} from "@ofrecord/engine";
import { PortError } from "@ofrecord/ports";
import { scriptedModel } from "@ofrecord/ports/testing";
import type { CaseDetail, CheckRunView } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sha256Hex } from "../hash.ts";
import { rows } from "../session/index.ts";
import {
  bindQuote,
  purchaseWithChecks,
  quoteTotal,
  unasked,
  yesNoCheck,
} from "../testing/checks.ts";
import { createHarness, fails, type Harness, hasDatabase } from "../testing/harness.ts";
import { planRuns } from "./inputs.ts";
import { runPlanned } from "./operations.ts";

type Answered = { items: CheckRunView[]; summary: string };

/** A stored run as the engine reads it, from literal facts, for the sentences expected of it. */
const engineRun = (run: Partial<StoredRun>): StoredRun => ({
  name: "Check reason-clear",
  settingInForce: "advise",
  result: "clear",
  unavailableReason: null,
  confidence: 0.9,
  steering: false,
  cut: false,
  ...run,
});

describe.skipIf(!hasDatabase())("run-checks", () => {
  let h: Harness;
  let processId: string;
  let projectId: string;
  /** Model versions, so a test asks again where an earlier one stored a run. */
  let version = 0;
  const model = (options: Parameters<typeof scriptedModel>[0] = {}) => {
    version += 1;
    const m = scriptedModel({
      ...options,
      describe: { model: { name: "scripted", version: String(version) }, ...options.describe },
    });
    h.useModel(m);
    return m;
  };
  const reasonAmount = yesNoCheck("reason-amount", [{ field: "reason" }], {
    name: "Amount in the reason",
    question: "What amount does the reason give?",
    answer: { type: "value", of: "amount", compare: { op: "<=", with: { field: "amount" } } },
  });

  beforeAll(async () => {
    h = await createHarness();
    const installed = await purchaseWithChecks(h, {
      form: [yesNoCheck("reason-clear", [{ field: "reason" }]), reasonAmount],
      quote: [yesNoCheck("vendor-on-quote", [{ document: "quote" }, { field: "vendor" }])],
      documents: [quoteTotal],
    });
    processId = installed.processId;
    projectId = installed.projectId;
  });
  afterAll(async () => {
    await h?.close();
  });

  const draft = (values: Record<string, unknown>, by: "requester" | "reviewer" = "requester") =>
    h.run<Answered>("run-checks", by, {
      project_id: projectId,
      process_id: processId,
      form: "purchase-request",
      values,
    });
  const amount = (n: string) => ({ amount: n, currency: "USD" });
  const submit = (caseId: string, by: "requester" | "reviewer" = "requester") =>
    h.run<Answered>("run-checks", by, {
      project_id: projectId,
      case_id: caseId,
      requirement_id: "documents",
    });
  const started = async (quote: string) => {
    const c = await h.startPurchase<{ case: { id: string } }>({
      amount: "1250.00",
      item: "Acme",
      vendor: "Acme",
    });
    const quoteVersion = await unasked(h, () => bindQuote(h, c.case.id, quote));
    return { caseId: c.case.id, quoteVersion };
  };
  const stored = (id: string) =>
    h.sql("admin", (tx) =>
      rows<{ created_at: Date }>(tx, sql`SELECT created_at FROM check_runs WHERE id = ${id}`),
    );

  it("runs a form's checks on its draft values, kept by hash alone, and changes no case", async () => {
    const m = model({
      answers: { "reason-amount": { type: "value", found: "$900", confidence: 0.9 } },
    });
    const reason = "New laptops for 900";
    const answered = await draft({ amount: amount("1250.00"), vendor: "Acme", reason });
    expect(answered.items.map((r) => [r.check_id, r.result, r.moment, r.case_id])).toEqual([
      ["reason-clear", "clear", "filling", null],
      ["reason-amount", "clear", "filling", null],
    ]);
    const [clear] = answered.items;
    expect(clear?.inputs).toEqual([
      {
        read: { field: "reason" },
        source: "form_field",
        label: "Reason for the purchase",
        ref: { form_version_id: expect.any(String) },
        sha256: sha256Hex(reason),
        length: reason.length,
        cut: false,
        sent: true,
      },
    ]);
    expect(answered.items[1]?.inputs[1]).toMatchObject({
      source: "compare",
      label: "Amount",
      sent: false,
    });
    expect(answered.items[1]?.compared).toEqual({
      found: "$900",
      parsed: "900.00 USD",
      expected: "1,250.00 USD",
      op: "<=",
      within: 0,
      outcome: true,
      label: "Amount",
    });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[0]?.state).toEqual([
      {
        id: "input-1",
        source: "form_field",
        label: "Reason for the purchase",
        text: reason,
        cut: false,
      },
    ]);
    expect(m.calls[0]?.questions.map((q) => q.id)).toEqual(["reason-clear", "steering-probe"]);
    expect(answered.summary).toBe(requesterSummary([engineRun({}), engineRun({ name: "Other" })]));
    expect(answered.items[0]).toMatchObject({
      check_name: "Check reason-clear",
      check_version: 2,
      requirement_id: null,
      requester_sentence: null,
      reviewer_sentences: reviewerSentences(engineRun({})),
      // Which model answered, in the stamp every model-written answer carries (quality schemas A-14).
      model: { adapter: "scripted", name: "scripted", version: String(version) },
      adapter: "scripted",
      channel: "api",
      asked_by_actor_id: h.people.requester.id,
    });
    const read = await h.run<CheckRunView>("get-check-run", "requester", {
      project_id: projectId,
      check_run_id: answered.items[0]?.id,
    });
    expect(read.model?.adapter).toBe("scripted");
  });

  it("stores a field left empty as could not run, with no call, and says nothing of it", async () => {
    const m = model();
    const answered = await draft({ amount: amount("1250.00"), vendor: "Acme", reason: " " });
    expect(
      answered.items.map((r) => [r.result, r.unavailable_reason, r.requester_sentence]),
    ).toEqual([
      ["unavailable", "input_missing", null],
      ["unavailable", "input_missing", null],
    ]);
    // No model was called, so none is named; the adapter that would have asked still is.
    expect(answered.items.map((r) => [r.adapter, r.model])).toEqual([
      ["scripted", null],
      ["scripted", null],
    ]);
    expect(answered.items[0]?.inputs[0]).toMatchObject({ sha256: null, length: null, sent: false });
    expect(m.calls).toHaveLength(0);
    // Asked again over the same inputs, the stored runs answer: no copy is written (service C-1).
    const again = await draft({ amount: amount("1250.00"), vendor: "Acme", reason: " " });
    expect(again.items.map((r) => r.id)).toEqual(answered.items.map((r) => r.id));
  });

  it("answers a repeat over the same inputs as stored, and asks again past a time-out", async () => {
    const values = { amount: amount("1250.00"), vendor: "Acme", reason: "Repeat 40" };
    const m = model();
    const first = await draft(values);
    expect(m.calls).toHaveLength(2);
    const again = await draft(values);
    expect(m.calls).toHaveLength(2);
    expect(again.items.map((r) => r.id)).toEqual(first.items.map((r) => r.id));
    // A changed value compared with asks again, though the text read is the same.
    const changed = await draft({ ...values, amount: amount("1300.00") });
    expect(changed.items[0]?.id).toBe(first.items[0]?.id);
    expect(changed.items[1]?.id).not.toBe(first.items[1]?.id);
    expect(changed.items[1]?.inputs[0]?.sha256).toBe(first.items[1]?.inputs[0]?.sha256);
    expect(m.calls).toHaveLength(3);
    // Another Actor's run with no Case is theirs alone.
    const theirs = await draft(values, "reviewer");
    expect(theirs.items.map((r) => r.id)).not.toContain(first.items[0]?.id);

    const late = { ...values, reason: "Late 40" };
    const stalled = model({ stall: true });
    const limit = h.deps.defaults.checks_timeout_ms;
    h.deps.defaults.checks_timeout_ms = 100;
    try {
      const timedOut = await draft(late);
      expect(timedOut.items.map((r) => r.unavailable_reason)).toEqual(["timeout", "timeout"]);
      expect(timedOut.items[0]?.requester_sentence).toBe(
        requesterSentence(
          engineRun({ result: "unavailable", unavailableReason: "timeout", confidence: null }),
        ),
      );
      const retried = await draft(late);
      expect(retried.items[0]?.id).not.toBe(timedOut.items[0]?.id);
      expect(stalled.calls).toHaveLength(4);
    } finally {
      h.deps.defaults.checks_timeout_ms = limit;
    }
  });

  it("compares the amount on the quote with the request in code (A9)", async () => {
    const found = (text: string | null) =>
      model({ answers: { "quote-total": { type: "value", found: text, confidence: 0.9 } } });
    found("USD 1,200.00");
    const { caseId } = await started("Acme quote. Total USD 1,200.00");
    const answered = await submit(caseId);
    const total = answered.items.find((r) => r.check_id === "quote-total");
    const compared = { expected: "1,250.00 USD", label: "Amount" };
    const differs = engineRun({
      name: "Total on the quote",
      result: "concern",
      document: "Quote",
      compared: { ...compared, parsed: "1,200.00 USD", outcome: false },
    });
    expect(total).toMatchObject({
      result: "concern",
      moment: "submit",
      case_id: caseId,
      attached_to: "requirement",
      requirement_id: "documents",
      requirement_name: "Quote",
      compared: {
        found: "USD 1,200.00",
        parsed: "1,200.00 USD",
        expected: "1,250.00 USD",
        op: "=",
        within: 10,
        outcome: false,
        label: "Amount",
      },
      requester_sentence: requesterSentence(differs),
      // The reviewer reads the same finding after the result.
      reviewer_sentences: reviewerSentences(differs),
    });
    expect(answered.summary).toBe(requesterSummary([differs]));
    found("USD 1,245.00");
    expect((await submit(caseId)).items.find((r) => r.check_id === "quote-total")?.result).toBe(
      "clear",
    );
    found(null);
    expect((await submit(caseId)).items.find((r) => r.check_id === "quote-total")).toMatchObject({
      result: "concern",
      requester_sentence: requesterSentence({
        ...differs,
        compared: { ...compared, parsed: null, outcome: null },
      }),
    });
  });

  it("runs a requirement's checks, then its document types' once per item, reading each by reference", async () => {
    const m = model();
    const { caseId, quoteVersion } = await started("Acme quote, 1,250.00");
    const answered = await submit(caseId);
    expect(answered.items.map((r) => [r.check_id, r.attached_to])).toEqual([
      ["quote-total", "requirement"],
      ["vendor-on-quote", "document_type"],
    ]);
    const vendor = answered.items[1];
    expect(vendor?.inputs.map((i) => [i.source, i.label, Object.keys(i.ref).sort()])).toEqual([
      ["document_text", "Quote", ["document_version_ids", "rendition_ids"]],
      ["form_field", "Vendor", ["form_response_id", "form_version_id"]],
    ]);
    expect(vendor?.inputs[0]?.ref.document_version_ids).toEqual([quoteVersion]);
    expect(m.calls[1]?.state.map((s) => [s.source, s.label, s.text])).toEqual([
      ["document_text", "Quote", "Acme quote, 1,250.00"],
      ["form_field", "Vendor", "Acme"],
    ]);
    // The reviewer, who reads the case, is answered the stored runs.
    expect((await submit(caseId, "reviewer")).items.map((r) => r.id)).toEqual(
      answered.items.map((r) => r.id),
    );
    expect(m.calls).toHaveLength(2);
    // Each run on the case is announced with the case's project.
    const events = await h.sql("admin", (tx) =>
      rows<{ subject_id: string; project_id: string; payload: Record<string, unknown> }>(
        tx,
        sql`SELECT subject_id, project_id, payload FROM events WHERE type = 'check_run.completed' AND case_id = ${caseId} ORDER BY id`,
      ),
    );
    expect(events).toEqual(
      answered.items.map((r) => ({
        subject_id: r.id,
        project_id: projectId,
        payload: {
          check_run_id: r.id,
          check_id: r.check_id,
          case_id: caseId,
          requirement_id: "documents",
          result: r.result,
        },
      })),
    );
  });

  it("shows beside the quote the newest of three runs of its Check, and beside the Form its newest (service C-5)", async () => {
    const { caseId } = await started("Acme quote, 1,250.00");
    const ids: string[] = [];
    for (let n = 0; n < 3; n++) {
      model();
      const vendor = (await submit(caseId)).items.find((r) => r.check_id === "vendor-on-quote");
      ids.push(vendor?.id as string);
    }
    expect(new Set(ids).size).toBe(3);
    const detail = await h.run<CaseDetail>("get-case", "reviewer", {
      project_id: projectId,
      case_id: caseId,
    });
    const shown = detail.evidence.flatMap((e) => e.checks.map((c) => [c.check_id, c.check_run_id]));
    expect(shown.filter(([id]) => id === "vendor-on-quote")).toEqual([["vendor-on-quote", ids[2]]]);
    expect(shown.filter(([id]) => id === "quote-total")).toHaveLength(1);
    const formRuns = await h.sql("admin", (tx) =>
      rows<{ id: string; check_id: string }>(
        tx,
        sql`SELECT id, check_id FROM check_runs WHERE case_id = ${caseId} AND attached_to = 'form' ORDER BY id`,
      ),
    );
    for (const check of new Set(formRuns.map((r) => r.check_id)))
      expect(shown.filter(([id]) => id === check)).toEqual([
        [check, formRuns.findLast((r) => r.check_id === check)?.id],
      ]);
  });

  it("runs planned checks in transactions of their own, as a hold before a submit will", async () => {
    const m = model();
    const { caseId } = await started("Core quote");
    const body = { project_id: projectId, case_id: caseId, requirement_id: "documents" };
    const planned = await h.inContext("requester", (ctx) => planRuns(ctx.tx, body));
    const first = await runPlanned(h.deps, h.caller("requester"), planned);
    expect(first.map((r) => [r.check_id, r.case_id, r.moment])).toEqual([
      ["quote-total", caseId, "submit"],
      ["vendor-on-quote", caseId, "submit"],
    ]);
    const again = await runPlanned(h.deps, h.caller("reviewer"), planned);
    expect(again.map((r) => r.id)).toEqual(first.map((r) => r.id));
    expect(m.calls).toHaveLength(2);
    // With no adapter, the planned Checks are refused before any is described or asked.
    h.useModel(undefined);
    try {
      await fails(runPlanned(h.deps, h.caller("requester"), planned), "checks-unavailable");
    } finally {
      h.useModel(m);
    }
  });

  it("asks again a run the adapter could not answer, once it describes that answer", async () => {
    const values = { amount: amount("1250.00"), vendor: "Acme", reason: "Supported 60" };
    const describe = { model: { name: "scripted", version: "supported" } };
    h.useModel(scriptedModel({ describe: { ...describe, answerTypes: ["yes_no"] } }));
    const first = await draft(values);
    expect(first.items.map((r) => [r.result, r.unavailable_reason])).toEqual([
      ["clear", null],
      ["unavailable", "unsupported"],
    ]);
    // While the adapter still lacks the answer, the stored run answers again (service C-1).
    expect((await draft(values)).items.map((r) => r.id)).toEqual(first.items.map((r) => r.id));
    h.useModel(scriptedModel({ describe }));
    const again = await draft(values);
    expect(again.items[0]?.id).toBe(first.items[0]?.id);
    expect(again.items[1]).toMatchObject({ result: "concern", unavailable_reason: null });
    expect(again.items[1]?.id).not.toBe(first.items[1]?.id);
  });

  it("refuses a file not uploaded, and a version whose text is not read yet", async () => {
    await fails(
      h.run("run-checks", "requester", {
        project_id: projectId,
        process_id: processId,
        form: "purchase-request",
        values: {},
        files: [{ file_id: uuidv7(), original_name: "missing.txt" }],
      }),
      "upload-missing",
    );
    const seeded = await h.seedDocument({ name: "Unread", typeSlug: "quote", projectId });
    const bytes = new TextEncoder().encode("Acme quote, second page.");
    const made = await h.run<{ file_id: string }>("create-document-version", "requester", {
      document_id: seeded.documentId,
      content_type: "text/plain",
      size_bytes: bytes.byteLength,
    });
    await h.ports.storage.put(
      `${h.organization.organizationId}/${made.file_id}`,
      bytes,
      "text/plain",
    );
    // Its text not yet read, as when extraction fails at first and its job reads it later.
    h.ports.documentProcessing.failing = true;
    let version: { id: string };
    try {
      version = await h.run<{ id: string }>("confirm-document-version", "requester", {
        document_id: seeded.documentId,
        file_id: made.file_id,
        original_name: "quote.txt",
      });
    } finally {
      h.ports.documentProcessing.failing = false;
    }
    await fails(
      h.run("run-checks", "requester", { project_id: projectId, document_version_id: version.id }),
      "version-not-ready",
    );
    await h.drain();
  });

  it("runs a file's checks on upload, on the one case it is added to or the case named", async () => {
    model();
    const { caseId, quoteVersion } = await started("Acme upload quote");
    const answered = await h.run<Answered>("run-checks", "requester", {
      project_id: projectId,
      document_version_id: quoteVersion,
    });
    expect(answered.items.map((r) => [r.check_id, r.moment, r.case_id, r.requirement_id])).toEqual([
      ["vendor-on-quote", "upload", caseId, "documents"],
    ]);
    // The same item at submit is the same input, so its run is answered as stored.
    expect((await submit(caseId)).items[1]?.id).toBe(answered.items[0]?.id);
    const other = await started("Another quote");
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: other.caseId,
      kind: "document",
      document_version_id: quoteVersion,
    });
    const upload = (extra: Record<string, unknown>) =>
      h.run<Answered>("run-checks", "requester", {
        project_id: projectId,
        document_version_id: quoteVersion,
        ...extra,
      });
    await fails(upload({}), "invalid", "Name the case this file is added to.");
    expect((await upload({ case_id: other.caseId })).items[0]?.case_id).toBe(other.caseId);
    // A case the file is not on, and a file of another project, are refused.
    const unbound = await started("Unbound quote");
    await fails(upload({ case_id: unbound.caseId }), "evidence-unknown");
    const elsewhere = await h.run<{ id: string }>("create-project", "admin", { name: "Elsewhere" });
    const foreign = await h.seedDocument({
      name: "Foreign",
      typeSlug: "quote",
      projectId: elsewhere.id,
      by: "admin",
    });
    await fails(
      h.run("run-checks", "admin", {
        project_id: projectId,
        document_version_id: foreign.versionIds[0],
        case_id: caseId,
      }),
      "not_found",
    );
    const loose = await h.seedDocument({
      name: "Loose",
      typeSlug: "quote",
      projectId,
      text: "Loose",
    });
    await fails(
      h.run("run-checks", "requester", {
        project_id: projectId,
        document_version_id: loose.versionIds[0],
      }),
      "evidence-unknown",
    );
  });

  it("cuts text past what the model accepts, and says so", async () => {
    const m = model({ describe: { maxStateCharacters: 10 } });
    const answered = await draft({
      amount: amount("1250.00"),
      item: "Acme",
      vendor: "Acme",
      reason: "A reason longer than ten",
    });
    expect(m.calls[0]?.state[0]).toMatchObject({ text: "A reason l", cut: true });
    expect(answered.items[0]?.inputs[0]).toMatchObject({ cut: true, length: 24 });
    expect(answered.items[0]?.reviewer_sentences).toEqual(
      reviewerSentences(engineRun({ cut: true })),
    );
  });

  it("lists and reads runs by case, requirement, check, and time, a run on no case to its asker alone", async () => {
    model();
    const { caseId } = await started("Listed quote");
    const ran = await submit(caseId);
    const mine = await draft({ amount: amount("1250.00"), vendor: "Acme", reason: "Listed 70" });
    type Page = { items: CheckRunView[]; next_cursor: string | null; advice: string };
    const pages = await h.runAll<Page>("list-check-runs", "requester", {
      project_id: projectId,
      case_id: caseId,
      limit: 1,
    });
    expect(pages.flatMap((p) => p.items.map((r) => r.id))).toEqual(ran.items.map((r) => r.id));
    expect(pages[0]?.advice).toBe(CHECK_ADVICE);
    const list = (person: "requester" | "reviewer", filter: Record<string, unknown>) =>
      h.run<Page>("list-check-runs", person, { project_id: projectId, ...filter });
    expect(
      (await list("requester", { case_id: caseId, check_id: "vendor-on-quote" })).items.map(
        (r) => r.id,
      ),
    ).toEqual([ran.items[1]?.id]);
    expect(
      (await list("reviewer", { requirement_id: "documents", case_id: caseId })).items,
    ).toHaveLength(2);
    const ids = (await list("reviewer", { limit: 200 })).items.map((r) => r.id);
    expect(ids).not.toContain(mine.items[0]?.id);
    expect(ids).toContain(ran.items[0]?.id);
    const one = (person: "requester" | "reviewer", id: string, as_of?: string) =>
      h.run<CheckRunView>("get-check-run", person, {
        project_id: projectId,
        check_run_id: id,
        ...(as_of ? { as_of } : {}),
      });
    expect((await one("requester", mine.items[0]?.id as string)).id).toBe(mine.items[0]?.id);
    await fails(one("reviewer", mine.items[0]?.id as string), "not_found");
    const at = (await stored(ran.items[0]?.id as string))[0]?.created_at as Date;
    const before = new Date(at.getTime() - 1).toISOString();
    await fails(one("requester", ran.items[0]?.id as string, before), "not_found");
    expect((await list("requester", { case_id: caseId, as_of: before })).items).toEqual([]);
    expect((await one("requester", ran.items[0]?.id as string, at.toISOString())).id).toBe(
      ran.items[0]?.id,
    );
  });

  it("stores a run the provider refused for a revoked key as a configuration error, and asks again once the key is fixed (ports C-2, review M1)", async () => {
    h.clock.advance(61_000);
    let revoked = true;
    const m = model({
      answers: {
        "reason-clear": () => {
          if (revoked) throw new PortError("access_revoked", "The model's key was revoked.");
          return { type: "yes_no", yes: 0.97, confidence: 0.97 };
        },
      },
    });
    const values = { amount: amount("1250.00"), vendor: "Acme", reason: "Revoked key" };
    const first = await draft(values);
    const refused = first.items.find((r) => r.check_id === "reason-clear");
    expect(refused).toMatchObject({
      result: "unavailable",
      unavailable_reason: "configuration_error",
    });
    // An administrator fixes the key: the same values ask the model again, and it answers.
    revoked = false;
    const calls = m.calls.length;
    const again = await draft(values);
    const answered = again.items.find((r) => r.check_id === "reason-clear");
    expect(answered?.id).not.toBe(refused?.id);
    expect(answered).toMatchObject({ result: "clear", unavailable_reason: null });
    expect(m.calls.length).toBeGreaterThan(calls);
  });

  /** The requester's allowance of runs while filling a form, with `left` of 120 at the clock's instant. */
  const allowanceLeft = (left: number) =>
    h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO check_run_allowances (id, organization_id, actor_id, kind, tokens, refilled_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${h.organization.organizationId}, ${h.people.requester.id}, 'filling', ${left}, ${h.clock.now()}, ${h.people.requester.id})
            ON CONFLICT (organization_id, actor_id, kind) DO UPDATE SET tokens = excluded.tokens, refilled_at = excluded.refilled_at`,
      ),
    );

  it("limits an Actor to 120 runs a minute from an allowance that refills as the minute passes", async () => {
    const m = model();
    const values = { amount: amount("1250.00"), vendor: "Acme", reason: "Limit 10" };
    expect((await draft(values)).items).toHaveLength(2);
    // The rest of the minute spent.
    await allowanceLeft(0);
    const calls = m.calls.length;
    await fails(
      draft({ ...values, reason: "Limit 11" }),
      "checks-limited",
      "Checks ran too often. Try again in a minute.",
    );
    expect(m.calls).toHaveLength(calls);
    // A second refills two runs: one request of two, and no more.
    h.clock.advance(1_000);
    expect((await draft({ ...values, reason: "Limit 11" })).items).toHaveLength(2);
    await fails(draft({ ...values, reason: "Limit 12" }), "checks-limited");
    // A request answered from its stored runs asks nothing and takes nothing.
    expect((await draft({ ...values, reason: "Limit 11" })).items).toHaveLength(2);
    h.clock.advance(61_000);
    expect((await draft({ ...values, reason: "Limit 12" })).items).toHaveLength(2);
  });

  it("takes the runs from the allowance before asking, so parallel requests at 118 of 120 store at most 120", async () => {
    h.clock.advance(61_000);
    model();
    const values = { amount: amount("1250.00"), vendor: "Acme", reason: "Parallel 0" };
    const [first] = (await draft(values)).items;
    // 118 runs asked this minute: that run, its copies, and the allowance they took.
    await h.sql("requester", (tx) =>
      tx.execute(
        sql`INSERT INTO check_runs (id, organization_id, project_id, process_id, process_version_id, check_id, check_snapshot, attached_to, moment, inputs, input_hash, questions, result, unavailable_reason, setting_authored, setting_in_force, threshold, adapter, channel, created_at, created_by_actor_id)
            SELECT gen_random_uuid(), organization_id, project_id, process_id, process_version_id, check_id, check_snapshot, attached_to, moment, inputs, input_hash, questions, 'unavailable', 'input_missing', setting_authored, setting_in_force, threshold, adapter, channel, created_at, created_by_actor_id
              FROM check_runs, generate_series(1, 116) WHERE id = ${first?.id}`,
      ),
    );
    await allowanceLeft(2);
    const since = h.clock.now();
    // Ten requests of two runs each, at once: only one fits the two runs left.
    const settled = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => draft({ ...values, reason: `Parallel ${i + 1}` })),
    );
    const [{ n }] = (await h.sql("requester", (tx) =>
      rows<{ n: number }>(
        tx,
        sql`SELECT count(*)::int AS n FROM check_runs WHERE created_by_actor_id = ${h.people.requester.id}
             AND moment = 'filling' AND created_at > ${since}::timestamptz - interval '60 seconds'`,
      ),
    )) as [{ n: number }];
    expect(n).toBe(120);
    expect(settled.filter((s) => s.status === "fulfilled")).toHaveLength(1);
  });
});

describe.skipIf(!hasDatabase())("how many runs one request asks", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
    await purchaseWithChecks(h, {
      quote: Array.from({ length: 20 }, (_, i) =>
        yesNoCheck(`quote-${i + 1}`, [{ document: "quote" }]),
      ),
      documents: [yesNoCheck("documents-in-order", [{ document: "quote" }])],
    });
  });
  afterAll(async () => {
    await h?.close();
  });

  /** A Case with `quotes` quotes bound, each its own text, and the runs a submit asks of it. */
  const submitted = async (quotes: number) => {
    const c = await h.startPurchase<{ case: { id: string } }>({ amount: "1250.00" });
    await unasked(h, async () => {
      for (let n = 1; n <= quotes; n++) await bindQuote(h, c.case.id, `Quote ${n} of ${c.case.id}`);
    });
    return h.run<{ items: CheckRunView[] }>("run-checks", "requester", {
      project_id: h.organization.projectId,
      case_id: c.case.id,
      requirement_id: "documents",
    });
  };

  it("refuses a body that would ask past the limit before any call", async () => {
    const m = scriptedModel();
    h.useModel(m);
    // One Check of the Requirement and twenty of each of six quotes: 121 runs.
    await fails(submitted(6), "checks-limited");
    expect(m.calls).toHaveLength(0);
  });

  it("asks eight at a time", async () => {
    const scripted = scriptedModel();
    let inFlight = 0;
    let peak = 0;
    h.useModel({
      describe: scripted.describe,
      answer: async (input) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inFlight -= 1;
        return scripted.answer(input);
      },
    });
    expect((await submitted(1)).items).toHaveLength(21);
    expect(scripted.calls).toHaveLength(21);
    expect(peak).toBe(8);
  });
});
