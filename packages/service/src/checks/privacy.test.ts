import { scriptedModel } from "@ofrecord/ports/testing";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { addFile, purchaseWithChecks, quoteTotal, yesNoCheck } from "../testing/checks.ts";
import { setDecimalPlaces } from "../testing/decimal-places.ts";
import { createHarness, type Harness, hasDatabase, type StartedCase } from "../testing/harness.ts";

/**
 * Nothing but the named inputs leaves the deployment (A14): a recording adapter sees each request
 * of every body, and none holds an id, a name, or an email outside a named input's text.
 */
describe.skipIf(!hasDatabase())("what a check sends", () => {
  let h: Harness;
  let processId: string;
  let objectId: string;
  const model = scriptedModel();
  const planted = "MARK-planted";
  const documentName = "Quote from MARK-docname";
  beforeAll(async () => {
    h = await createHarness();
    h.useModel(model);
    ({ processId, objectId } = await purchaseWithChecks(h, {
      form: [yesNoCheck("amount-given", [{ field: "amount" }])],
      quote: [yesNoCheck("quote-readable", [{ document: "quote" }])],
      documents: [quoteTotal, yesNoCheck("amount-known", [{ fact: "amount" }])],
    }));
  });
  afterAll(async () => {
    await h?.close();
  });

  it("sends the named inputs with their labels, and no id, name, email, or field it does not read", async () => {
    const projectId = h.organization.projectId;
    await h.run("run-checks", "requester", {
      project_id: projectId,
      process_id: processId,
      form: "purchase-request",
      values: {
        item: "MARK-vendor",
        vendor: "MARK-vendor",
        reason: planted,
        amount: { amount: "1250.00", currency: "USD" },
      },
    });
    const started = await h.startPurchase<StartedCase>({
      amount: "1250.00",
      item: "MARK-vendor",
      vendor: "MARK-vendor",
      reason: planted,
    });
    const { versionId } = await addFile(h, started.case.id, {
      text: "Total USD 1,200.00",
      name: documentName,
      projectId,
    });
    // The upload's run is asked first, so the quote's run at submit is the one reused.
    await h.run("run-checks", "requester", {
      project_id: projectId,
      document_version_id: versionId,
      case_id: started.case.id,
    });
    await h.run("run-checks", "requester", {
      project_id: projectId,
      case_id: started.case.id,
      requirement_id: "documents",
    });
    expect(model.calls.map((c) => c.questions[0]?.id)).toEqual([
      "amount-given",
      "quote-readable",
      "quote-total",
      "amount-known",
    ]);
    const people = Object.values(h.people);
    // The Case's title is the vendor's name, which no Check here reads.
    const never = [
      planted,
      documentName,
      started.title,
      // The requirement's name, "Quote", is its document type's too, which the label sends.
      h.slug,
      `Org ${h.slug}`,
      "Purchasing",
      "Purchase request",
      ...people.flatMap((p) => [p.displayName, p.email]),
    ];
    for (const call of model.calls) {
      const sent = JSON.stringify(call);
      expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      for (const text of never) expect(sent, text).not.toContain(text);
      for (const { label } of call.state) expect(["Quote", "Amount"]).toContain(label);
    }
    expect(model.calls[3]?.state).toEqual([
      { id: "input-1", source: "fact", label: "Amount", text: "1,250.00 USD", cut: false },
    ]);
  });

  it("reads an amount exact, whatever decimal places its attribute shows, so a document's total matches it", async () => {
    await setDecimalPlaces(h, objectId, "amount", 0);
    try {
      const started = await h.startPurchase<StartedCase>({ amount: "1250.50", vendor: "Exact" });
      const { versionId } = await addFile(h, started.case.id, {
        text: "Total USD 1,250.50",
        name: "Quote from Exact",
        projectId: h.organization.projectId,
      });
      const before = model.calls.length;
      await h.run("run-checks", "requester", {
        project_id: h.organization.projectId,
        document_version_id: versionId,
        case_id: started.case.id,
      });
      await h.run("run-checks", "requester", {
        project_id: h.organization.projectId,
        case_id: started.case.id,
        requirement_id: "documents",
      });
      const known = model.calls.slice(before).find((c) => c.questions[0]?.id === "amount-known");
      expect(known?.state.map((i) => i.text)).toEqual(["1,250.50 USD"]);
    } finally {
      await setDecimalPlaces(h, objectId, "amount", null);
    }
  });

  it("sends a suggestion the reviewer's reason and the candidate's label, and nothing else", async () => {
    const started = await h.purchaseToApproval({ vendor: "MARK-vendor" });
    const c = started.case;
    const reason = "The quote is unsigned.";
    const before = model.calls.length;
    await h.run("suggest-return-asks", "approver", {
      project_id: h.organization.projectId,
      case_id: c.id,
      requirement_id: "approval",
      outcome: "Return",
      rationale: reason,
    });
    const calls = model.calls.slice(before);
    expect(calls.length).toBeGreaterThan(0);
    const people = Object.values(h.people);
    for (const call of calls) {
      const sent = JSON.stringify(call);
      expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      for (const text of ["MARK-vendor", started.title, ...people.map((p) => p.displayName)])
        expect(sent, text).not.toContain(text);
      expect(call.questions.map((q) => q.question).join(" ")).not.toContain(reason);
      expect(call.state.map((s) => [s.source, s.label])).toEqual([
        ["return_reason", "Reason for return"],
        ["label", "What may be asked for"],
      ]);
      expect(call.state[0]?.text).toBe(reason);
    }
  });

  it("sends an ask in the reviewer's words their words and what changed, and names its run by id", async () => {
    const projectId = h.organization.projectId;
    const started = await h.purchaseToApproval({ vendor: "MARK-vendor" });
    const c = started.case;
    const words = "MARK-ask Sign the second page.";
    await h.decide("approver", c.id, "approval", "Return", {
      rationale: "The quote is unsigned.",
      asks: [{ about: { other: true }, origin: "named", text: words }],
    });
    h.clock.advance(1000);
    const detail = await h.run<{ case: { record_id: string } }>("get-case", "requester", {
      project_id: projectId,
      case_id: c.id,
    });
    await h.run("update-record", "requester", {
      record_id: detail.case.record_id,
      values: { vendor: "Acme" },
    });
    const before = model.calls.length;
    await h.decide("requester", c.id, "documents", "Submit");
    const [call, ...more] = model.calls
      .slice(before)
      .filter((x) => x.questions[0]?.id === "ask:other:1");
    expect(more).toEqual([]);
    const sent = JSON.stringify(call);
    expect(sent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    for (const text of [
      "MARK-vendor",
      started.title,
      ...Object.values(h.people).map((p) => p.displayName),
    ])
      expect(sent, text).not.toContain(text);
    expect(call?.questions.map((q) => q.question).join(" ")).not.toContain("MARK-ask");
    expect(call?.state.map((x) => [x.source, x.label, x.text])).toEqual([
      ["return_reason", "What the reviewer asked", words],
      ["fact", "Vendor", "Acme"],
    ]);
    const [run] = await h.sql("admin", (tx) =>
      rows<{ name: string }>(
        tx,
        sql`SELECT check_snapshot->>'name' AS name FROM check_runs WHERE case_id = ${c.id} AND check_id = 'ask:other:1'`,
      ),
    );
    expect(run?.name).toBe("ask:other:1");
  });
});
