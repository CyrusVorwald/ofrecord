import type {
  HistoryChange,
  HistoryEntryPublic,
  ProcessDefinition,
  Requirement,
} from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { purchaseRequest } from "./fixtures/purchase-request.ts";
import {
  type HistoryNames,
  type HistorySentenceEntry,
  historyNameFields,
  historySentence,
  historyStateSentence,
} from "./history-sentence.ts";
import { formatDateTime } from "./text.ts";

const historyNames: HistoryNames = {
  actors: { ana: "Ana Ruiz", sam: "Sam Lee", lee: "Lee Park", kim: "Kim Chen", system: "System" },
  requirements: {
    documents: "Quote and justification",
    budget: "Budget review",
    legal: "Legal review",
    approval: "Approval",
    security: "Security clearance",
  },
  milestones: { submitted: "Submitted", reviewed: "Reviewed", approved: "Approved" },
  attributes: { amount: "Amount", vendor: "Vendor" },
  outcomes: { d1: "Approve", d2: "Return" },
  evidence: { e1: "Quote version 2" },
  values: {
    v1: { attribute: "amount", value: "25,000" },
    v2: { attribute: "vendor", value: null },
  },
  processVersions: { pv1: "Purchase request version 1", pv2: "Purchase request version 2" },
};

const at = "2026-05-03T14:05:00.000Z";
const change = (c: Record<string, unknown>): HistoryChange =>
  ({ sequence: 4, at, by: "sam", ...c }) as HistoryChange;

function sentenceEntry(patch: Partial<HistorySentenceEntry> = {}): HistorySentenceEntry {
  return {
    command: "start_case",
    process_version_id: "pv1",
    requirement_id: null,
    decision_id: null,
    attribute_value_id: null,
    actor_id: "ana",
    on_behalf_of_actor_id: null,
    channel: "web",
    reason: null,
    milestones_before: [],
    milestones_after: [],
    open_requirements_after: [],
    milestone_names_after: [],
    evidence_ids: [],
    detail: { changes: [] },
    ...patch,
  };
}

const say = (patch: Partial<HistorySentenceEntry>) =>
  historySentence(sentenceEntry(patch), historyNames);

describe("historySentence per command", () => {
  it("start_case", () => {
    expect(say({ command: "start_case" })).toBe("Case started by Ana Ruiz via web.");
  });

  it("decide", () => {
    expect(
      say({ command: "decide", requirement_id: "legal", decision_id: "d1", actor_id: "lee" }),
    ).toBe("Legal review: Approve, by Lee Park via web.");
  });

  it("decide on behalf of someone", () => {
    expect(
      say({
        command: "decide",
        requirement_id: "approval",
        decision_id: "d1",
        actor_id: "kim",
        on_behalf_of_actor_id: "sam",
      }),
    ).toBe("Approval: Approve, by Kim Chen on behalf of Sam Lee via web.");
  });

  it("decide with an unknown Outcome", () => {
    expect(say({ command: "decide", requirement_id: "legal", decision_id: "dx" })).toBe(
      "Legal review decided by Ana Ruiz via web.",
    );
  });

  it("reconfirm", () => {
    expect(
      say({ command: "reconfirm", requirement_id: "budget", decision_id: "d9", actor_id: "sam" }),
    ).toBe("Budget review reconfirmed by Sam Lee via web.");
  });

  it("add_evidence toward a Requirement, to the Case, and without a label", () => {
    expect(
      say({ command: "add_evidence", requirement_id: "documents", evidence_ids: ["e1"] }),
    ).toBe("Quote version 2 added to Quote and justification by Ana Ruiz via web.");
    expect(say({ command: "add_evidence", evidence_ids: ["e1"] })).toBe(
      "Quote version 2 added to the case by Ana Ruiz via web.",
    );
    expect(say({ command: "add_evidence", requirement_id: "documents", evidence_ids: [] })).toBe(
      "Evidence added to Quote and justification by Ana Ruiz via web.",
    );
  });

  it("set_fact with a value, a cleared value, and only the changed Attributes", () => {
    expect(say({ command: "set_fact", attribute_value_id: "v1", actor_id: "sam" })).toBe(
      "Amount set to 25,000 by Sam Lee via web.",
    );
    expect(say({ command: "set_fact", attribute_value_id: "v2" })).toBe(
      "Vendor cleared by Ana Ruiz via web.",
    );
    expect(
      say({
        command: "set_fact",
        detail: { changes: [], changed_attributes: ["amount", "colour"] },
      }),
    ).toBe("Amount and colour changed by Ana Ruiz via web.");
    expect(say({ command: "set_fact" })).toBe("Case details changed by Ana Ruiz via web.");
  });

  it("reevaluate", () => {
    expect(
      say({
        command: "reevaluate",
        actor_id: "system",
        channel: "system",
        detail: { changes: [], changed_attributes: ["amount"] },
      }),
    ).toBe("Requirements rechecked after Amount changed.");
    expect(say({ command: "reevaluate", actor_id: "system", channel: "system" })).toBe(
      "Requirements rechecked after a change to the record.",
    );
  });

  it("add_requirement with a reason", () => {
    expect(
      say({
        command: "add_requirement",
        requirement_id: "security",
        actor_id: "sam",
        reason: "The vendor handles personal data",
      }),
    ).toBe(
      "Security clearance added by Sam Lee via web, reason: The vendor handles personal data.",
    );
  });

  it("remove_requirement", () => {
    expect(
      say({
        command: "remove_requirement",
        requirement_id: "legal",
        reason: "Covered by the MSA.",
      }),
    ).toBe("Legal review removed by Ana Ruiz via web, reason: Covered by the MSA.");
  });

  it("waive_requirement", () => {
    expect(
      say({ command: "waive_requirement", requirement_id: "legal", reason: "Standard terms" }),
    ).toBe("Legal review waived by Ana Ruiz via web, reason: Standard terms.");
  });

  it("reopen_requirement", () => {
    expect(
      say({ command: "reopen_requirement", requirement_id: "budget", reason: "  New figures  " }),
    ).toBe("Budget review reopened by Ana Ruiz via web, reason: New figures.");
  });

  it("close_case, whose own end is not repeated", () => {
    expect(
      say({
        command: "close_case",
        actor_id: "kim",
        reason: "Withdrawn by the requester",
        detail: { changes: [change({ kind: "ended", state: "closed", by: "kim" })] },
      }),
    ).toBe("Case closed by Kim Chen via web, reason: Withdrawn by the requester.");
  });

  it("a reason left blank adds nothing", () => {
    expect(say({ command: "close_case", reason: "  " })).toBe("Case closed by Ana Ruiz via web.");
  });

  it("reassign to named people and back to everyone eligible", () => {
    expect(
      say({
        command: "reassign",
        requirement_id: "approval",
        detail: { changes: [], reassignment: { actor_ids: ["kim", "ana"] } },
      }),
    ).toBe("Approval reassigned to Kim Chen and Ana Ruiz by Ana Ruiz via web.");
    expect(
      say({
        command: "reassign",
        requirement_id: "approval",
        detail: { changes: [], reassignment: { actor_ids: null } },
      }),
    ).toBe("Approval reassigned to everyone eligible by Ana Ruiz via web.");
  });

  it("migrate_case", () => {
    expect(say({ command: "migrate_case", process_version_id: "pv2", actor_id: "kim" })).toBe(
      "Case moved to Purchase request version 2 by Kim Chen.",
    );
    expect(say({ command: "migrate_case", process_version_id: "pv9" })).toBe(
      "Case moved to a new process version by Ana Ruiz.",
    );
  });

  it("an unknown command falls back to its name", () => {
    expect(say({ command: "override_veto", actor_id: "kim" })).toBe(
      "Override veto recorded by Kim Chen via web.",
    );
  });
});

describe("historySentence channels and names", () => {
  it("names the channel, and none for the system", () => {
    expect(say({ channel: "web" })).toBe("Case started by Ana Ruiz via web.");
    expect(say({ channel: "email" })).toBe("Case started by Ana Ruiz via email.");
    expect(say({ channel: "api" })).toBe("Case started by Ana Ruiz via the API.");
    expect(say({ channel: "system", actor_id: "system" })).toBe("Case started by System.");
    expect(say({ channel: "import" })).toBe("Case started by Ana Ruiz via import.");
  });

  it("falls back to Someone for an unknown Actor and the id for an unknown Requirement", () => {
    expect(say({ actor_id: "ghost" })).toBe("Case started by Someone via web.");
    expect(say({ command: "waive_requirement", requirement_id: "gone", reason: "x" })).toBe(
      "gone waived by Ana Ruiz via web, reason: x.",
    );
    expect(say({ command: "decide", decision_id: "d1" })).toBe(
      "A requirement: Approve, by Ana Ruiz via web.",
    );
  });

  it("does not repeat an on-behalf-of Actor who is the Actor", () => {
    expect(say({ on_behalf_of_actor_id: "ana" })).toBe("Case started by Ana Ruiz via web.");
  });
});

describe("historySentence change clauses", () => {
  it("returned", () => {
    expect(
      say({
        command: "decide",
        requirement_id: "approval",
        decision_id: "d2",
        actor_id: "kim",
        detail: {
          changes: [
            change({
              kind: "returned",
              requirementId: "documents",
              byRequirementId: "approval",
              decisionId: "d2",
            }),
            change({
              kind: "returned",
              requirementId: "budget",
              byRequirementId: "approval",
              decisionId: "d2",
            }),
          ],
        },
      }),
    ).toBe(
      "Approval: Return, by Kim Chen via web. Quote and justification sent back for resubmission. Budget review sent back for resubmission.",
    );
  });

  it("ended, as approved, rejected, or closed", () => {
    const decided = (state: string) =>
      say({
        command: "decide",
        requirement_id: "approval",
        decision_id: "d1",
        detail: { changes: [change({ kind: "ended", state })] },
      });
    expect(decided("approved")).toBe("Approval: Approve, by Ana Ruiz via web. Case approved.");
    expect(decided("rejected")).toBe("Approval: Approve, by Ana Ruiz via web. Case rejected.");
    expect(decided("closed")).toBe("Approval: Approve, by Ana Ruiz via web. Case closed.");
  });

  it("added and removed by migration, and migrated", () => {
    expect(
      say({
        command: "migrate_case",
        process_version_id: "pv2",
        actor_id: "kim",
        detail: {
          changes: [
            change({ kind: "added", requirementId: "security", byMigration: true }),
            change({ kind: "added", requirementId: "legal", byMigration: true }),
            change({ kind: "removed", requirementId: "budget", byMigration: true }),
            change({ kind: "migrated", requirementIds: ["approval"], byMigration: true }),
          ],
        },
      }),
    ).toBe(
      "Case moved to Purchase request version 2 by Kim Chen. Security clearance and Legal review added by the new version. Budget review removed by the new version. Approval asks more under the new version.",
    );
    expect(
      say({
        command: "migrate_case",
        process_version_id: "pv2",
        detail: {
          changes: [change({ kind: "migrated", requirementIds: ["approval", "legal"] })],
        },
      }),
    ).toBe(
      "Case moved to Purchase request version 2 by Ana Ruiz. Approval and Legal review ask more under the new version.",
    );
  });

  it("leaves out the changes that are the command itself", () => {
    expect(
      say({
        command: "add_requirement",
        requirement_id: "security",
        reason: "Data",
        detail: { changes: [change({ kind: "added", requirementId: "security", reason: "Data" })] },
      }),
    ).toBe("Security clearance added by Ana Ruiz via web, reason: Data.");
    expect(
      say({
        command: "waive_requirement",
        requirement_id: "legal",
        reason: "Covered",
        detail: {
          changes: [change({ kind: "waived", requirementId: "legal", reason: "Covered" })],
        },
      }),
    ).toBe("Legal review waived by Ana Ruiz via web, reason: Covered.");
  });
});

/** The purchase request with a Submitted Milestone, and Security clearance added to the Case by its own spec. */
const definition: ProcessDefinition = {
  ...purchaseRequest,
  milestones: [
    { id: "submitted", name: "Submitted", requires: ["documents"] },
    ...purchaseRequest.milestones,
  ],
};
const addedSpecs = new Map<string, Requirement>([
  [
    "security",
    {
      ...(purchaseRequest.requirements[0] as Requirement),
      id: "security",
      name: "Security clearance",
    },
  ],
]);

describe("historyNameFields", () => {
  const fields = (patch: Partial<Parameters<typeof historyNameFields>[2]>) =>
    historyNameFields(definition, addedSpecs, {
      requirement_id: null,
      requirement_statuses_after: {},
      milestones_after: [],
      ...patch,
    });

  it("names the Requirement from the definition, then from the spec it was added with, then by id", () => {
    expect(fields({}).requirement_name).toBeNull();
    expect(fields({ requirement_id: "legal" }).requirement_name).toBe("Legal review");
    expect(fields({ requirement_id: "security" }).requirement_name).toBe("Security clearance");
    expect(fields({ requirement_id: "custom" }).requirement_name).toBe("custom");
  });

  it("names the workable Requirements sorted by code unit, and the Milestones reached in order", () => {
    expect(
      fields({
        requirement_statuses_after: {
          legal: "open",
          security: "blocked",
          documents: "satisfied",
          approval: "needs_reconfirmation",
          budget: "waived",
          custom: "open",
        },
        milestones_after: ["reviewed", "submitted", "custom"],
      }),
    ).toEqual({
      requirement_name: null,
      open_requirements_after: ["Approval", "Legal review", "Security clearance", "custom"],
      milestone_names_after: ["Reviewed", "Submitted", "custom"],
    });
  });
});

describe("historyStateSentence", () => {
  /** An entry named as the service names it, from the statuses and Milestones after it. */
  const state = ({
    requirement_statuses_after = {},
    ...patch
  }: Partial<HistorySentenceEntry> &
    Partial<Pick<HistoryEntryPublic, "requirement_statuses_after">>) => {
    const entry = sentenceEntry(patch);
    const names = historyNameFields(definition, addedSpecs, {
      requirement_id: entry.requirement_id,
      requirement_statuses_after,
      milestones_after: entry.milestones_after,
    });
    return historyStateSentence({ ...entry, ...names }, historyNames);
  };

  it("lists the open Requirements by name and the Milestones reached", () => {
    expect(
      state({
        requirement_statuses_after: {
          legal: "open",
          documents: "satisfied",
          budget: "blocked",
          approval: "needs_reconfirmation",
          security: "not_applicable",
        },
        milestones_before: [],
        milestones_after: ["submitted"],
      }),
    ).toBe("Open: Approval, Budget review, and Legal review. Milestone reached: Submitted.");
  });

  it("says nothing is open and names Milestones lost", () => {
    expect(
      state({
        requirement_statuses_after: { legal: "waived", budget: "withdrawn" },
        milestones_before: ["submitted", "reviewed", "approved"],
        milestones_after: ["submitted"],
      }),
    ).toBe("Nothing open. Milestone reached: Submitted. Milestones lost: Reviewed and Approved.");
  });

  it("names several Milestones reached and falls back to ids", () => {
    expect(
      state({
        requirement_statuses_after: { legal: "open" },
        milestones_after: ["submitted", "custom"],
      }),
    ).toBe("Open: Legal review. Milestones reached: Submitted and custom.");
  });
});

describe("formatDateTime", () => {
  it("writes the date and the 24-hour UTC time", () => {
    expect(formatDateTime(new Date("2026-05-03T14:05:00Z"))).toBe("3 May 2026, 14:05 UTC");
  });

  it("pads hours and minutes and drops seconds", () => {
    expect(formatDateTime(new Date("2026-01-09T00:00:59.999Z"))).toBe("9 January 2026, 00:00 UTC");
    expect(formatDateTime(new Date("2026-12-31T23:59:59Z"))).toBe("31 December 2026, 23:59 UTC");
  });

  it("uses UTC, not the local day", () => {
    expect(formatDateTime(new Date("2026-05-03T23:30:00-05:00"))).toBe("4 May 2026, 04:30 UTC");
  });
});
