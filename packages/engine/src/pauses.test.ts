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

describe("where a pause ends (wave 7 review)", () => {
  const both = withRequirement("approval", {
    outcomes: [
      { name: "Approve", effect: "satisfies" },
      { name: "Return", effect: "returns", returns: ["documents", "legal"] },
      { name: "Reject", effect: "rejects" },
    ],
  } as Partial<Requirement>);
  const returnAt = (state: CaseState, when: string) =>
    ok(state, decide("approval", "Return", { rationale: "Out of date." }), actors.kim, day(when))
      .state;
  const back = (state: CaseState, when: string, version: string) => {
    const added = ok(
      state,
      {
        command: "add-evidence",
        evidenceId: `e-${version}`,
        kind: "document",
        requirementId: "documents",
        documentId: "doc-quote",
        documentVersionId: version,
        documentCurrentVersionId: version,
        documentTypeSlug: "quote",
      },
      actors.ana,
      day(when),
    );
    return ok(added.state, decide("documents", "Submit"), actors.ana, day(when)).state;
  };

  it("ends where the blocking ends, when a returned requirement stops applying", () => {
    let s = returnAt(reviewed({ definition: both }), "2026-05-02T09:00:00");
    expect(approval(s, day("2026-05-10T00:00:00"))?.dueSentence).toBe(
      "Its deadline is paused until Quote and justification is resubmitted and Legal review is decided again.",
    );
    // Legal stops applying on 20 May; Documents comes back on 21 May.
    s = ok(
      s,
      { command: "set-fact", attribute: "amount", value: 100 } as never,
      actors.kim,
      day("2026-05-20T00:00:00"),
    ).state;
    s = back(s, "2026-05-21T00:00:00", "v2");
    const a = approval(s, day("2026-05-21T01:00:00"));
    expect(a?.overdue).toBe(false);
    expect(a?.pausedSince).toBeUndefined();
    // 2 May 09:00 to 21 May 00:00 is 18 days and 15 hours: 19 whole days.
    expect(a?.dueOn).toBe("2026-05-30");
  });

  it("stays paused while a case that ended and reopened still waits", () => {
    let s = returnAt(reviewed(), "2026-05-02T09:00:00");
    s = ok(
      s,
      { command: "close-case", reason: "Paused." } as never,
      actors.kim,
      day("2026-05-03T09:00:00"),
    ).state;
    s = ok(
      s,
      { command: "reopen-case", reason: "Back.", changedAttributes: [] } as never,
      actors.kim,
      day("2026-05-04T09:00:00"),
    ).state;
    const a = approval(s, day("2026-05-30T00:00:00"));
    expect(a?.overdue).toBe(false);
    expect(a?.pausedSince).toBe("2026-05-02T09:00:00.000Z");
  });

  /** The reviews decided again after a resubmission, so Approval may decide. */
  const reviewedAgain = (state: CaseState, when: string) => {
    let s = state;
    for (const [id, by] of [
      ["budget", actors.sam],
      ["legal", actors.lee],
    ] as const) {
      const r = evaluate(s, day(when)).requirements.find((x) => x.id === id);
      if (r?.status === "satisfied") continue;
      const command = r?.status === "needs_reconfirmation" ? "Approve" : "Approve";
      s = ok(s, decide(id, command), by, day(when)).state;
    }
    return s;
  };

  it("adds each of several returns", () => {
    let s = returnAt(reviewed(), "2026-05-02T09:00:00");
    s = reviewedAgain(back(s, "2026-05-04T09:00:00", "v2"), "2026-05-04T10:00:00");
    s = returnAt(s, "2026-05-05T09:00:00");
    s = back(s, "2026-05-07T09:00:00", "v3");
    expect(approval(s, day("2026-05-07T10:00:00"))?.dueOn).toBe("2026-05-15");
  });

  it("counts whole working days held: 14 hours of one day count one, two minutes over midnight none", () => {
    const sameDay = back(returnAt(reviewed(), "2026-05-02T09:00:00"), "2026-05-02T23:00:00", "v2");
    expect(approval(sameDay, day("2026-05-03T00:00:00"))?.dueOn).toBe("2026-05-12");
    const midnight = back(returnAt(reviewed(), "2026-05-02T23:59:00"), "2026-05-03T00:01:00", "v2");
    expect(approval(midnight, day("2026-05-03T01:00:00"))?.dueOn).toBe("2026-05-11");
  });

  it("skips a weekend in the organization's calendar", () => {
    const weekdays = { timeZone: "UTC", workingDays: [1, 2, 3, 4, 5], holidays: "none" as const };
    // Friday 8 May 09:00 to Monday 11 May 09:00: 15 hours of Friday and 9 of Monday, one day.
    const s = back(
      returnAt(reviewed({ calendar: weekdays }), "2026-05-08T09:00:00"),
      "2026-05-11T09:00:00",
      "v2",
    );
    const before = approval(reviewed({ calendar: weekdays }), day("2026-05-08T08:00:00"));
    const after = approval(s, day("2026-05-11T10:00:00"));
    expect(before?.dueOn).toBe("2026-05-15");
    expect(after?.dueOn).toBe("2026-05-18");
  });

  it("ends when what was returned is waived", () => {
    let s = returnAt(reviewed(), "2026-05-02T09:00:00");
    s = ok(
      s,
      { command: "waive-requirement", requirementId: "documents", reason: "On file." },
      actors.kim,
      day("2026-05-04T09:00:00"),
    ).state;
    const a = approval(s, day("2026-05-04T10:00:00"));
    expect(a?.pausedSince).toBeUndefined();
    expect(a?.dueOn).toBe("2026-05-13");
  });

  it("starts again from a reopen of the returning requirement", () => {
    let s = returnAt(reviewed(), "2026-05-02T09:00:00");
    s = reviewedAgain(back(s, "2026-05-04T09:00:00", "v2"), "2026-05-04T10:00:00");
    s = ok(s, decide("approval", "Approve"), actors.kim, day("2026-05-05T09:00:00")).state;
    s = ok(
      s,
      { command: "reopen-case", reason: "Again.", changedAttributes: [] } as never,
      actors.kim,
      day("2026-05-06T08:00:00"),
    ).state;
    s = ok(
      s,
      { command: "reopen-requirement", requirementId: "approval", reason: "Recheck." },
      actors.kim,
      day("2026-05-06T09:00:00"),
    ).state;
    // Reset by the reopen: ten days from 6 May, the earlier pause gone with the earlier opening.
    expect(approval(s, day("2026-05-06T10:00:00"))?.dueOn).toBe("2026-05-16");
  });

  it("keeps an escalation made before the return once the moved deadline has passed", () => {
    const patch = {
      definition: withRequirement("approval", {
        escalation: { afterHours: 24, to: { role: "Finance lead" } },
      } as Partial<Requirement>),
      escalationEligibility: { approval: ["lee"] },
    };
    let s = returnAt(reviewed(patch), "2026-05-20T09:00:00");
    s = back(s, "2026-05-21T09:00:00", "v2");
    const a = approval(s, day("2026-05-21T10:00:00"));
    expect(a?.dueOn).toBe("2026-05-12");
    expect(a?.overdue).toBe(true);
  });
});
