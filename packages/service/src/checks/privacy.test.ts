import { scriptedModel } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { purchaseWithChecks, quoteTotal, yesNoCheck } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase, type StartedCase } from "../testing/harness.ts";

/**
 * Nothing but the named inputs leaves the deployment (A14): a recording adapter sees each request
 * of every body, and none holds an id, a name, or an email outside a named input's text.
 */
describe.skipIf(!hasDatabase())("what a check sends", () => {
  let h: Harness;
  let processId: string;
  const model = scriptedModel();
  const planted = "MARK-planted";
  const documentName = "Quote from MARK-docname";
  beforeAll(async () => {
    h = await createHarness();
    h.useModel(model);
    ({ processId } = await purchaseWithChecks(h, {
      form: [yesNoCheck("amount-given", [{ field: "amount" }])],
      quote: [yesNoCheck("quote-readable", [{ document: "quote" }])],
      documents: [quoteTotal, yesNoCheck("amount-known", [{ fact: "amount" }])],
    }));
  });
  afterAll(async () => {
    await h.close();
  });

  it("sends the named inputs with their labels, and no id, name, email, or field it does not read", async () => {
    const projectId = h.organization.projectId;
    await h.run("run-checks", "requester", {
      project_id: projectId,
      process_id: processId,
      form: "purchase-request",
      values: {
        vendor: "MARK-vendor",
        reason: planted,
        amount: { amount: "1250.00", currency: "USD" },
      },
    });
    const started = await h.startPurchase<StartedCase>({
      amount: "1250.00",
      vendor: "MARK-vendor",
      reason: planted,
    });
    const { versionIds } = await h.seedDocument({
      name: documentName,
      typeSlug: "quote",
      projectId,
      text: "Total USD 1,200.00",
    });
    await h.run("add-evidence", "requester", {
      project_id: projectId,
      case_id: started.case.id,
      kind: "document",
      document_version_id: versionIds[0],
      requirement_id: "documents",
    });
    // The upload's run is asked first, so the quote's run at submit is the one reused.
    await h.run("run-checks", "requester", {
      project_id: projectId,
      document_version_id: versionIds[0],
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
      "Quote and justification",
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
});
