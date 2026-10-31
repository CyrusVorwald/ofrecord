import { refusals } from "@ofrecord/engine";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createHarness,
  decideByLink,
  fails,
  type Harness,
  hasDatabase,
} from "../testing/harness.ts";
import {
  addByEmail,
  emailFile,
  type PartyFixture,
  partyFixture,
  REVIEW,
  submitReports,
} from "../testing/participants.ts";

/**
 * A Return's document ask on the participant's emailed page (A; docs/assisted-submission.md, Return
 * asks), the outside walkthrough's sequence (O8): the file sent back cannot answer its own ask, so
 * Submit with nothing new is refused, the page and the engine reading one rule (quality J-1).
 */
describe.skipIf(!hasDatabase())("a returned document ask on the participant's page", () => {
  let h: Harness;
  let f: PartyFixture;
  beforeAll(async () => {
    h = await createHarness();
    f = await partyFixture(h);
    await f.invite(f.ferncliff, "dana@ferncliff.example", "Dana Reyes");
  });
  afterAll(async () => {
    await h?.close();
  });

  it("refuses Submit with no new file after the Return, and takes it once a new one is added", async () => {
    const caseId = (await f.start(f.ferncliff)).id;
    await submitReports(h, (await f.linkTo("dana@ferncliff.example")).link);
    await h.decide("reviewer", caseId, REVIEW, "Return", {
      rationale: "The performance report covers July only.",
      asks: [{ about: { document: "performance-report" }, origin: "named" }],
    });
    const { link } = await f.linkTo("dana@ferncliff.example");

    const view = await h.service.participantView(link);
    expect(view.needed).toEqual([
      { slug: "financial-report", name: "Financial report", missing: false },
      { slug: "performance-report", name: "Performance report", missing: true },
    ]);
    // One sentence of what is missing, the engine's, which its own test words.
    expect(view.requirement.missing).toHaveLength(1);
    const [missing] = view.requirement.missing as [string];
    expect(view.upload.chosen).toBe("performance-report");
    expect(view.ready).toBeUndefined();

    // One press of Submit with nothing new: refused in the engine's words, the old file kept.
    await fails(
      decideByLink(h, link, "Submit"),
      "evidence-missing",
      refusals.evidenceMissing("Quarter 2 reports", "Submit", [missing]).message,
    );

    // A performance report added to the case but not toward the reports answers nothing (J-1).
    const elsewhere = await h.seedDocument({
      name: "Performance report, all programs",
      typeSlug: "performance-report",
      projectId: f.projectId,
      by: "admin",
    });
    await h.run("add-evidence", "admin", {
      project_id: f.projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: elsewhere.versionIds[0],
    });
    const still = await h.service.participantView(link);
    expect(still.needed.find((t) => t.slug === "performance-report")?.missing).toBe(true);
    expect(still.ready).toBeUndefined();

    await addByEmail(h, link, {
      file: emailFile("Quarter 2 performance report, April to June."),
      documentTypeSlug: "performance-report",
    });
    const answered = await h.service.participantView(link);
    expect(answered.needed.every((t) => !t.missing)).toBe(true);
    expect(answered.upload.chosen).toBeUndefined();
    await decideByLink(h, link, "Submit");
    const after = await h.run<{ evaluation: { requirements: { id: string; status: string }[] } }>(
      "get-case",
      "admin",
      { project_id: f.projectId, case_id: caseId },
    );
    expect(after.evaluation.requirements.find((r) => r.id === link.requirementId)?.status).toBe(
      "satisfied",
    );
  });

  it("keeps the asked type missing and chosen when a file of it is bound toward another Requirement", async () => {
    // Quality J-1, a regression case: the page once ticked the ask for any newer file of its type
    // on the Case, so a report toward Quarter 1 answered Quarter 2's Return and the page said ready.
    const caseId = (await f.start(f.ferncliff)).id;
    await submitReports(h, (await f.linkTo("dana@ferncliff.example")).link);
    await h.decide("reviewer", caseId, REVIEW, "Return", {
      rationale: "The performance report covers July only.",
      asks: [{ about: { document: "performance-report" }, origin: "named" }],
    });
    const { link } = await f.linkTo("dana@ferncliff.example");
    const other = await h.seedDocument({
      name: "Quarter 1 performance report",
      typeSlug: "performance-report",
      projectId: f.projectId,
      by: "admin",
    });
    await h.run("add-evidence", "admin", {
      project_id: f.projectId,
      case_id: caseId,
      kind: "document",
      document_version_id: other.versionIds[0],
      requirement_id: "q1-reports",
    });
    const view = await h.service.participantView(link);
    expect(view.needed.find((t) => t.slug === "performance-report")?.missing).toBe(true);
    expect(view.upload.chosen).toBe("performance-report");
    expect(view.ready).toBeUndefined();
  });
});
