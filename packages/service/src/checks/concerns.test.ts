import { uuidv7 } from "@ofrecord/db/ids";
import { scriptedModel } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFile, concernAtApproval } from "../testing/checks.ts";
import {
  createHarness,
  failure,
  type Harness,
  hasDatabase,
  refusedWith,
} from "../testing/harness.ts";

/**
 * A decision made beside the checks' concerns (clarity critique, decider): one that names the
 * concerns its caller was shown (`concerns_seen`) is judged against them under the case's lock,
 * after everything else has accepted it, so a concern found since, or a check still running, is
 * never decided past; one that names none is not held, its caller reading them in `get-case`.
 */
describe.skipIf(!hasDatabase())("deciding beside the checks' concerns", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const approve = (caseId: string, extra: Record<string, unknown> = {}) =>
    h.decide("approver", caseId, "approval", "Approve", extra);
  const seenOf = async (caseId: string) => {
    const refused = await failure(approve(caseId, { concerns_seen: [] }));
    expect(refused).toSatisfy(refusedWith("concerns-unseen"));
    return (refused.details.concerns as { check_run_id: string; sentence: string }[]).map(
      (c) => c.check_run_id,
    );
  };

  it("refuses a decision past concerns its caller was not shown, names them, and records it once they are", async () => {
    const caseId = await concernAtApproval(h, "Shown chairs");
    const refused = await failure(approve(caseId, { concerns_seen: [] }));
    expect(refused.details.refusal).toMatchObject({ code: "concerns-unseen" });
    expect(refused.details.concerns).toEqual([
      {
        check_run_id: expect.any(String),
        sentence: expect.stringMatching(/^The check Vendor on quote found a concern\./),
      },
    ]);
    await approve(caseId, { concerns_seen: await seenOf(caseId) });
  });

  it("refuses again when a concern is found after the caller looked, and while a check still runs", async () => {
    const caseId = await concernAtApproval(h, "Raced chairs");
    const seen = await seenOf(caseId);
    // A second file the checks have not finished: its check is still running.
    h.useModel(
      scriptedModel({
        answers: { "vendor-on-quote": { type: "yes_no", yes: 0.05, confidence: 0.95 } },
      }),
    );
    await addFile(h, caseId, { text: "A second quote, unsigned.", name: "Second quote" });
    await expect(approve(caseId, { concerns_seen: seen })).rejects.toSatisfy(
      refusedWith("checks-running"),
    );
    await h.drain();
    // Its result arrived after the caller looked: a concern they were not shown.
    await expect(approve(caseId, { concerns_seen: seen })).rejects.toSatisfy(
      refusedWith("concerns-unseen"),
    );
    await approve(caseId, { concerns_seen: await seenOf(caseId) });
  });

  it("holds a decision past a concern an unrelated file leaves standing", async () => {
    const caseId = await concernAtApproval(h, "Filed chairs");
    // A file about something else, toward no step: the quote's concern stands. (A new version of
    // the quote itself supersedes the item the concern is on, which no longer counts:
    // `shownConcerns`, schemas.)
    const brochure = await h.seedDocument({
      projectId: h.organization.projectId,
      name: "Brochure",
      typeSlug: "quote",
      text: "Acme.",
      by: "admin",
    });
    await h.run("add-evidence", "admin", {
      project_id: h.organization.projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: brochure.versionIds.at(-1),
    });
    await h.drain();
    await expect(approve(caseId, { concerns_seen: [] })).rejects.toSatisfy(
      refusedWith("concerns-unseen"),
    );
  });

  it("refuses what the engine refuses first, the concerns last", async () => {
    const caseId = await concernAtApproval(h, "Cited chairs");
    await expect(
      approve(caseId, { concerns_seen: [], evidence_ids: [uuidv7()] }),
    ).rejects.toSatisfy(refusedWith("evidence-replaced"));
    await expect(approve(caseId, { concerns_seen: [] })).rejects.toSatisfy(
      refusedWith("concerns-unseen"),
    );
  });

  it("holds nothing for a caller that names no concerns, nor a Return", async () => {
    const caseId = await concernAtApproval(h, "Unheld chairs");
    await h.decide("approver", caseId, "approval", "Return", {
      rationale: "Another quote.",
      concerns_seen: [],
    });
    const other = await concernAtApproval(h, "API chairs");
    await approve(other);
  });
});
