import type { Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import { evaluate } from "./evaluate/index.ts";
import { withRequirement } from "./fixtures/purchase-request.ts";
import { actors, at, caseWith, decide, decision, document, okAt } from "./fixtures/state.ts";
import type { CaseState } from "./state.ts";

// A Return pauses the returning Requirement's deadline until what it returned is back (owner
// decision 2026-10-21; docs/process-definition.md, Deadlines). Approval opens at(1), 1 May 2026
// 10:00 UTC, and is due in 10 business days: the end of 11 May, every day a working day in UTC.

const day = (iso: string) => new Date(`${iso}Z`);
const ok = okAt(at(10));

const reviewed = (patch: Partial<CaseState> = {}) =>
  caseWith({
    evidence: [
      document(2, "documents", "doc-quote", "v1"),
      document(3, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
    ],
    decisions: [
      decision(4, "documents", "ana", { outcome: "Submit" }),
      decision(5, "budget", "sam"),
      decision(6, "legal", "lee"),
    ],
    lastSequence: 6,
    ...patch,
  });

const approval = (state: CaseState, when: Date) =>
  evaluate(state, when).requirements.find((r) => r.id === "approval");

/** Approval returned on 2 May at 09:00, the case with the requester from then. */
const returned = (patch: Partial<CaseState> = {}) =>
  ok(
    reviewed(patch),
    decide("approval", "Return", { rationale: "The quote is out of date." }),
    actors.kim,
    day("2026-05-02T09:00:00"),
  );

/** The requester's new quote and resubmission on `when`. */
const resubmitted = (state: CaseState, when: Date) => {
  const added = ok(
    state,
    {
      command: "add-evidence",
      evidenceId: "e-new",
      kind: "document",
      requirementId: "documents",
      documentId: "doc-quote",
      documentVersionId: "v2",
      documentCurrentVersionId: "v2",
      documentTypeSlug: "quote",
    },
    actors.ana,
    when,
  );
  return ok(added.state, decide("documents", "Submit"), actors.ana, when);
};

describe("a deadline paused by a Return", () => {
  it("stops counting while the returned requirement waits, and says so", () => {
    const back = returned();
    expect(approval(reviewed(), day("2026-05-02T08:00:00"))).toMatchObject({
      dueAt: "2026-05-12T00:00:00.000Z",
      dueOn: "2026-05-11",
    });
    const paused = approval(back.state, day("2026-05-20T12:00:00"));
    expect(paused).toMatchObject({
      status: "blocked",
      overdue: false,
      pausedSince: "2026-05-02T09:00:00.000Z",
      dueSentence: "Its deadline is paused until Quote and justification is resubmitted.",
    });
    // Its checklist's deadline line holds while the pause runs.
    expect(paused?.checklist.find((l) => l.kind === "deadline")).toEqual({
      kind: "deadline",
      met: true,
      sentence: "Its deadline is paused until Quote and justification is resubmitted.",
    });
  });

  it("moves later by the working days the requester held it, once it is back", () => {
    const back = resubmitted(returned().state, day("2026-05-05T15:00:00"));
    // 2, 3, and 4 May were the requester's: Approval is due three days later.
    expect(approval(back.state, day("2026-05-05T16:00:00"))).toMatchObject({
      dueAt: "2026-05-15T00:00:00.000Z",
      dueOn: "2026-05-14",
      overdue: false,
    });
    expect(back.entry.detail.deadlines).toContainEqual({
      requirement_id: "approval",
      due_at: "2026-05-15T00:00:00.000Z",
      due_on: "2026-05-14",
      was: { due_at: "2026-05-12T00:00:00.000Z", due_on: "2026-05-11" },
    });
    expect(back.timers).toContainEqual({
      requirementId: "approval",
      kind: "due",
      at: new Date("2026-05-15T00:00:00.000Z"),
    });
    // Overdue only past the moved deadline.
    expect(approval(back.state, day("2026-05-14T23:00:00"))?.overdue).toBe(false);
    expect(approval(back.state, day("2026-05-15T01:00:00"))?.overdue).toBe(true);
  });

  it("is a read of the history: as of an instant inside the pause it runs, after it it has ended", () => {
    const first = returned();
    const back = resubmitted(first.state, day("2026-05-05T15:00:00"));
    // The state as it stood before the resubmission reads the pause as running whenever it is read.
    expect(approval(first.state, day("2026-06-30T00:00:00"))?.pausedSince).toBe(
      "2026-05-02T09:00:00.000Z",
    );
    const twice = [approval(back.state, at(200)), approval(back.state, at(200))];
    expect(twice[0]).toEqual(twice[1]);
    expect(twice[0]?.pausedSince).toBeUndefined();
  });

  it("pauses a deadline in hours by the time it lasted", () => {
    const inHours = withRequirement("approval", {
      deadlineBusinessDays: undefined,
      deadlineHours: 240,
    } as Partial<Requirement>);
    const back = resubmitted(returned({ definition: inHours }).state, day("2026-05-02T21:00:00"));
    // Due 11 May 10:00, plus the 12 hours the requester held it.
    expect(approval(back.state, day("2026-05-03T00:00:00"))?.dueAt).toBe(
      "2026-05-11T22:00:00.000Z",
    );
  });

  it("never pauses a deadline counted from a fact, a day set outside the case", () => {
    const fromFact = withRequirement("approval", {
      deadlineBusinessDays: undefined,
      deadlineFrom: { fact: "accepted", months: 0, days: 3 },
    } as Partial<Requirement>);
    const back = returned({
      definition: fromFact,
      facts: { amount: 30000, accepted: "2026-05-01" },
    });
    const a = approval(back.state, day("2026-05-10T00:00:00"));
    expect(a?.pausedSince).toBeUndefined();
    expect(a?.overdue).toBe(true);
  });

  it("does not escalate while paused", () => {
    const escalating = withRequirement("approval", {
      escalation: { afterHours: 24, to: { role: "Finance lead" } },
    } as Partial<Requirement>);
    const patch = { definition: escalating, escalationEligibility: { approval: ["lee"] } };
    const when = day("2026-05-20T00:00:00");
    // Without the Return it escalates a day after its deadline, 13 May.
    expect(approval(reviewed(patch), when)?.waitingOn).toContain("lee");
    expect(approval(returned(patch).state, when)?.waitingOn).not.toContain("lee");
  });
});
