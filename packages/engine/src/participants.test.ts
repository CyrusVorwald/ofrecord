import { describe, expect, it } from "vitest";
import { preview, run } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import { participantLabel } from "./evaluate/names.ts";
import { added, participants, partyCase } from "./fixtures/participants.ts";
import { decisionEvidenceIds, fileTarget } from "./index.ts";

/** External Participants (2; docs/external-participants-plan.md, EP1). */
describe("an External Participant", () => {
  const now = new Date(Date.UTC(2026, 8, 2, 10));
  const { dana, rowan } = participants;
  const upload = (evidenceId: string, type: string, requirementId?: string) => ({
    command: "add-evidence" as const,
    evidenceId,
    kind: "document" as const,
    ...(requirementId ? { requirementId } : {}),
    documentId: `doc-${evidenceId}`,
    documentVersionId: `ver-${evidenceId}`,
    documentCurrentVersionId: `ver-${evidenceId}`,
    documentTypeSlug: type,
  });

  it("adds evidence toward what they are asked, without project.write, under eligibility", () => {
    const r = run(partyCase(), upload("e1", "financial-report", "q2-reports"), dana, now);
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.entry.authority).toBe("eligibility");
    expect(r.state.evidence.at(-1)).toMatchObject({ id: "e1", addedBy: "dana" });
    // A Member's add rests on project.write as before.
    const byRowan = run(partyCase(), upload("e2", "financial-report", "q2-reports"), rowan, now);
    expect(byRowan.ok && byRowan.entry.authority).toBe("project.write");
    // Their page offers it from the actions, as the command allows it, and nothing toward the case.
    expect(
      evaluate(partyCase(), now, dana, "dana").actions.filter((a) => a.command === "add-evidence"),
    ).toEqual([{ command: "add-evidence", requirementId: "q2-reports" }]);
  });

  it("adds nothing toward a Requirement they are not asked on, nor toward the case", () => {
    const toward = (requirementId?: string) =>
      preview(partyCase(), upload("e3", "financial-report", requirementId), dana, now);
    const refused = (requirementId?: string) => {
      const p = toward(requirementId);
      return p.ok ? null : p.refusal.message;
    };
    expect(refused("q2-review")).toBe(
      "Dana Reyes of Ferncliff Housing Alliance may not add evidence toward Quarter 2 review because they are not among the people asked.",
    );
    expect(refused()).toBe(
      "Dana Reyes of Ferncliff Housing Alliance does not have permission to add evidence.",
    );
    const disabled = partyCase({ eligibility: { "q2-reports": [], "q2-review": ["rowan"] } });
    const p = preview(disabled, upload("e4", "financial-report", "q2-reports"), dana, now);
    expect(p.ok ? null : p.refusal.code).toBe("not-eligible");
  });

  it("versions only a Document they added, so a Member's is never theirs to replace", () => {
    const members = partyCase({
      evidence: [added("agreement", "q2-reports", "financial-report", "rowan", 2)],
    });
    expect(fileTarget(members, "q2-reports", "financial-report", dana)).toEqual({});
    expect(fileTarget(members, "q2-reports", "financial-report", rowan)).toMatchObject({
      replaces: { documentId: "doc-agreement" },
    });
    const theirs = partyCase({
      evidence: [added("first", "q2-reports", "financial-report", "dana", 2)],
    });
    expect(fileTarget(theirs, "q2-reports", "financial-report", dana)).toMatchObject({
      replaces: { documentId: "doc-first" },
    });
  });

  it("cites the evidence toward their Requirement, which their page shows", () => {
    const state = partyCase({
      evidence: [
        added("agreement", "q2-reports", "financial-report", "rowan", 2),
        added("theirs", "q2-reports", "performance-report", "dana", 3),
        added("review", "q2-review", "financial-report", "dana", 4),
      ],
      lastSequence: 4,
    });
    expect(decisionEvidenceIds(state, { actor: dana, requirementId: "q2-reports" })).toEqual([
      "agreement",
      "theirs",
    ]);
    expect(decisionEvidenceIds(state, { actor: rowan, requirementId: "q2-review" })).toEqual([
      "agreement",
      "theirs",
      "review",
    ]);
    expect(decisionEvidenceIds(state)).toEqual(["agreement", "theirs", "review"]);
  });

  it("says a Party with no one invited waits on no one", () => {
    const nobody = partyCase({
      facts: { party: "marrow" },
      eligibility: { "q2-reports": [], "q2-review": ["rowan"] },
    });
    const read = evaluate(nobody, now, rowan, "rowan");
    expect(read.headline).toBe("No one at Marrow Hill Senior Services is invited.");
    expect(read.blockers).toContain(
      "Quarter 2 reports waits on no one, since no one at Marrow Hill Senior Services is invited.",
    );
    // With no Party set, no one is able to act, as for any Requirement.
    const unset = evaluate(
      partyCase({ facts: { party: null }, eligibility: { "q2-reports": [] } }),
      now,
      rowan,
      "rowan",
    );
    expect(unset.headline).toBe("No one is currently able to act on Quarter 2 reports.");
  });

  it("is named with their Party, or alone when the Party is a person or bears the name", () => {
    expect(participantLabel("Dana Reyes", "Ferncliff Housing Alliance")).toBe(
      "Dana Reyes of Ferncliff Housing Alliance",
    );
    expect(participantLabel("Dana Reyes", "Dana Reyes")).toBe("Dana Reyes");
    expect(participantLabel("Dana Reyes", "Reyes Consulting", true)).toBe("Dana Reyes");
    expect(participantLabel("Dana Reyes", null)).toBe("Dana Reyes");
  });

  it("cannot decide a review, which asks the organization's people", () => {
    const submitted = partyCase({
      evidence: [
        added("f", "q2-reports", "financial-report", "dana", 2),
        added("p", "q2-reports", "performance-report", "dana", 3),
      ],
      lastSequence: 3,
    });
    const r = run(
      submitted,
      {
        command: "decide",
        requirementId: "q2-reports",
        decisionId: "d1",
        outcome: "Submit",
        evidenceIds: ["f", "p"],
      },
      dana,
      now,
    );
    if (!r.ok) throw new Error(r.refusal.message);
    const review = preview(
      r.state,
      { command: "decide", requirementId: "q2-review", decisionId: "d2", outcome: "Accept" },
      dana,
      now,
    );
    expect(review.ok ? null : review.refusal.message).toBe(
      "Dana Reyes of Ferncliff Housing Alliance may not decide Quarter 2 review because they are not among the people asked.",
    );
  });
});
