import { scriptedModel } from "@ofrecord/ports/testing";
import type { AssignmentListItem, WorkSignals } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rows } from "../session/index.ts";
import { addFile, bindQuote, purchaseWithChecks, yesNoCheck } from "../testing/checks.ts";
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
    await h?.close();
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
  /** The documents row's signals, as My work reads them beside the row. */
  const rowOf = async (caseId: string) => {
    const row = (
      await h.run<{ items: AssignmentListItem[] }>("list-assignments", "requester", {
        mine: true,
        case_id: caseId,
      })
    ).items.find((r) => r.requirement_id === "documents");
    const { signals } = await h.run<{ signals: Record<string, WorkSignals> }>(
      "list-work-signals",
      "requester",
      { assignment_ids: row ? [row.id] : [] },
    );
    return row && signals[row.id];
  };

  it("counts a concern and a clear result on the current quote, and none before any ran", async () => {
    const c = (await h.startPurchase({ amount: "100", vendor: "Counted" })).case;
    expect((await rowOf(c.id))?.checks).toEqual({
      concerns: 0,
      unsettled: 0,
      clear: 0,
      running: 0,
      set_up: true,
    });
    model(0.1);
    await bindQuote(h, c.id, "An unsigned quote.");
    await h.drain();
    expect((await rowOf(c.id))?.checks).toMatchObject({ concerns: 1, unsettled: 0, clear: 1 });
  });

  it("says on the emailed page each concern on a current file, though the same Check found another file clear later (service C-5)", async () => {
    const c = (await h.startPurchase({ amount: "100", vendor: "Two quotes" })).case;
    model(0.1);
    await bindQuote(h, c.id, "An unsigned quote.");
    await h.drain();
    model(0.9);
    await bindQuote(h, c.id, "A signed quote.");
    await addFile(h, c.id, { text: "Why.", typeSlug: "justification", name: "Justification" });
    await h.drain();
    await h.decide("requester", c.id, "documents", "Submit");
    await h.drain();
    const { link, secret } = await h.linkFor("reviewer", "Budget review is waiting on you.");
    expect(link.caseId).toBe(c.id);
    const { concerns } = (await h.service.emailLanding(link, secret)).requirement;
    expect(concerns).toHaveLength(1);
    expect(concerns?.[0]).toContain("Quote signed");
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

  it("leaves out a replaced file's results and a result the sample hides", async () => {
    model(0.1);
    const c = (await h.startPurchase({ amount: "100", vendor: "Replaced" })).case;
    const first = await bindQuote(h, c.id, "An unsigned quote.");
    await h.drain();
    expect((await rowOf(c.id))?.checks).toMatchObject({ concerns: 1, clear: 1 });
    // A new version of the quote, signed, replaces the first on the case.
    model(0.9);
    const documentId = (
      await h.sql("admin", (tx) =>
        rows<{ document_id: string }>(
          tx,
          sql`SELECT document_id FROM document_versions WHERE id = ${first}`,
        ),
      )
    )[0]?.document_id as string;
    const { versionIds } = await h.seedDocument({
      name: "Quote",
      typeSlug: "quote",
      projectId: h.organization.projectId,
      documentId,
      text: "A signed quote.",
    });
    await h.run("add-evidence", "requester", {
      project_id: h.organization.projectId,
      case_id: c.id,
      kind: "document",
      document_version_id: versionIds.at(-1),
      requirement_id: "documents",
    });
    await h.drain();
    expect((await rowOf(c.id))?.checks).toMatchObject({ concerns: 0, clear: 2 });
    // The sample holds Quote dated's result hidden: it no longer counts.
    // A run is never changed by the application; as the database's owner, past its guard.
    await h.db.transaction(async (tx) => {
      await tx.execute(sql`ALTER TABLE check_runs DISABLE TRIGGER USER`);
      await tx.execute(sql`ALTER TABLE check_runs NO FORCE ROW LEVEL SECURITY`);
      await tx.execute(
        sql`UPDATE check_runs SET sampled = true WHERE case_id = ${c.id} AND check_id = 'quote-dated'`,
      );
      await tx.execute(sql`ALTER TABLE check_runs FORCE ROW LEVEL SECURITY`);
      await tx.execute(sql`ALTER TABLE check_runs ENABLE TRIGGER USER`);
    });
    expect((await rowOf(c.id))?.checks).toMatchObject({ concerns: 0, clear: 1, set_up: true });
  });
});
