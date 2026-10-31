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
  sentenceActorIds,
} from "./history-sentence.ts";

const historyNames: HistoryNames = {
  actors: { ana: "Ana Ruiz", sam: "Sam Lee", lee: "Lee Park", kim: "Kim Chen", system: "System" },
  requirements: {
    documents: "Quote",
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
    authority: "project.write",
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
    expect(say({ command: "start_case" })).toBe("Ana Ruiz started the case.");
  });

  it("decide", () => {
    expect(
      say({ command: "decide", requirement_id: "legal", decision_id: "d1", actor_id: "lee" }),
    ).toBe("Lee Park chose Approve on Legal review.");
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
    ).toBe("Kim Chen chose Approve on Approval for Sam Lee.");
    // To the Actor acted for, by email.
    expect(
      historySentence(
        sentenceEntry({
          command: "decide",
          requirement_id: "approval",
          decision_id: "d1",
          actor_id: "kim",
          on_behalf_of_actor_id: "sam",
          channel: "email",
        }),
        historyNames,
        "sam",
      ),
    ).toBe("Kim Chen chose Approve on Approval for you by email.");
  });

  it("decide by a check, in the words of its decision, with what the command changed", () => {
    const byCheck = {
      command: "decide",
      requirement_id: "documents",
      decision_id: "d1",
      actor_id: "check",
      channel: "check",
    } as const;
    const checks = [
      { name: "Vendor on quote", confidence: 0.917 },
      { name: "Quote signed", confidence: 0.884 },
    ];
    expect(say({ ...byCheck, detail: { changes: [], checks: checks.slice(0, 1) } })).toBe(
      "Quote: Approve, by the check Vendor on quote at confidence 92%.",
    );
    expect(
      say({
        ...byCheck,
        detail: { changes: [change({ kind: "ended", state: "approved" })], checks },
      }),
    ).toBe("Quote: Approve, by 2 checks, lowest confidence 88%. The case ended as approved.");
    // With no checks, or no Outcome to name, it is told as any decision is.
    expect(say({ ...byCheck, detail: { changes: [], checks: [] } })).toBe(
      "Someone chose Approve on Quote.",
    );
    expect(say({ ...byCheck, decision_id: "dx", detail: { changes: [], checks } })).toBe(
      "Someone decided Quote.",
    );
  });

  it("decide with an unknown Outcome", () => {
    expect(say({ command: "decide", requirement_id: "legal", decision_id: "dx" })).toBe(
      "Ana Ruiz decided Legal review.",
    );
  });

  it("reconfirm", () => {
    expect(
      say({ command: "reconfirm", requirement_id: "budget", decision_id: "d9", actor_id: "sam" }),
    ).toBe("Sam Lee reconfirmed the decision on Budget review.");
  });

  it("add_evidence toward a Requirement, to the Case, and without a label", () => {
    expect(
      say({ command: "add_evidence", requirement_id: "documents", evidence_ids: ["e1"] }),
    ).toBe("Ana Ruiz added Quote version 2 to Quote.");
    expect(say({ command: "add_evidence", evidence_ids: ["e1"] })).toBe(
      "Ana Ruiz added Quote version 2 to the case.",
    );
    expect(say({ command: "add_evidence", requirement_id: "documents", evidence_ids: [] })).toBe(
      "Ana Ruiz added evidence to Quote.",
    );
  });

  it("set_fact with a value, a cleared value, and only the changed Attributes", () => {
    expect(say({ command: "set_fact", attribute_value_id: "v1", actor_id: "sam" })).toBe(
      "Sam Lee set Amount to 25,000.",
    );
    expect(say({ command: "set_fact", attribute_value_id: "v2" })).toBe("Ana Ruiz cleared Vendor.");
    expect(
      say({
        command: "set_fact",
        detail: { changes: [], changed_attributes: ["amount", "colour"] },
      }),
    ).toBe("Ana Ruiz cleared Amount and colour.");
    expect(say({ command: "set_fact" })).toBe("Ana Ruiz changed the case details.");
  });

  it("reevaluate", () => {
    expect(
      say({
        command: "reevaluate",
        actor_id: "system",
        channel: "system",
        detail: { changes: [], changed_attributes: ["amount"] },
      }),
    ).toBe("The steps were rechecked after Amount changed.");
    expect(say({ command: "reevaluate", actor_id: "system", channel: "system" })).toBe(
      "The steps were rechecked after a change to the record.",
    );
  });

  it("an organization owner's act past separation of duties", () => {
    expect(
      say({
        command: "waive_requirement",
        requirement_id: "approval",
        actor_id: "kim",
        reason: "Vendor is sole source",
        detail: { changes: [], separation_bypassed: { requirement_id: null } },
      }),
    ).toBe(
      "Kim Chen waived Approval: Vendor is sole source. Kim Chen acted past separation of duties as an organization owner, since they submitted the case.",
    );
    expect(
      say({
        command: "remove_requirement",
        requirement_id: "approval",
        actor_id: "kim",
        detail: { changes: [], separation_bypassed: { requirement_id: "budget" } },
      }),
    ).toBe(
      "Kim Chen removed Approval. Kim Chen acted past separation of duties as an organization owner, since they decided Budget review.",
    );
  });

  it("a recount onto a calendar with Inauguration Day and closed days of its own", () => {
    const to = {
      timeZone: "America/New_York",
      workingDays: [1, 2, 3, 4, 5],
      holidays: "us_federal_dc" as const,
      closedDays: ["2026-12-24", "2026-12-31"],
    };
    expect(
      say({
        command: "reevaluate",
        actor_id: "system",
        channel: "system",
        detail: {
          changes: [],
          calendar: { from: { ...to, holidays: "none", closedDays: ["2026-12-24"] }, to },
        },
      }),
    ).toBe(
      "The open deadlines were counted again on the organization's working calendar. Deadlines now count in America/New_York, Monday to Friday, skipping US federal holidays, Inauguration Day, and 2 closed days. Before, they counted in America/New_York, Monday to Friday, skipping 1 closed day.",
    );
  });

  it("an App's uninstalling, which cancelled what waited on it (ADR 0014)", () => {
    expect(
      say({
        command: "reevaluate",
        actor_id: "system",
        channel: "system",
        detail: { changes: [], uninstalled: { actor_id: "app", app: "Expense sync" } },
      }),
    ).toBe("Expense sync was uninstalled, so what waited on it here was cancelled.");
  });

  it("add_requirement with a reason", () => {
    expect(
      say({
        command: "add_requirement",
        requirement_id: "security",
        actor_id: "sam",
        reason: "The vendor handles personal data",
      }),
    ).toBe("Sam Lee added Security clearance: The vendor handles personal data.");
  });

  it("remove_requirement", () => {
    expect(
      say({
        command: "remove_requirement",
        requirement_id: "legal",
        reason: "Covered by the MSA.",
      }),
    ).toBe("Ana Ruiz removed Legal review: Covered by the MSA.");
  });

  it("waive_requirement", () => {
    expect(
      say({ command: "waive_requirement", requirement_id: "legal", reason: "Standard terms" }),
    ).toBe("Ana Ruiz waived Legal review: Standard terms.");
  });

  it("reopen_requirement", () => {
    expect(
      say({ command: "reopen_requirement", requirement_id: "budget", reason: "  New figures  " }),
    ).toBe("Ana Ruiz reopened Budget review: New figures.");
  });

  it("close_case, whose own end is not repeated", () => {
    expect(
      say({
        command: "close_case",
        actor_id: "kim",
        reason: "Withdrawn by the requester",
        detail: { changes: [change({ kind: "ended", state: "closed", by: "kim" })] },
      }),
    ).toBe("Kim Chen closed the case: Withdrawn by the requester.");
  });

  it("reopen_case, with what changed while the case was ended", () => {
    const reopened = change({ kind: "case_reopened", by: "kim", reason: "Resumed" });
    expect(
      say({
        command: "reopen_case",
        actor_id: "kim",
        reason: "Resumed",
        detail: { changes: [reopened], changed_attributes: ["amount", "vendor"] },
      }),
    ).toBe(
      "Kim Chen reopened the case: Resumed. Amount and Vendor changed while the case was ended.",
    );
    expect(
      say({ command: "reopen_case", reason: "Resumed", detail: { changes: [reopened] } }),
    ).toBe("Ana Ruiz reopened the case: Resumed.");
  });

  it("a reason left blank adds nothing", () => {
    expect(say({ command: "close_case", reason: "  " })).toBe("Ana Ruiz closed the case.");
  });

  it("reassign to named people and back to everyone asked", () => {
    expect(
      say({
        command: "reassign",
        requirement_id: "approval",
        detail: { changes: [], reassignment: { actor_ids: ["kim", "ana"] } },
      }),
    ).toBe("Ana Ruiz reassigned Approval to Kim Chen and Ana Ruiz.");
    expect(
      say({
        command: "reassign",
        requirement_id: "approval",
        detail: { changes: [], reassignment: { actor_ids: null } },
      }),
    ).toBe("Ana Ruiz reassigned Approval to everyone asked.");
  });

  it("migrate_case", () => {
    expect(say({ command: "migrate_case", process_version_id: "pv2", actor_id: "kim" })).toBe(
      "Kim Chen moved the case to Purchase request version 2.",
    );
    expect(say({ command: "migrate_case", process_version_id: "pv9" })).toBe(
      "Ana Ruiz moved the case to a new process version.",
    );
  });

  it("overrides a veto with its reason, and takes and releases a pool by eligibility", () => {
    const override = {
      command: "override_veto",
      actor_id: "kim",
      requirement_id: "legal",
    } as const;
    expect(say({ ...override, reason: "The indemnity is in the master agreement" })).toBe(
      "Kim Chen overrode the veto on Legal review: The indemnity is in the master agreement.",
    );
    const claim = {
      command: "reassign",
      requirement_id: "legal",
      authority: "eligibility",
    } as const;
    expect(say({ ...claim, detail: { changes: [], reassignment: { actor_ids: ["ana"] } } })).toBe(
      "Ana Ruiz assigned themselves Legal review.",
    );
    expect(say({ ...claim, detail: { changes: [], reassignment: { actor_ids: null } } })).toBe(
      "Ana Ruiz unassigned themselves from Legal review.",
    );
    // A step aside names the others it now asks (wave 7, outside O25).
    expect(say({ ...claim, detail: { changes: [], reassignment: { actor_ids: ["kim"] } } })).toBe(
      "Ana Ruiz stepped aside from Legal review, so it asks Kim Chen.",
    );
    // A reassignment by a manager still names whom it asks.
    expect(
      say({
        ...claim,
        authority: "assignments.manage",
        detail: { changes: [], reassignment: { actor_ids: ["kim"] } },
      }),
    ).toBe("Ana Ruiz reassigned Legal review to Kim Chen.");
  });
});

describe("historySentence channels and names", () => {
  it("names the channel, and none for the system", () => {
    expect(say({ channel: "web" })).toBe("Ana Ruiz started the case.");
    expect(say({ channel: "email" })).toBe("Ana Ruiz started the case by email.");
    expect(say({ channel: "api" })).toBe("Ana Ruiz started the case through the API.");
    expect(say({ channel: "system", actor_id: "system" })).toBe("System started the case.");
    expect(say({ channel: "mcp:claude" })).toBe("Ana Ruiz started the case through mcp:claude.");
    expect(say({ channel: "assistant" })).toBe("Ana Ruiz started the case through the assistant.");
    // An App acting as itself is the Actor named already: its channel is not said again.
    expect(say({ channel: "app:expense-sync" })).toBe("Ana Ruiz started the case.");
    expect(
      say({ command: "waive_requirement", requirement_id: "legal", reason: "x", channel: "email" }),
    ).toBe("Ana Ruiz waived Legal review by email: x.");
  });

  it("falls back to Someone for an unknown Actor and the id for an unknown Requirement", () => {
    expect(say({ actor_id: "ghost" })).toBe("Someone started the case.");
    expect(say({ command: "waive_requirement", requirement_id: "gone", reason: "x" })).toBe(
      "Ana Ruiz waived gone: x.",
    );
    expect(say({ command: "decide", decision_id: "d1" })).toBe("Ana Ruiz chose Approve on a step.");
  });

  it("calls the reader you, and names two items added apart", () => {
    const reader = (patch: Partial<HistorySentenceEntry>) =>
      historySentence(sentenceEntry(patch), historyNames, "lee");
    expect(
      reader({ command: "decide", requirement_id: "legal", decision_id: "d1", actor_id: "lee" }),
    ).toBe("You chose Approve on Legal review.");
    expect(
      reader({
        command: "reassign",
        requirement_id: "legal",
        detail: { changes: [], reassignment: { actor_ids: ["lee"] } },
      }),
    ).toBe("Ana Ruiz reassigned Legal review to you.");
    const names = { ...historyNames, evidence: { e1: "Quote version 1", e2: "Quote version 2" } };
    const added = (id: string) =>
      historySentence(
        sentenceEntry({ command: "add_evidence", requirement_id: "documents", evidence_ids: [id] }),
        names,
      );
    expect(added("e1")).not.toBe(added("e2"));
  });

  it("does not repeat an on-behalf-of Actor who is the Actor", () => {
    expect(say({ on_behalf_of_actor_id: "ana" })).toBe("Ana Ruiz started the case.");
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
      "Kim Chen chose Return on Approval. Quote was sent back for resubmission. Budget review was sent back for resubmission.",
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
    expect(decided("approved")).toBe(
      "Ana Ruiz chose Approve on Approval. The case ended as approved.",
    );
    expect(decided("rejected")).toBe(
      "Ana Ruiz chose Approve on Approval. The case ended as rejected.",
    );
    expect(decided("closed")).toBe("Ana Ruiz chose Approve on Approval. The case ended as closed.");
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
            change({ kind: "removed", requirementId: "documents", byMigration: true }),
            change({ kind: "migrated", requirementIds: ["approval"], byMigration: true }),
          ],
        },
      }),
    ).toBe(
      "Kim Chen moved the case to Purchase request version 2. Security clearance and Legal review were added by the new version. Budget review and Quote were removed by the new version. Approval asks more under the new version.",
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
      "Ana Ruiz moved the case to Purchase request version 2. Approval and Legal review ask more under the new version.",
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
    ).toBe("Ana Ruiz added Security clearance: Data.");
    expect(
      say({
        command: "waive_requirement",
        requirement_id: "legal",
        reason: "Covered",
        detail: {
          changes: [change({ kind: "waived", requirementId: "legal", reason: "Covered" })],
        },
      }),
    ).toBe("Ana Ruiz waived Legal review: Covered.");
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

  it("names the Requirement from the definition, then from the spec it was added with, then by its id made readable", () => {
    expect(fields({}).requirement_name).toBeNull();
    expect(fields({ requirement_id: "legal" }).requirement_name).toBe("Legal review");
    expect(fields({ requirement_id: "security" }).requirement_name).toBe("Security clearance");
    expect(fields({ requirement_id: "custom" }).requirement_name).toBe("Custom");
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
      open_requirements_after: ["Approval", "Custom", "Legal review", "Security clearance"],
      milestone_names_after: ["Reviewed", "Submitted", "Custom"],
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
        milestones_before: ["reviewed"],
        milestones_after: ["submitted"],
      }),
    ).toBe(
      "Open: Approval, Budget review, and Legal review. Reached the Submitted milestone. Lost the Reviewed milestone.",
    );
  });

  it("says nothing is open and names Milestones lost", () => {
    expect(
      state({
        requirement_statuses_after: { legal: "waived", budget: "withdrawn" },
        milestones_before: ["submitted", "reviewed", "approved"],
        milestones_after: ["submitted"],
      }),
    ).toBe(
      "Nothing open. Reached the Submitted milestone. Lost the Reviewed and Approved milestones.",
    );
  });

  it("names several Milestones reached and falls back to their ids made readable", () => {
    expect(
      state({
        requirement_statuses_after: { legal: "open" },
        milestones_after: ["submitted", "custom"],
      }),
    ).toBe("Open: Legal review. Reached the Submitted and Custom milestones.");
    expect(
      state({
        requirement_statuses_after: {},
        milestones_before: ["custom"],
        milestones_after: [],
      }),
    ).toBe("Nothing open. Lost the custom milestone.");
  });
});

describe("sentenceActorIds", () => {
  it("names whom a reassignment asks and whom a remind reminded, never who changed a value", () => {
    const detail = {
      changes: [{ by: "kim" }],
      reassignment: { actor_ids: ["sam", "lee"] },
      reminded: { actor_ids: ["ana"] },
    } as unknown as HistoryEntryPublic["detail"];
    expect(sentenceActorIds(detail)).toEqual(["sam", "lee", "ana"]);
    expect(sentenceActorIds({ changes: [] } as unknown as HistoryEntryPublic["detail"])).toEqual(
      [],
    );
  });
});
