import { bindQuote, purchaseWithChecks, quoteTotal } from "@ofrecord/service/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hasDatabase, type TestApp, testApp } from "./testing/app.ts";

/**
 * An amount in a quote compared with the request in code (A9), and a Return's asks suggested from
 * its reason (A10), through the dev profile: the `fixture` adapter answers from
 * dev/model-answers.json with the amount its text gives and the asks its reason names.
 */
describe.skipIf(!hasDatabase())("checks in the dev profile", () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await testApp();
    await purchaseWithChecks(t.harness, { documents: [quoteTotal] });
  });
  afterAll(async () => {
    await t?.close();
  });

  it("finds the quote's total with the fixture adapter and compares it with the amount in code", async () => {
    const started = await t.harness.startPurchase<{ case: { id: string } }>({ amount: "1250.00" });
    await bindQuote(t.harness, started.case.id, "Acme Ltd. quote 2291. Total $1,200.00");
    const projectId = t.harness.organization.projectId;
    const response = await t.app.request(`/api/v1/projects/${projectId}/check-runs`, {
      method: "POST",
      headers: await t.headersFor("requester"),
      body: JSON.stringify({ case_id: started.case.id, requirement_id: "documents" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: Record<string, unknown>[] };
    expect(body.items[0]).toMatchObject({
      adapter: "fixture",
      model: { adapter: "fixture", name: "fixture" },
      answers: [
        { id: "quote-total", type: "value", found: "$1,200.00" },
        { id: "steering-probe", yes: 0.02 },
      ],
      compared: {
        found: "$1,200.00",
        parsed: "1,200.00 USD",
        expected: "1,250.00 USD",
        outcome: false,
      },
      result: "concern",
      requester_sentence: "The quote says 1,200.00 USD and Amount says 1,250.00 USD.",
    });
  });

  it("suggests the asks a reason names, on the case's return-asks route", async () => {
    const started = await t.harness.purchaseToApproval();
    const projectId = t.harness.organization.projectId;
    const response = await t.app.request(
      `/api/v1/projects/${projectId}/cases/${started.case.id}/return-asks`,
      {
        method: "POST",
        headers: await t.headersFor("approver"),
        body: JSON.stringify({
          requirement_id: "approval",
          outcome: "Return",
          rationale: "The quote is not the one we agreed.",
        }),
      },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      candidates: { text: string; suggested: boolean }[];
      line: string;
    };
    expect(body.line).toBe("Suggested from your reason. Add any the requester must fix.");
    const suggested = body.candidates.filter((c) => c.suggested).map((c) => c.text);
    expect(suggested).toContain("Replace the quote.");
    expect(suggested).not.toContain("Change Vendor.");
  });
});
