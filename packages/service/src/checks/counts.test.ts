import { scriptedModel } from "@ofrecord/ports/testing";
import type { AssignmentListItem } from "@ofrecord/schemas";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bindQuote, purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
import { createHarness, type Harness, hasDatabase } from "../testing/harness.ts";

/**
 * What a My work row says the Checks found (wave 7, IW-3): counted from the stored results of the
 * case's current files alone, never a deadline, and a replaced file's results no longer count.
 */
describe.skipIf(!hasDatabase())("what the checks found, on My work's rows", () => {
  let h: Harness;
  let version = 0;
  beforeAll(async () => {
    h = await createHarness();
    await purchaseWithChecks(h, {
      quote: [
        yesNoCheck("quote-signed", [{ document: "quote" }], { name: "Quote signed" }),
        yesNoCheck("quote-dated", [{ document: "quote" }], { name: "Quote dated" }),
      ],
    });
  });
  afterAll(async () => {
    await h.close();
  });

  /** A model of its own version, so no run an earlier test stored is reused. */
  const model = (signed: number) => {
    version += 1;
    h.useModel(
      scriptedModel({
        describe: { model: { name: "scripted", version: String(version) } },
        answers: { "quote-signed": () => ({ type: "yes_no", yes: signed, confidence: 0.9 }) },
      }),
    );
  };
  const rowOf = async (caseId: string) =>
    (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "requester", {
        mine: true,
        case_id: caseId,
      })
    ).items.find((r) => r.requirement_id === "documents");

  it("counts a concern and a clear result on the current quote, and none before any ran", async () => {
    const c = (await h.startPurchase({ amount: "100", vendor: "Counted" })).case;
    expect((await rowOf(c.id))?.checks).toEqual({ concerns: 0, unsettled: 0, clear: 0 });
    model(0.1);
    await bindQuote(h, c.id, "An unsigned quote.");
    await h.drain();
    expect((await rowOf(c.id))?.checks).toEqual({ concerns: 1, unsettled: 0, clear: 1 });
  });

  it("is a model that could not answer, not a concern", async () => {
    version += 1;
    h.useModel(
      scriptedModel({
        describe: { model: { name: "scripted", version: String(version) } },
        fail: "refused",
      }),
    );
    const c = (await h.startPurchase({ amount: "100", vendor: "Away" })).case;
    await bindQuote(h, c.id, "A quote no model read.");
    await h.drain();
    const checks = (await rowOf(c.id))?.checks;
    expect(checks?.concerns).toBe(0);
    expect(checks?.unsettled).toBe(2);
  });
});
