import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { preview, run } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import { participantLabel } from "./evaluate/names.ts";
import { added, participants, partyCase } from "./fixtures/participants.ts";
import { at, reassignment, upload } from "./fixtures/state.ts";
import { decisionEvidenceIds, fileTarget } from "./index.ts";
import type { CaseState } from "./state.ts";

/** External Participants (2; docs/external-participants-plan.md, EP1). */
describe("an External Participant", () => {
  const now = new Date(Date.UTC(2026, 8, 2, 10));
  const { dana, rowan } = participants;

  it("adds evidence toward what they are asked, without project.write, under eligibility", () => {
    const r = run(partyCase(), upload("q2-reports", "financial-report", "e1"), dana, now);
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.entry.authority).toBe("eligibility");
    expect(r.state.evidence.at(-1)).toMatchObject({ id: "e1", addedBy: "dana" });
    // A Member's add rests on project.write as before.
    const byRowan = run(partyCase(), upload("q2-reports", "financial-report", "e2"), rowan, now);
    expect(byRowan.ok && byRowan.entry.authority).toBe("project.write");
    // Their page offers it from the actions, as the command allows it, and nothing toward the case.
    expect(
      evaluate(partyCase(), now, dana, "dana").actions.filter((a) => a.command === "add-evidence"),
    ).toEqual([{ command: "add-evidence", requirementId: "q2-reports" }]);
  });

  it("adds nothing toward a Requirement they are not asked on, nor toward the case", () => {
    const toward = (requirementId?: string) =>
      preview(partyCase(), upload(requirementId, "financial-report", "e3"), dana, now);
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
    const p = preview(disabled, upload("q2-reports", "financial-report", "e4"), dana, now);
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
    // A preview that introduces a Requirement asking that Party says so too.
    const extra: Requirement = {
      id: "q3-reports",
      name: "Quarter 3 reports",
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { partyAttribute: "party" },
      outcomes: [{ name: "Submit", effect: "satisfies" }],
    };
    const references = {
      roles: [],
      forms: [],
      members: [],
      policies: [],
      documentTypes: [],
      attributes: [
        { slug: "party", name: "Subrecipient", type: "record_reference", party: true } as const,
      ],
    };
    const adding = preview(
      nobody,
      { command: "add-requirement", requirement: extra, reason: "Late", references },
      rowan,
      now,
    );
    expect(adding.ok && adding.difference.unattended).toEqual([
      "No one at Marrow Hill Senior Services is invited.",
    ]);
  });

  it("is named with their Party, or alone when the Party is a person or bears the name", () => {
    expect(participantLabel("Dana Reyes", "Ferncliff Housing Alliance")).toBe(
      "Dana Reyes of Ferncliff Housing Alliance",
    );
    expect(participantLabel("Dana Reyes", "Dana Reyes")).toBe("Dana Reyes");
    expect(participantLabel("Dana Reyes", "Reyes Consulting", true)).toBe("Dana Reyes");
    expect(participantLabel("Dana Reyes", null)).toBe("Dana Reyes");
  });

  it("accepts a participant's shown set, which leaves out evidence toward other requirements", () => {
    const mine = added("e-fin", "q2-reports", "financial-report", "dana", 1);
    const perf = added("e-perf", "q2-reports", "performance-report", "dana", 2);
    const theirs = added("e-memo", "q2-review", "financial-report", "rowan", 3);
    const state = partyCase({ evidence: [mine, perf, theirs], lastSequence: 3 });
    const r = run(
      state,
      {
        command: "decide",
        requirementId: "q2-reports",
        decisionId: "d-dana",
        outcome: "Submit",
        shownEvidenceIds: [mine.id, perf.id],
      },
      dana,
      at(10),
    );
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.decision?.deciderId).toBe("dana");
  });

  it("names no Party for a reassigned Requirement, or for one whose Party has no name", () => {
    const why = (s: CaseState) =>
      evaluate(s, now, dana, "dana").requirements.find((r) => r.id === "q2-reports")?.whyYouMayAct;
    const reassigned = partyCase({
      eligibility: { "q2-reports": ["dana", "rowan"], "q2-review": ["rowan"] },
      reassignments: [reassignment(1, "q2-reports", ["rowan"])],
    });
    expect(why(reassigned)).toBe("You were asked to act on this requirement.");
    expect(why(partyCase({ facts: { party: "unknown" } }))).toBe(
      "You were asked to act on this requirement.",
    );
    const { parties: _p, ...unnamed } = partyCase().names;
    expect(why(partyCase({ names: unnamed }))).toBe("You were asked to act on this requirement.");
    // With no one invited, a Party with no name is not said.
    const nobody = partyCase({
      facts: { party: "unknown" },
      eligibility: { "q2-reports": [], "q2-review": ["rowan"] },
    });
    expect(
      evaluate(nobody, now).requirements.find((r) => r.id === "q2-reports")?.explanation,
    ).toContain("No one is currently able to act on this.");
  });

  it("holds an External Participant to every command's permission but add-evidence's", () => {
    const r = run(
      partyCase(),
      { command: "set-fact", attribute: "party", value: "marrow" },
      dana,
      now,
    );
    expect(r.ok ? null : r.refusal.code).toBe("not-permitted");
  });
});
