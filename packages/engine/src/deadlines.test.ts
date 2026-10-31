import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import type { WorkingCalendar } from "./calendar.ts";
import { run, startCase } from "./commands/run.ts";
import { addCalendar, parseDay } from "./dates.ts";
import { definitionChanges } from "./definition-changes.ts";
import { definitionSentences } from "./definition-sentences.ts";
import { dueText } from "./evaluate/explain.ts";
import { asks, evaluate } from "./evaluate/index.ts";
import { disableConfirmation, removeConfirmation } from "./evaluate/names.ts";
import {
  names,
  purchaseRequest,
  references,
  withRequirement,
} from "./fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  decision,
  document,
  historyEntryOf,
  newYork,
  okAt,
} from "./fixtures/state.ts";
import { expectWritten, name, sampleNames } from "./fixtures/writing.ts";
import { type HistorySentenceEntry, historySentence } from "./history-sentence.ts";
import { desiredAssignments } from "./index.ts";
import { noticeLead } from "./notices.ts";
import type { Actor, CaseState, References } from "./state.ts";
import { verify } from "./verify.ts";

// Deadlines from a fact and escalation (docs/process-definition.md, Deadlines), on the purchase
// request: Budget review opens at(1), 1 May 2026 10:00 UTC.

const accepted = { slug: "accepted", name: "Audit accepted", type: "date" } as const;
const refs: References = {
  ...references,
  roles: [...references.roles, "Finance lead"],
  attributes: [...references.attributes, accepted],
};
const withNames = { ...names, attributes: { ...names.attributes, accepted: accepted.name } };

const budget = (patch: Partial<Requirement>, base = purchaseRequest): ProcessDefinition =>
  withRequirement("budget", { deadlineHours: undefined, ...patch }, base);
const fromAudit = budget({ deadlineFrom: { fact: "accepted", months: 6 } });

const submitted = (patch: Partial<CaseState> = {}) =>
  caseWith({
    definition: fromAudit,
    facts: { amount: 30000, accepted: "2026-03-31" },
    names: withNames,
    evidence: [
      document(2, "documents", "doc-quote", "v1"),
      document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
    ],
    decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
    lastSequence: 3,
    ...patch,
  });

const ok = okAt(at(10));
const of = (state: CaseState, when: Date, id = "budget", actor?: Actor, reader?: string) =>
  evaluate(state, when, actor, reader).requirements.find((r) => r.id === id);
const recheck = (state: CaseState, accepted: string | null, when = at(10)) =>
  ok(
    state,
    { command: "reevaluate", facts: { ...state.facts, accepted }, changedAttributes: ["accepted"] },
    actors.system,
    when,
  );
/** The sentence of a result's history entry, as `get-case-history` would render it. */
const sentenceOf = (r: ReturnType<typeof ok>, actorId = "system", timeFormat?: "12h") =>
  historySentence(historyEntryOf(r, actorId), {
    actors: names.actors,
    requirements: { budget: "Budget review" },
    milestones: {},
    attributes: withNames.attributes,
    outcomes: {},
    evidence: {},
    values: {},
    processVersions: {},
    ...(timeFormat ? { timeFormat } : {}),
  });

describe("deadlines from a fact", () => {
  it("counts a deadline in calendar months from a date fact, clamping to the month's last day", () => {
    const plus = (day: string, months: number, days = 0) =>
      addCalendar(parseDay(day) as Date, months, days)
        .toISOString()
        .slice(0, 10);
    expect(plus("2026-03-31", 6)).toBe("2026-09-30");
    expect(plus("2026-08-31", 6)).toBe("2027-02-28");
    expect(plus("2027-08-31", 6)).toBe("2028-02-29");
    expect(plus("2026-01-31", 1, 1)).toBe("2026-03-01");
    expect(plus("2026-11-15", 2, 20)).toBe("2027-02-04");
    for (const value of [
      "2026-02-30",
      "2026-13-01",
      "30 September 2026",
      "x2026-03-31",
      "2026-03-31T00:00:00Z",
      ["2026-03-31"],
    ])
      expect(parseDay(value)).toBeUndefined();
    const r = of(submitted(), at(2));
    expect(r?.dueOn).toBe("2026-09-30");
    expect(r?.dueSentence).toBe(
      "It is due on 30 September 2026, 6 months after Audit accepted (31 March 2026).",
    );
  });

  it("a 30 June year end is due 31 March, and 31 May is due 28 February", () => {
    const end = (day: string, monthEnd?: boolean) =>
      addCalendar(parseDay(day) as Date, 9, 0, monthEnd)
        .toISOString()
        .slice(0, 10);
    expect(end("2026-06-30", true)).toBe("2027-03-31");
    expect(end("2026-05-31", true)).toBe("2027-02-28");
    expect(end("2027-05-31", true)).toBe("2028-02-29");
    expect(end("2026-02-28", true)).toBe("2026-11-30");
    // A day that does not end its month keeps its day, and without the flag the day is clamped.
    expect(end("2026-06-15", true)).toBe("2027-03-15");
    expect(end("2026-06-15")).toBe("2027-03-15");
    expect(end("2026-06-30")).toBe("2027-03-30");
    // The days given are added after the month's end.
    expect(addCalendar(parseDay("2026-06-30") as Date, 1, 1, true).toISOString()).toMatch(
      /^2026-08-01/,
    );
    const yearEnd = budget({ deadlineFrom: { fact: "accepted", months: 9, monthEnd: true } });
    const r = of(
      submitted({ definition: yearEnd, facts: { amount: 1, accepted: "2026-06-30" } }),
      at(2),
    );
    expect([r?.dueOn, r?.dueSentence]).toEqual([
      "2027-03-31",
      "It is due on 31 March 2027, 9 months after Audit accepted (30 June 2026).",
    ]);
    expect(definitionSentences(yearEnd, refs).requirements.budget).toContain(
      "due 9 months after Audit accepted, from month end to month end.",
    );
  });

  it("falls due at the next midnight UTC", () => {
    const s = submitted();
    expect(of(s, at(2))?.dueAt).toBe("2026-10-01T00:00:00.000Z");
    expect(of(s, new Date("2026-10-01T00:00:00.000Z"))?.overdue).toBe(false);
    const late = of(s, new Date("2026-10-01T00:00:00.001Z"));
    expect(late?.overdue).toBe(true);
    expect(late?.dueSentence).toBe(
      "It was due on 30 September 2026, 6 months after Audit accepted (31 March 2026).",
    );
    expect(dueText(new Date("2026-10-01T00:00:00.000Z"), true)).toBe("Due 30 September 2026");
  });

  it("moves the deadline when the fact changes and drops it when cleared", () => {
    const moved = recheck(submitted(), "2026-02-28");
    expect(moved.changed).toBe(true);
    expect(moved.entry.detail.deadlines).toEqual([
      {
        requirement_id: "budget",
        due_at: "2026-08-29T00:00:00.000Z",
        due_on: "2026-08-28",
        was: { due_at: "2026-10-01T00:00:00.000Z", due_on: "2026-09-30" },
      },
    ]);
    expect(moved.timers).toEqual([
      { requirementId: "budget", kind: "due", at: new Date("2026-08-29T00:00:00.000Z") },
    ]);
    const cleared = recheck(moved.state, null);
    expect(cleared.entry.detail.deadlines).toEqual([
      {
        requirement_id: "budget",
        due_at: null,
        was: { due_at: "2026-08-29T00:00:00.000Z", due_on: "2026-08-28" },
      },
    ]);
    expect(cleared.timers).toEqual([]);
    expect(of(cleared.state, at(11))?.dueSentence).toBe(
      "It has no deadline until Audit accepted is set.",
    );
    // A fact that changes and leaves the day where it was moves nothing, so nothing is recorded.
    expect(recheck(submitted(), "2026-03-31").changed).toBe(false);
  });

  it("a return keeps a fact deadline, and reopen-requirement does not reset it", () => {
    const returning = budget(
      { deadlineFrom: { fact: "accepted", months: 6 } },
      withRequirement("approval", {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["budget"] },
        ],
      }),
    );
    const s = submitted({
      definition: returning,
      decisions: [
        decision(3, "documents", "ana", { outcome: "Submit" }),
        decision(4, "budget", "sam"),
        decision(5, "legal", "lee"),
      ],
      lastSequence: 5,
    });
    const back = ok(
      s,
      {
        command: "decide",
        requirementId: "approval",
        decisionId: "d-return",
        outcome: "Return",
        rationale: "Recheck the budget",
      },
      actors.kim,
      at(10),
    );
    expect(of(back.state, at(11))?.status).toBe("open");
    expect(of(back.state, at(11))?.dueOn).toBe("2026-09-30");
    expect(back.entry.detail.deadlines).toBeUndefined();
    const reopened = ok(
      s,
      { command: "reopen-requirement", requirementId: "budget", reason: "Recheck" },
      actors.kim,
      at(10),
    );
    expect(of(reopened.state, at(11))?.dueOn).toBe("2026-09-30");
    expect(reopened.entry.detail.deadlines).toBeUndefined();
  });

  it("a requirement a command makes overdue is told so as if its deadline had just passed", () => {
    const s = submitted({
      definition: withRequirement("approval", {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["budget"] },
        ],
      }),
      decisions: [
        decision(3, "documents", "ana", { outcome: "Submit" }),
        decision(4, "budget", "sam"),
        decision(5, "legal", "lee"),
      ],
      lastSequence: 5,
    });
    const back = ok(
      s,
      {
        command: "decide",
        requirementId: "approval",
        decisionId: "d-r",
        outcome: "Return",
        rationale: "Recheck",
      },
      actors.kim,
      at(80),
    );
    expect(of(back.state, at(80))?.overdue).toBe(true);
    expect(back.timers).toEqual([{ requirementId: "budget", kind: "due", at: at(73) }]);
    expect(back.entry.detail.deadlines).toBeUndefined();
  });

  it("a moved deadline is recorded with its sentence", () => {
    const moved = recheck(submitted(), "2026-02-28");
    expect(sentenceOf(moved)).toBe(
      "The steps were rechecked after Audit accepted changed. Budget review is now due on 28 August 2026, not 30 September 2026.",
    );
    expect(sentenceOf(recheck(moved.state, null))).toBe(
      "The steps were rechecked after Audit accepted changed. Budget review no longer has a deadline.",
    );
    const unset = submitted({ facts: { amount: 30000, accepted: null } });
    expect(sentenceOf(recheck(unset, "2026-03-31"))).toBe(
      "The steps were rechecked after Audit accepted changed. Budget review is now due on 30 September 2026.",
    );
    // `reopen-requirement` resets a deadline counted from the opening, and the history names the
    // instants, since it can move within a day.
    const hours = submitted({
      definition: purchaseRequest,
      decisions: [...submitted().decisions, decision(4, "budget", "sam")],
      lastSequence: 4,
    });
    const reopened = ok(
      hours,
      { command: "reopen-requirement", requirementId: "budget", reason: "Recheck" },
      actors.kim,
      at(5),
    );
    expect(sentenceOf(reopened, "kim")).toBe(
      "Kim Chen reopened Budget review: Recheck. Budget review is now due on 4 May 2026, 14:00 UTC, not 4 May 2026, 10:00 UTC.",
    );
    // On a 12-hour reader's clock (wave 7, review S11).
    expect(sentenceOf(reopened, "kim", "12h")).toBe(
      "Kim Chen reopened Budget review: Recheck. Budget review is now due on 4 May 2026, 2:00 pm UTC, not 4 May 2026, 10:00 am UTC.",
    );
  });

  it("a requirement opening sets its deadline and records no move", () => {
    const opened = submitted({ openedAt: {} });
    const r = ok(
      opened,
      { command: "set-fact", attribute: "amount", value: 40000 },
      actors.ana,
      at(10),
    );
    // Legal review and Approval open too, each due in business days, every day one without a calendar.
    expect(r.entry.detail.deadlines).toEqual([
      { requirement_id: "budget", due_at: "2026-10-01T00:00:00.000Z", due_on: "2026-09-30" },
      { requirement_id: "legal", due_at: "2026-05-07T00:00:00.000Z", due_on: "2026-05-06" },
      { requirement_id: "approval", due_at: "2026-05-12T00:00:00.000Z", due_on: "2026-05-11" },
    ]);
    expect(sentenceOf(r, "ana")).toBe("Ana Ruiz changed the case details.");
  });
});

describe("a recount onto another working calendar", () => {
  const recount = (state: CaseState, calendar: WorkingCalendar | null) =>
    run(
      state,
      { command: "reevaluate", facts: state.facts, changedAttributes: [], calendar },
      actors.system,
      at(10),
    );

  it("moves the open deadlines, records both calendars, and says so", () => {
    const r = recount(submitted(), newYork);
    if (!r.ok) throw new Error(r.refusal.message);
    expect(r.changed).toBe(true);
    expect(r.state.calendar).toEqual(newYork);
    expect(r.entry.detail.calendar).toEqual({ from: null, to: newYork });
    // Budget review keeps its day, 30 September, which now ends at midnight in New York.
    expect(sentenceOf(r)).toBe(
      "The open deadlines were counted again on the organization's working calendar. Deadlines now count in America/New_York, Monday to Friday, skipping US federal holidays. Before, they counted in UTC, every day, with no holidays. Legal is now due on 8 May 2026, not 6 May 2026. Approval is now due on 15 May 2026, not 11 May 2026.",
    );
    expect(r.entry.detail.deadlines?.map((d) => [d.requirement_id, d.due_at])).toEqual([
      ["budget", "2026-10-01T04:00:00.000Z"],
      ["legal", "2026-05-09T04:00:00.000Z"],
      ["approval", "2026-05-16T04:00:00.000Z"],
    ]);
  });

  it("records a recount that moves no deadline, and nothing onto the calendar it has", () => {
    const on = submitted({ calendar: newYork });
    const back = recount(on, null);
    expect(back.ok && back.entry.detail.calendar).toEqual({ from: newYork, to: null });
    expect(back.ok && "calendar" in back.state).toBe(false);
    const same = recount(on, { ...newYork, workingDays: [5, 4, 3, 2, 1] });
    expect(same.ok && same.changed).toBe(false);
  });
});

// Budget review is due at(73) and escalates to the Finance lead role 48 hours later, at(121).
const escalating = (patch: Partial<Requirement> = {}) =>
  budget({
    deadlineHours: 72,
    escalation: { afterHours: 48, to: { role: "Finance lead" } },
    ...patch,
  });
const late = (patch: Partial<CaseState> = {}) =>
  submitted({
    definition: escalating(),
    escalationEligibility: { budget: ["lee"] },
    ...patch,
  });

describe("escalation", () => {
  it("asks the escalation policy after the delay, changes no status, and records nothing", () => {
    const s = late();
    const before = of(s, at(120), "budget", actors.lee, "lee");
    expect(before).toMatchObject({
      status: "open",
      overdue: true,
      eligible: ["sam"],
      waitingOn: ["sam"],
      whyYouMayAct: null,
    });
    const after = of(s, at(121), "budget", actors.lee, "lee");
    expect(after).toMatchObject({
      status: "open",
      overdue: true,
      eligible: ["sam", "lee"],
      waitingOn: ["sam", "lee"],
      whyYouMayAct: "This step was escalated to you on 6 May 2026.",
    });
    expect(evaluate(s, at(121), actors.lee).actions).toContainEqual({
      command: "decide",
      requirementId: "budget",
      outcomes: ["Approve", "Return"],
      authority: "eligibility",
    });
    // Nothing is recorded: a re-evaluation at the escalation finds nothing changed.
    const quiet = run(
      s,
      { command: "reevaluate", facts: s.facts, changedAttributes: [] },
      actors.system,
      at(121),
    );
    expect(quiet.ok && quiet.changed).toBe(false);
    expect(quiet.ok && quiet.timers).toEqual([]);
    // The escalation is due once its deadline is; the command that sets it schedules both.
    const started = ok(
      submitted({ definition: escalating(), openedAt: {} }),
      { command: "set-fact", attribute: "amount", value: 40000 },
      actors.ana,
      at(10),
    );
    expect(started.timers).toEqual([
      { requirementId: "budget", kind: "escalate", at: at(130) },
      { requirementId: "budget", kind: "due", at: at(82) },
      { requirementId: "legal", kind: "due", at: new Date("2026-05-07T00:00:00.000Z") },
      { requirementId: "approval", kind: "due", at: new Date("2026-05-12T00:00:00.000Z") },
    ]);
  });

  it("a reset deadline resets the escalation", () => {
    const s = late({
      decisions: [...late().decisions, decision(4, "budget", "sam")],
      lastSequence: 4,
    });
    const reopened = ok(
      s,
      { command: "reopen-requirement", requirementId: "budget", reason: "Recheck" },
      actors.kim,
      at(130),
    );
    expect(of(reopened.state, at(131))?.eligible).toEqual(["sam"]);
    expect(reopened.timers).toEqual([
      { requirementId: "budget", kind: "escalate", at: at(250) },
      { requirementId: "budget", kind: "due", at: at(202) },
    ]);
  });

  it("an escalated Actor may not decide before the escalation is due", () => {
    const s = late();
    const decide = (when: Date) =>
      run(
        s,
        { command: "decide", requirementId: "budget", decisionId: "d-lee", outcome: "Approve" },
        actors.lee,
        when,
      );
    const early = decide(at(120));
    expect(early.ok ? null : early.refusal.code).toBe("not-eligible");
    expect(decide(at(121)).ok).toBe(true);
    expect(desiredAssignments(s, at(120)).filter((a) => a.via === "escalated")).toEqual([]);
  });

  it("an escalated decider is barred by separation of duties", () => {
    const s = submitted({
      definition: withRequirement("approval", {
        deadlineHours: 24,
        deadlineBusinessDays: undefined,
        escalation: { afterHours: 1, to: { role: "Finance lead" } },
      }),
      eligibility: { ...caseWith().eligibility, approval: ["kim"] },
      escalationEligibility: { approval: ["ana", "sam"] },
      decisions: [
        decision(3, "documents", "ana", { outcome: "Submit" }),
        decision(4, "budget", "sam"),
        decision(5, "legal", "lee"),
      ],
      lastSequence: 5,
    });
    const when = at(30);
    const approval = of(s, when, "approval");
    expect(approval?.eligible).toEqual(["kim", "sam"]);
    expect(approval?.barred.map((b) => b.actorId)).toEqual(["ana"]);
    const refused = run(
      s,
      { command: "decide", requirementId: "approval", decisionId: "d-ana", outcome: "Approve" },
      actors.ana,
      when,
    );
    expect(refused.ok ? null : refused.refusal.code).toBe("separation-of-duties");
    expect(
      desiredAssignments(s, when).find((a) => a.requirementId === "approval" && a.via),
    ).toEqual({
      requirementId: "approval",
      assigneeActorId: null,
      assigneeRole: "Finance lead",
      // Kim, whom the policy already asks, is left out of the escalation's pool.
      barredActorIds: ["ana", "kim"],
      dueAt: at(25),
      via: "escalated",
    });
  });

  it("a reassignment to someone the escalation added gives way to the policy once it lapses", () => {
    const s = late({
      definition: escalating({
        deadlineHours: undefined,
        deadlineFrom: { fact: "accepted", months: 6 },
      }),
    });
    const escalated = new Date("2026-10-04T00:00:00Z");
    const toLee = ok(
      s,
      { command: "reassign", requirementId: "budget", actorIds: ["lee"] },
      actors.kim,
      escalated,
    );
    expect(of(toLee.state, escalated)).toMatchObject({
      eligible: ["sam", "lee"],
      waitingOn: ["lee"],
    });
    // The deadline moves a year later, so the escalation lapses and Lee Park may no longer decide.
    const later = new Date("2026-10-05T00:00:00Z");
    const moved = recheck(toLee.state, "2027-03-31", later);
    expect(of(moved.state, later)).toMatchObject({
      eligible: ["sam"],
      waitingOn: ["sam"],
      explanation: expect.stringMatching(/^Waiting on Sam Lee\./),
    });
    expect(
      desiredAssignments(moved.state, later).filter((a) => a.requirementId === "budget"),
    ).toEqual([
      {
        requirementId: "budget",
        assigneeActorId: null,
        assigneeRole: "Finance",
        dueAt: expect.any(Date),
      },
    ]);
  });

  it("an escalation adds everyone it names whom the requirement does not ask", () => {
    // Budget review asks Sam Lee and Kim Chen, is reassigned to Sam Lee, and escalates to Kim Chen and Lee Park.
    const s = late({
      definition: escalating({
        escalation: { afterHours: 48, to: { members: ["kim@example.org", "lee@example.org"] } },
      }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "kim"] },
      escalationEligibility: { budget: ["kim", "lee"] },
    });
    const toSam = ok(
      s,
      { command: "reassign", requirementId: "budget", actorIds: ["sam"] },
      actors.kim,
      at(10),
    );
    expect(of(toSam.state, at(121))).toMatchObject({ waitingOn: ["sam", "kim", "lee"] });
    expect(
      desiredAssignments(toSam.state, at(121))
        .filter((a) => a.requirementId === "budget")
        .map((a) => [a.assigneeActorId, a.via]),
    ).toEqual([
      ["sam", undefined],
      ["kim", "escalated"],
      ["lee", "escalated"],
    ]);
  });

  it("two pools on one requirement are both asked", () => {
    const s = late();
    const pools = desiredAssignments(s, at(121)).filter((a) => a.requirementId === "budget");
    expect(pools).toEqual([
      { requirementId: "budget", assigneeActorId: null, assigneeRole: "Finance", dueAt: at(73) },
      {
        requirementId: "budget",
        assigneeActorId: null,
        assigneeRole: "Finance lead",
        barredActorIds: ["sam"],
        dueAt: at(73),
        via: "escalated",
      },
    ]);
    // An escalation to named Members asks each, less those the policy already asks.
    const named = late({
      definition: escalating({
        escalation: { afterHours: 48, to: { members: ["sam@example.org", "lee@example.org"] } },
      }),
      escalationEligibility: { budget: ["sam", "lee"] },
    });
    expect(
      desiredAssignments(named, at(121))
        .filter((a) => a.requirementId === "budget")
        .map((a) => [a.assigneeActorId, a.assigneeRole, a.via]),
    ).toEqual([
      [null, "Finance", undefined],
      ["lee", undefined, "escalated"],
    ]);
    // Sam, whom the policy already asks, is asked once, and told why as before.
    expect(of(named, at(121), "budget", actors.sam, "sam")).toMatchObject({
      eligible: ["sam", "lee"],
      waitingOn: ["sam", "lee"],
      whyYouMayAct: expect.stringMatching(/^You hold the Finance role/),
    });
  });
});

// Budget review opens on 31 May 2026, 2 months after Audit accepted, and is due 30 June 2026.
const opening = (patch: Partial<Requirement> = {}) =>
  budget({
    opensFrom: { fact: "accepted", months: 2 },
    deadlineFrom: { fact: "accepted", months: 3 },
    ...patch,
  });
const opensAt = new Date("2026-05-31T00:00:00Z");
/** A case whose Budget review has not opened, as its start leaves one whose day has not come. */
const waiting = (patch: Partial<CaseState> = {}) =>
  submitted({
    definition: opening(),
    openedAt: { documents: at(1), legal: at(1), approval: at(1) },
    ...patch,
  });
/** The `opens` timer's re-evaluation, which changes no fact. */
const opens = (state: CaseState, when = opensAt) =>
  ok(
    state,
    { command: "reevaluate", facts: state.facts, changedAttributes: [] },
    actors.system,
    when,
  );

describe("an opening day (2)", () => {
  it("holds a requirement blocked until its day, opening no assignment, and the command that sets its fact schedules the opening", () => {
    const s = waiting();
    expect(of(s, at(10))).toMatchObject({ status: "blocked", blockedBy: [] });
    expect(of(s, at(10))?.explanation).toBe("Budget review waits for 31 May 2026.");
    expect(desiredAssignments(s, at(10)).filter((a) => a.requirementId === "budget")).toEqual([]);
    // Its deadline from the fact reads while it waits.
    expect(of(s, at(10))?.dueSentence).toBe(
      "It is due on 30 June 2026, 3 months after Audit accepted (31 March 2026).",
    );
    const unset = waiting({ facts: { amount: 30000, accepted: null } });
    // A fact not set holds nothing back, so the requirement opens at once.
    expect(of(unset, at(10))).toMatchObject({ status: "open", waitingOn: ["sam"] });
    expect(
      recheck(waiting({ facts: { amount: 30000, accepted: null } }), "2026-03-31").timers,
    ).toEqual([
      { requirementId: "budget", kind: "opens", at: opensAt },
      { requirementId: "budget", kind: "due", at: new Date("2026-07-01T00:00:00Z") },
    ]);
    // A later fact moves the day, and the new day is scheduled.
    expect(recheck(s, "2026-04-30").timers).toContainEqual({
      requirementId: "budget",
      kind: "opens",
      at: new Date("2026-06-30T00:00:00Z"),
    });
  });

  it("records the opening once, on the opens timer's entry, which says so", () => {
    const opened = opens(waiting());
    expect(opened.changed).toBe(true);
    expect(opened.entry.detail.opened).toEqual([
      { requirement_id: "budget", at: opensAt.toISOString() },
    ]);
    expect(sentenceOf(opened)).toBe("Budget review opened.");
    expect(of(opened.state, opensAt)).toMatchObject({ status: "open", waitingOn: ["sam"] });
    // A second timer finds it open and writes nothing.
    expect(opens(opened.state, new Date(opensAt.getTime() + 1000)).changed).toBe(false);
  });

  it("stays open when its fact moves later after it opened, moving only its deadline", () => {
    const opened = opens(waiting()).state;
    const moved = recheck(opened, "2026-04-30", new Date("2026-06-02T10:00:00Z"));
    const r = of(moved.state, new Date("2026-06-02T10:00:00Z"));
    expect(r).toMatchObject({ status: "open", waitingOn: ["sam"], dueOn: "2026-07-30" });
    expect(moved.assignments.filter((a) => a.requirementId === "budget")).toHaveLength(1);
    expect(moved.timers.map((t) => t.kind)).toEqual(["due"]);
  });

  it("is neither overdue nor escalated while it waits, though its deadline has passed", () => {
    const s = waiting({
      definition: opening({
        opensFrom: { fact: "accepted", months: 5 },
        escalation: { afterHours: 48, to: { role: "Finance lead" } },
      }),
      escalationEligibility: { budget: ["lee"] },
    });
    const late = new Date("2026-08-15T10:00:00Z");
    expect(of(s, late)).toMatchObject({ status: "blocked", overdue: false, waitingOn: ["sam"] });
  });

  it("a moved opening day alone is a change, scheduling the new day", () => {
    const s = waiting({ definition: opening({ deadlineFrom: undefined }) });
    const moved = recheck(s, "2026-03-15");
    expect(moved.changed).toBe(true);
    expect(moved.timers).toEqual([
      { requirementId: "budget", kind: "opens", at: new Date("2026-05-15T00:00:00Z") },
    ]);
  });

  it("a migration that adds an opening day holds only the requirements that have not opened", () => {
    const s = submitted({
      facts: { amount: 20000, accepted: "2026-03-31" },
      openedAt: { documents: at(1), budget: at(1) },
    });
    const day = { opensFrom: { fact: "accepted", months: 2 } };
    const v2 = withRequirement("legal", day, opening());
    const migrated = ok(s, { command: "migrate-case", definition: v2 }, actors.kim, at(12)).state;
    expect(of(migrated, at(12))).toMatchObject({ status: "open", waitingOn: ["sam"] });
    const large = ok(
      migrated,
      {
        command: "reevaluate",
        facts: { ...migrated.facts, amount: 30000 },
        changedAttributes: ["amount"],
      },
      actors.system,
      at(13),
    ).state;
    expect(of(large, at(13), "legal")?.explanation).toBe("Legal review waits for 31 May 2026.");
  });

  it("a case started on or after the day opens the requirement at start", () => {
    const base = waiting();
    const start = (when: Date) =>
      startCase(
        {
          ...base,
          intake: { formId: "form", formResponseId: "response", evidenceId: "intake" },
        },
        actors.ana,
        when,
      ).state.openedAt.budget;
    expect(start(opensAt)).toEqual(opensAt);
    expect(start(at(10))).toBeUndefined();
  });

  it("counts a deadline in hours from the opening", () => {
    const s = waiting({ definition: opening({ deadlineFrom: undefined, deadlineHours: 72 }) });
    expect(of(s, at(10))?.dueAt).toBeUndefined();
    const opened = opens(s);
    expect(of(opened.state, opensAt)?.dueAt).toBe("2026-06-03T00:00:00.000Z");
    expect(opened.timers).toEqual([
      { requirementId: "budget", kind: "due", at: new Date("2026-06-03T00:00:00Z") },
    ]);
  });

  it("may be waived or removed before its day, since it waits on no requirement; reopened, it waits for its day again", () => {
    const waive = {
      command: "waive-requirement",
      requirementId: "budget",
      reason: "Excused.",
    } as const;
    const waived = ok(waiting(), waive, actors.kim);
    expect(of(waived.state, at(10))).toMatchObject({ status: "waived" });
    // Waiving it does not open it: nothing records "Budget review opened.", and no deadline counts.
    expect(waived.entry.detail.opened).toBeUndefined();
    expect(waived.state.openedAt.budget).toBeUndefined();
    expect(waived.timers).toEqual([]);
    // Reopened before its day, it waits for the day, and the day is scheduled again.
    const reopen = {
      command: "reopen-requirement",
      requirementId: "budget",
      reason: "Needed.",
    } as const;
    const early = ok(waived.state, reopen, actors.kim, at(11));
    expect(of(early.state, at(11))?.explanation).toBe("Budget review waits for 31 May 2026.");
    expect(early.state.openedAt.budget).toBeUndefined();
    expect(early.timers).toContainEqual({ requirementId: "budget", kind: "opens", at: opensAt });
    expect(sentenceOf(opens(early.state))).toBe("Budget review opened.");
    // Reopened after its day, it opens now.
    const late = ok(waived.state, reopen, actors.kim, opensAt);
    expect(of(late.state, opensAt)).toMatchObject({ status: "open", waitingOn: ["sam"] });
    expect(late.entry.detail.opened).toEqual([
      { requirement_id: "budget", at: opensAt.toISOString() },
    ]);
    const removed = ok(
      waiting(),
      { command: "remove-requirement", requirementId: "budget", reason: "Not this year." },
      actors.kim,
    );
    expect(of(removed.state, at(10))).toMatchObject({ status: "withdrawn" });
  });

  it("is still held by a dependency, which the refusal names without the day", () => {
    const unsubmitted = waiting({ decisions: [], lastSequence: 2 });
    expect(of(unsubmitted, at(10))?.explanation).toBe(
      "Budget review waits for Quote and 31 May 2026.",
    );
    const r = run(
      unsubmitted,
      { command: "waive-requirement", requirementId: "budget", reason: "x" },
      actors.kim,
      at(10),
    );
    expect(r.ok ? null : r.refusal.message).toBe(
      "Budget review cannot be waived while it waits for Quote.",
    );
  });
});

describe("deadlines and escalation in the definition's sentences", () => {
  it("says a deadline from a fact and an escalation, and their changes", () => {
    const d = escalating({
      deadlineHours: undefined,
      deadlineFrom: { fact: "accepted", months: 6, days: 10 },
    });
    expect(definitionSentences(d, refs).requirements.budget).toBe(
      "Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due 6 months and 10 days after Audit accepted, escalated to anyone with the Finance lead role 2 days after it is overdue.",
    );
    const yearEnd = {
      ...refs,
      attributes: [
        ...refs.attributes,
        { slug: "year-end", name: "Fiscal year end", type: "date" as const },
      ],
    };
    expect(
      definitionChanges(
        purchaseRequest,
        budget({ deadlineFrom: { fact: "year-end", months: 9 } }),
        yearEnd,
      ),
    ).toEqual(["Budget review is now due 9 months after Fiscal year end, not within 72 hours."]);
    expect(
      definitionChanges(purchaseRequest, withRequirement("budget", { deadlineHours: 48 }), refs),
    ).toEqual(["Budget review is now due within 48 hours, not 72."]);
    expect(
      definitionChanges(
        fromAudit,
        escalating({ deadlineHours: undefined, deadlineFrom: { fact: "accepted", months: 6 } }),
        refs,
      ),
    ).toEqual([
      "Budget review is now escalated to anyone with the Finance lead role 2 days after it is overdue.",
    ]);
    // Hours that are not whole days are said in hours, and a change of the month's end is a change.
    const late = (afterHours: number) =>
      escalating({ escalation: { afterHours, to: { role: "Finance lead" } } });
    expect(definitionChanges(late(48), late(36), refs)).toEqual([
      "Budget review is now escalated to anyone with the Finance lead role 36 hours after it is overdue.",
    ]);
    expect(definitionChanges(late(36), late(720), refs)).toEqual([
      "Budget review is now escalated to anyone with the Finance lead role 30 days after it is overdue.",
    ]);
    expect(
      definitionChanges(
        budget({ deadlineFrom: { fact: "year-end", months: 9 } }),
        budget({ deadlineFrom: { fact: "year-end", months: 9, monthEnd: true } }),
        yearEnd,
      ),
    ).toEqual([
      "Budget review is now due 9 months after Fiscal year end, from month end to month end, not 9 months after Fiscal year end.",
    ]);
    expect(definitionChanges(escalating(), budget({ deadlineHours: 72 }), refs)).toEqual([
      "Budget review no longer escalates.",
    ]);
  });
});

describe("verification of deadlines from a fact and escalation", () => {
  const visits = { slug: "visits", name: "Site visits", type: "date", multiValue: true } as const;
  const escalating = (patch: Partial<Requirement> = {}) =>
    budget({
      deadlineHours: 72,
      escalation: { afterHours: 48, to: { role: "Finance lead" } },
      ...patch,
    });
  const found = (definition: ProcessDefinition, code: string) =>
    verify(definition, { ...refs, attributes: [...refs.attributes, visits] })
      .findings.filter((f) => f.code === code)
      .map((f) => [f.level, f.message]);

  it("deadline-fact-type", () => {
    expect(
      found(budget({ deadlineFrom: { fact: "vendor", months: 6 } }), "deadline-fact-type"),
    ).toEqual([
      ["blocking", "Budget review counts its deadline from Vendor, which is not a date."],
    ]);
    expect(
      found(budget({ deadlineFrom: { fact: "visits", months: 6 } }), "deadline-fact-type"),
    ).toEqual([
      [
        "blocking",
        "Budget review counts its deadline from Site visits, which holds several dates.",
      ],
    ]);
    expect(found(fromAudit, "deadline-fact-type")).toEqual([]);
  });

  it("deadline-twice", () => {
    expect(
      found(
        budget({ deadlineHours: 72, deadlineFrom: { fact: "accepted", months: 6 } }),
        "deadline-twice",
      ),
    ).toEqual([["blocking", "Budget review has two deadlines. Keep one."]]);
    // A deadline in business days is a deadline too.
    expect(found(budget({ deadlineBusinessDays: 3, deadlineHours: 24 }), "deadline-twice")).toEqual(
      [["blocking", "Budget review has two deadlines. Keep one."]],
    );
    expect(found(fromAudit, "deadline-twice")).toEqual([]);
  });

  it("deadline-empty", () => {
    expect(
      found(budget({ deadlineFrom: { fact: "accepted", months: 0 } }), "deadline-empty"),
    ).toEqual([
      ["blocking", "Budget review counts its deadline from Audit accepted but adds no time to it."],
    ]);
    expect(found(fromAudit, "deadline-empty")).toEqual([]);
    expect(
      found(budget({ deadlineFrom: { fact: "accepted", days: 1 } }), "deadline-empty"),
    ).toEqual([]);
  });

  it("opens-fact-type", () => {
    expect(found(budget({ opensFrom: { fact: "vendor", months: 6 } }), "opens-fact-type")).toEqual([
      ["blocking", "Budget review counts its opening day from Vendor, which is not a date."],
    ]);
    expect(found(budget({ opensFrom: { fact: "visits", days: 1 } }), "opens-fact-type")).toEqual([
      [
        "blocking",
        "Budget review counts its opening day from Site visits, which holds several dates.",
      ],
    ]);
    expect(found(opening(), "opens-fact-type")).toEqual([]);
  });

  it("opens-after-deadline", () => {
    const after = (opensFrom: Requirement["opensFrom"], patch: Partial<Requirement> = {}) =>
      found(opening({ opensFrom, ...patch }), "opens-after-deadline");
    expect(after({ fact: "accepted", months: 3, days: 1 })).toEqual([
      ["blocking", "Budget review opens after it is due, so it is overdue the day it opens."],
    ]);
    // Later on some days: 4 months against 3 months and 29 days, from 31 January; a month's end
    // against its day, from 28 February.
    const due = (d: Requirement["deadlineFrom"]) => ({ deadlineFrom: d });
    expect(
      after({ fact: "accepted", months: 4 }, due({ fact: "accepted", months: 3, days: 29 })),
    ).toHaveLength(1);
    expect(
      after({ fact: "accepted", months: 3, monthEnd: true }, due({ fact: "accepted", months: 3 })),
    ).toHaveLength(1);
    // Later only from start days the 1st to the 27th stand for, or past 2025: 2 months and 29 days
    // from 1 December 2024 opens 2 March, due 1 March; 1,461 days against 48 months, around 2100,
    // a century year that is not a leap year.
    expect(
      after({ fact: "accepted", months: 2, days: 29 }, due({ fact: "accepted", months: 3 })),
    ).toHaveLength(1);
    expect(
      after({ fact: "accepted", days: 1461 }, due({ fact: "accepted", months: 48 })),
    ).toHaveLength(1);
    // The day it is due, and the template's quarters, are not refused; nor is another fact.
    expect(after({ fact: "accepted", months: 3 })).toEqual([]);
    expect(
      after({ fact: "accepted", months: 6 }, due({ fact: "accepted", months: 6, days: 29 })),
    ).toEqual([]);
    const yearEnd = { slug: "year-end", name: "Fiscal year end", type: "date" } as const;
    expect(
      verify(opening({ opensFrom: { fact: "year-end", months: 4 } }), {
        ...refs,
        attributes: [...refs.attributes, yearEnd],
      }).findings.filter((f) => f.code === "opens-after-deadline"),
    ).toEqual([]);
    expect(
      found(
        opening({
          opensFrom: { fact: "accepted", months: 4 },
          deadlineFrom: undefined,
          deadlineHours: 1,
        }),
        "opens-after-deadline",
      ),
    ).toEqual([]);
    expect(verify(opening(), refs).blocking).toBe(false);
  });

  it("escalation-without-deadline", () => {
    expect(
      found(
        budget({ escalation: { afterHours: 48, to: { role: "Finance lead" } } }),
        "escalation-without-deadline",
      ),
    ).toEqual([["blocking", "Budget review escalates after its deadline but has none."]]);
    expect(found(escalating(), "escalation-without-deadline")).toEqual([]);
    // An escalation counts a deadline in business days.
    const inBusinessDays = escalating({ deadlineHours: undefined, deadlineBusinessDays: 3 });
    expect(found(inBusinessDays, "escalation-without-deadline")).toEqual([]);
  });

  it("escalation-under-all", () => {
    const all = escalating({
      assignment: { members: ["sam@example.org"] },
      satisfiedBy: { all: true },
    });
    expect(found(all, "escalation-under-all")).toEqual([
      [
        "blocking",
        "Budget review escalates, but asks everyone it names, so no one it adds can decide it.",
      ],
    ]);
    expect(found(escalating(), "escalation-under-all")).toEqual([]);
  });

  it("escalation-to-same", () => {
    expect(
      found(
        escalating({ escalation: { afterHours: 48, to: { role: "Finance" } } }),
        "escalation-to-same",
      ),
    ).toEqual([["warning", "Budget review escalates to the people it already asks."]]);
    expect(found(escalating(), "escalation-to-same")).toEqual([]);
  });

  it("unknown-reference and unsatisfiable reach the fact and the escalation", () => {
    expect(
      found(
        budget({
          deadlineFrom: { fact: "closing", months: 6 },
          escalation: { afterHours: 1, to: { role: "Board" } },
        }),
        "unknown-reference",
      ),
    ).toEqual([
      ["blocking", "Budget review refers to closing, which does not exist."],
      ["blocking", "Budget review refers to Board, which does not exist."],
    ]);
    expect(
      found(
        escalating({ escalation: { afterHours: 1, to: { members: ["kim@example.org"] } } }),
        "unknown-reference",
      ),
    ).toEqual([["blocking", "Budget review refers to kim@example.org, which does not exist."]]);
    expect(
      found(escalating({ escalation: { afterHours: 1, to: { members: [] } } }), "unsatisfiable"),
    ).toEqual([["blocking", "Budget review can never be satisfied: its escalation asks no one."]]);
    expect(verify(escalating(), refs).blocking).toBe(false);
  });
});

describe("how deadlines, escalations, and opening days are said", () => {
  it("writes the sentences of deadlines from a fact and of escalation by the rules", () => {
    const fact = { slug: "accepted", name: name.attribute, type: "date" as const };
    const refs = {
      ...references,
      roles: [...references.roles, name.role],
      attributes: [...references.attributes, fact],
    };
    const due = (patch: Partial<Requirement>) =>
      withRequirement("budget", { deadlineHours: undefined, ...patch });
    const fromFact = due({
      deadlineFrom: { fact: "accepted", months: 6, days: 1 },
      escalation: { afterHours: 48, to: { role: name.role } },
    });
    const definition = definitionSentences(fromFact, refs).requirements.budget as string;
    const changes = [
      ...definitionChanges(purchaseRequest, fromFact, refs),
      ...definitionChanges(fromFact, purchaseRequest, refs),
      ...definitionChanges(fromFact, due({ deadlineFrom: { fact: "accepted", days: 3 } }), refs),
    ];
    const s = caseWith({
      definition: fromFact,
      facts: { amount: 30000, accepted: "2026-03-31" },
      names: { ...names, attributes: { ...names.attributes, accepted: name.attribute } },
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      escalationEligibility: { budget: ["lee"] },
      lastSequence: 3,
    });
    const budgetOf = (state: CaseState, when: Date) =>
      evaluate(state, when, actors.lee, "lee").requirements.find((r) => r.id === "budget");
    const unset = { ...s, facts: { ...s.facts, accepted: null } };
    const escalated = budgetOf(s, new Date("2026-10-05T00:00:00Z"));
    const evaluated = [
      budgetOf(s, at(2))?.dueSentence,
      escalated?.dueSentence,
      escalated?.whyYouMayAct,
      budgetOf(unset, at(2))?.dueSentence,
    ];
    const entry = (deadlines: NonNullable<HistorySentenceEntry["detail"]["deadlines"]>) =>
      historySentence(
        {
          command: "reevaluate",
          process_version_id: "pv1",
          requirement_id: null,
          decision_id: null,
          attribute_value_id: null,
          actor_id: "system",
          authority: "system",
          on_behalf_of_actor_id: null,
          channel: "system",
          reason: null,
          milestones_before: [],
          milestones_after: [],
          open_requirements_after: [],
          milestone_names_after: [],
          evidence_ids: [],
          detail: { changes: [], changed_attributes: ["accepted"], deadlines },
        },
        {
          actors: {},
          requirements: { budget: name.requirement },
          milestones: {},
          attributes: { accepted: name.attribute },
          outcomes: {},
          evidence: {},
          values: {},
          processVersions: {},
        },
      );
    const was = { due_at: "2026-09-01T00:00:00.000Z", due_on: "2026-08-31" };
    const history = [
      entry([
        { requirement_id: "budget", due_at: "2026-10-01T00:00:00.000Z", due_on: "2026-09-30", was },
      ]),
      entry([{ requirement_id: "budget", due_at: null, was }]),
      entry([
        { requirement_id: "budget", due_at: "2026-05-04T10:00:00.000Z", was: { due_at: null } },
      ]),
    ];
    const sentences = [
      definition,
      ...changes,
      ...(evaluated as string[]),
      ...history,
      ...noticeLead("assigned", { requirement: name.requirement, caseNumber: 4, escalated: true }),
    ];
    expect(sentences).toEqual([
      `Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, due 6 months and 1 day after ${name.attribute}, escalated to anyone with the ${name.role} role 2 days after it is overdue.`,
      `Budget review is now due 6 months and 1 day after ${name.attribute}, not within 72 hours.`,
      `Budget review is now escalated to anyone with the ${name.role} role 2 days after it is overdue.`,
      `Budget review is now due within 72 hours, not 6 months and 1 day after ${name.attribute}.`,
      "Budget review no longer escalates.",
      `Budget review is now due 3 days after ${name.attribute}, not 6 months and 1 day after ${name.attribute}.`,
      "Budget review no longer escalates.",
      `It is due on 1 October 2026, 6 months and 1 day after ${name.attribute} (31 March 2026).`,
      `It was due on 1 October 2026, 6 months and 1 day after ${name.attribute} (31 March 2026).`,
      "This requirement was escalated to you on 4 October 2026.",
      `It has no deadline until ${name.attribute} is set.`,
      `The requirements were rechecked after ${name.attribute} changed. ${name.requirement} is now due on 30 September 2026, not 31 August 2026.`,
      `The requirements were rechecked after ${name.attribute} changed. ${name.requirement} no longer has a deadline.`,
      `The requirements were rechecked after ${name.attribute} changed. ${name.requirement} is now due on 4 May 2026, 10:00 UTC.`,
      `${name.requirement} is overdue and was escalated to you.`,
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      "Budget review",
      "Quote",
      "Procurement policy",
      "Finance",
    ]);
  });
  it("writes the sentences of an opening day and of Disable's confirmation by the rules (2)", () => {
    const fact = { slug: "accepted", name: name.attribute, type: "date" as const };
    const refs = { ...references, attributes: [...references.attributes, fact] };
    const opening = withRequirement("budget", {
      opensFrom: { fact: "accepted", months: 6 },
      deadlineHours: undefined,
      deadlineFrom: { fact: "accepted", months: 7 },
    });
    const s = caseWith({
      definition: opening,
      facts: { amount: 30000, accepted: "2026-03-31" },
      names: { ...names, attributes: { ...names.attributes, accepted: name.attribute } },
      evidence: [
        document(2, "documents", "doc-quote", "v1"),
        document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
      ],
      decisions: [decision(3, "documents", "ana", { outcome: "Submit" })],
      lastSequence: 3,
      openedAt: { documents: at(1) },
    });
    const onDay = withRequirement("budget", { opensFrom: { fact: "accepted" } });
    const budget = evaluate(s, at(4), actors.sam, "sam").requirements.find(
      (r) => r.id === "budget",
    );
    const sentences = [
      definitionSentences(opening, refs).requirements.budget as string,
      ...definitionChanges(purchaseRequest, opening, refs),
      ...definitionChanges(opening, purchaseRequest, refs),
      definitionSentences(onDay, refs).requirements.budget as string,
      ...definitionChanges(purchaseRequest, onDay, refs),
      budget?.explanation as string,
      asks(s, at(4), actors.sam).get("budget")?.ask as string,
      disableConfirmation("Dana Reyes", 2, 2),
      disableConfirmation("Dana Reyes", 1, 1),
      disableConfirmation("Dana Reyes", 3, 1),
      disableConfirmation("Dana Reyes", 2, 0),
      disableConfirmation("Dana Reyes", 0, 0),
      removeConfirmation("Riley Requester", {
        open_cases: 3,
        unasked_cases: 1,
        webhooks: 0,
        chat_accounts: 0,
      }),
      removeConfirmation("Riley Requester", {
        open_cases: 1,
        unasked_cases: 0,
        webhooks: 2,
        chat_accounts: 1,
      }),
      removeConfirmation("Riley Requester", {
        open_cases: 0,
        unasked_cases: 0,
        webhooks: 1,
        chat_accounts: 2,
      }),
    ];
    expect(budget?.status).toBe("blocked");
    expect(sentences).toEqual([
      `Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, opening 6 months after ${name.attribute}, due 7 months after ${name.attribute}.`,
      `Budget review is now due 7 months after ${name.attribute}, not within 72 hours.`,
      `Budget review now opens 6 months after ${name.attribute}.`,
      `Budget review is now due within 72 hours, not 7 months after ${name.attribute}.`,
      "Budget review no longer waits for an opening day.",
      `Budget review: a review by anyone with the Finance role, after Quote, under Procurement policy, by someone other than whoever submitted the case, opening on ${name.attribute}, due within 72 hours.`,
      `Budget review now opens on ${name.attribute}.`,
      "Budget review waits for 30 September 2026.",
      "Budget review waits for 30 September 2026.",
      "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them wait on no one until someone else is invited.",
      "Disable Dana Reyes. Their links stop working, and the open case that asks them waits on no one until someone else is invited.",
      "Disable Dana Reyes. Their links stop working, and 1 of the 3 open cases that ask them waits on no one until someone else is invited.",
      "Disable Dana Reyes. Their links stop working, and the 2 open cases that ask them still ask someone else.",
      "Disable Dana Reyes. Their links stop working, and no open case asks them.",
      "Riley Requester can no longer sign in, and 1 of the 3 open cases waiting on them waits on no one until someone else holds the role.",
      "Riley Requester can no longer sign in, and the open case waiting on them still waits on someone else. Their 2 webhooks stop. Their chat account stops deciding for them.",
      "Riley Requester can no longer sign in, and no open case waits on them. Their webhook stops. Their chat accounts stop deciding for them.",
    ]);
    expectWritten(sentences, [
      ...sampleNames,
      "Budget review",
      "Quote",
      "Procurement policy",
      "Finance",
      "Dana Reyes",
    ]);
  });
});
