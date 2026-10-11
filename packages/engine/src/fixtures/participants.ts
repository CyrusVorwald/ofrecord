import type { ProcessDefinition } from "@ofrecord/schemas";
import type { Actor, CaseState, EvidenceItem } from "../state.ts";
import { at, caseWith, document } from "./state.ts";

/**
 * A Case that asks a Party's External Participants (2; docs/external-participants-plan.md): the
 * subrecipient's Quarter 2 reports, a submission by the people invited for Subrecipient, then the
 * Grants manager's review, which may return it. Dana Reyes is invited for Ferncliff Housing Alliance,
 * the Party the Case names; Rowan Reviewer is the Grants manager.
 */
export const partyReports: ProcessDefinition = {
  schemaVersion: 2,
  name: "Subaward monitoring",
  intake: "subaward",
  requirements: [
    {
      id: "q2-reports",
      name: "Quarter 2 reports",
      kind: "submission",
      description: "Add the quarter's financial report and performance report, then submit.",
      satisfiedBy: { any: true },
      assignment: { partyAttribute: "party" },
      requires: { documents: [{ type: "financial-report" }, { type: "performance-report" }] },
      outcomes: [{ name: "Submit", effect: "satisfies" }],
    },
    {
      id: "q2-review",
      name: "Quarter 2 review",
      kind: "review",
      dependsOn: ["q2-reports"],
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      outcomes: [
        { name: "Accept", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["q2-reports"] },
      ],
    },
  ],
  milestones: [{ id: "reviewed", name: "Reviewed", requires: ["q2-review"], final: "approved" }],
};

export const participants = {
  dana: { id: "dana", kind: "external_participant", permissions: ["project.assignments.complete"] },
  rowan: {
    id: "rowan",
    kind: "member",
    permissions: ["project.read", "project.write", "project.assignments.complete", "project.route"],
  },
} satisfies Record<string, Actor>;

/** The Case with Dana asked for Ferncliff Housing Alliance, unless `patch` says otherwise. */
export const partyCase = (patch: Partial<CaseState> = {}): CaseState =>
  caseWith({
    definition: partyReports,
    facts: { party: "ferncliff" },
    openedAt: { "q2-reports": at(0) },
    policies: [],
    eligibility: { "q2-reports": ["dana"], "q2-review": ["rowan"] },
    names: {
      actors: { dana: "Dana Reyes of Ferncliff Housing Alliance", rowan: "Rowan Reviewer" },
      attributes: { party: "Subrecipient" },
      documentTypes: {
        "financial-report": "Financial report",
        "performance-report": "Performance report",
      },
      documents: {},
      forms: {},
      parties: { ferncliff: "Ferncliff Housing Alliance", marrow: "Marrow Hill Senior Services" },
    },
    ...patch,
  });

/** A file of `type` added toward a Requirement by an Actor, its own Document. */
export const added = (
  id: string,
  requirementId: string,
  type: string,
  addedBy: string,
  sequence: number,
): EvidenceItem =>
  document(sequence, requirementId, `doc-${id}`, `ver-${id}`, {
    id,
    documentTypeSlug: type,
    addedBy,
  });
