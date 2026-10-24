import type { ProcessDefinition, RequirementStatus } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  type CaseRun,
  type DraftFate,
  decideSpans,
  kindsOf,
  measuresOf,
  type ScanEntry,
  type ScanVersion,
  satisfySpans,
  stageTime,
} from "./measures.ts";

/**
 * The baseline measures on fixed histories (docs/assisted-submission.md, Process health,
 * Measures): spans to decide, judgements, returns, evidence opened first, and pages cited, each
 * in its window, and the Drafts resolved in it with their hours from drafted to resolved.
 */
const HOUR = 3_600_000;
const at = (hours: number) => new Date(hours * HOUR);
type Statuses = Record<string, RequirementStatus>;

/** One entry `hours` in, moving statuses from `before` to `after`. */
function entry(hours: number, before: Statuses, after: Statuses, patch: Partial<ScanEntry> = {}) {
  return {
    history_id: `h${hours}`,
    case_id: "c1",
    sequence: 0,
    occurred_at: at(hours),
    command: "decide",
    process_version_id: "v1",
    requirement_id: null,
    actor_kind: "member",
    authority: "assignee",
    check_run_ids: [],
    check_overrides: [],
    milestones_before: [],
    milestones_after: [],
    requirement_statuses_before: before,
    requirement_statuses_after: after,
    detail: { changes: [] },
    effect: null,
    asks: null,
    names_document: true,
    opened_evidence: false,
    cites_page: false,
    ...patch,
  } satisfies ScanEntry;
}
const decision = (
  requirementId: string,
  effect: NonNullable<ScanEntry["effect"]>,
  patch: Partial<ScanEntry> = {},
): Partial<ScanEntry> => ({ requirement_id: requirementId, effect, ...patch });
const returned = (requirementId: string): Partial<ScanEntry> => ({
  detail: {
    changes: [
      {
        kind: "returned",
        requirementId,
        byRequirementId: "review",
        decisionId: "d",
        sequence: 0,
        at: "1970-01-01T00:00:00.000Z",
        by: "a",
      },
    ],
  },
});

const definition = {
  requirements: [
    { id: "documents", kind: "submission" },
    { id: "review", kind: "review" },
    { id: "approval", kind: "approval" },
  ],
} as unknown as ProcessDefinition;
const version: ScanVersion = { id: "v1", version_number: 1, definition };
const kindOf = kindsOf(new Map([["v1", version]]));
const run = (entries: ScanEntry[]): CaseRun => ({
  entries,
  version,
  spans: decideSpans(entries),
});
const all = { from: -Infinity, to: Infinity };
const spansOf = (entries: ScanEntry[], id: string) =>
  decideSpans(entries)
    .filter((s) => s.requirementId === id)
    .map((s) => s.ms / HOUR);

describe("spans to decide", () => {
  it("runs from opened to a person's decision, and opens again at a decision that leaves it pending", () => {
    const entries = [
      entry(0, {}, { review: "open" }),
      entry(3, { review: "open" }, { review: "open" }, decision("review", "returns")),
      entry(7, { review: "open" }, { review: "satisfied" }, decision("review", "satisfies")),
    ];
    expect(spansOf(entries, "review")).toEqual([3, 4]);
  });

  it("leaves out the time a Return held the case, as its paused deadline does (wave 7)", () => {
    const entries = [
      entry(0, {}, { review: "open" }),
      // The reviewer returns at 3; the case is the requester's until it comes back at 50.
      entry(3, { review: "open" }, { review: "blocked" }, decision("review", "returns")),
      entry(50, { review: "blocked" }, { review: "open" }),
      entry(52, { review: "open" }, { review: "satisfied" }, decision("review", "satisfies")),
    ];
    expect(spansOf(entries, "review")).toEqual([3, 2]);
  });

  it("counts a time blocked in between, and starts again only when it opens after a decision", () => {
    const entries = [
      entry(0, {}, { review: "open" }),
      entry(1, { review: "open" }, { review: "blocked" }),
      entry(4, { review: "blocked" }, { review: "open" }),
      entry(6, { review: "open" }, { review: "blocked" }, decision("review", "returns")),
      entry(9, { review: "blocked" }, { review: "open" }),
      entry(10, { review: "open" }, { review: "satisfied" }, decision("review", "satisfies")),
    ];
    expect(spansOf(entries, "review")).toEqual([6, 1]);
  });

  it("drops a span a check decided, or that was waived, and counts from the instant it opened", () => {
    const entries = [
      entry(0, {}, { review: "open", approval: "open" }),
      entry(
        2,
        { review: "open" },
        { review: "satisfied" },
        decision("review", "satisfies", { actor_kind: "check" }),
      ),
      entry(3, { approval: "open" }, { approval: "waived" }),
      entry(
        5,
        { approval: "waived" },
        { approval: "open" },
        {
          detail: {
            changes: [],
            opened: [{ requirement_id: "approval", at: at(4).toISOString() }],
          },
        },
      ),
      entry(8, { approval: "open" }, { approval: "satisfied" }, decision("approval", "satisfies")),
    ];
    expect(spansOf(entries, "review")).toEqual([]);
    expect(spansOf(entries, "approval")).toEqual([4]);
  });
});

describe("measures", () => {
  const first = run([
    entry(0, {}, { documents: "open" }),
    entry(
      1,
      { documents: "open" },
      { documents: "satisfied", review: "open" },
      {
        ...decision("documents", "satisfies"),
      },
    ),
    entry(
      4,
      { review: "open" },
      { documents: "open", review: "blocked" },
      {
        ...decision("review", "returns"),
        ...returned("documents"),
      },
    ),
    entry(
      5,
      { documents: "open" },
      { documents: "satisfied", review: "open" },
      {
        ...decision("documents", "satisfies"),
      },
    ),
    entry(
      11,
      { review: "open" },
      { review: "satisfied", approval: "open" },
      {
        ...decision("review", "satisfies", { cites_page: true, opened_evidence: true }),
      },
    ),
    entry(
      31,
      { approval: "open" },
      { approval: "satisfied" },
      {
        ...decision("approval", "satisfies", { names_document: false }),
      },
    ),
  ]);
  const second = run([
    entry(40, {}, { review: "open" }, { case_id: "c2" }),
    entry(
      42,
      { review: "open" },
      { review: "satisfied" },
      {
        case_id: "c2",
        ...decision("review", "satisfies"),
      },
    ),
  ]);
  const drafts: DraftFate[] = [
    {
      draft_id: "d1",
      case_id: "c1",
      outcome: "sent_as_is",
      drafted_at: at(29),
      resolved_at: at(31),
    },
    {
      draft_id: "d2",
      case_id: "c1",
      outcome: "sent_edited",
      drafted_at: at(4),
      resolved_at: at(10),
    },
    {
      draft_id: "d3",
      case_id: "c2",
      outcome: "discarded",
      drafted_at: at(40),
      resolved_at: at(41),
    },
  ];

  it("count a person's decisions on reviews and approvals, never a submission", () => {
    expect(measuresOf([first, second], drafts, { kindOf, window: all })).toEqual({
      judgements: 4,
      // Review 3 to the Return, 6 from the second submission, 20 for the approval, 2 on the second case.
      hours_to_decide: { median: 3, p90: 20 },
      cases_judged: 2,
      cases_returned: 1,
      returned_share: 0.5,
      naming_evidence: 3,
      opened_evidence: 1,
      opened_evidence_share: 1 / 3,
      citing_page: 1,
      drafts: {
        sent_as_is: 1,
        edited: 1,
        discarded: 1,
        hours_to_resolve: { median: 2, p90: 6 },
      },
    });
  });

  it("count each in the window that holds it, a span by the decision that closed it", () => {
    const window = { from: at(10).getTime(), to: at(41).getTime() };
    expect(measuresOf([first, second], drafts, { kindOf, window })).toMatchObject({
      judgements: 2,
      hours_to_decide: { median: 6, p90: 20 },
      cases_judged: 1,
      cases_returned: 0,
      returned_share: 0,
      naming_evidence: 1,
      opened_evidence: 1,
      opened_evidence_share: 1,
      // The edited one was resolved at the window's start, which it does not hold.
      drafts: {
        sent_as_is: 1,
        edited: 0,
        discarded: 1,
        hours_to_resolve: { median: 1, p90: 2 },
      },
    });
  });

  it("say none where nothing was judged", () => {
    expect(measuresOf([], [], { kindOf, window: all })).toEqual({
      judgements: 0,
      hours_to_decide: { median: null, p90: null },
      cases_judged: 0,
      cases_returned: 0,
      returned_share: null,
      naming_evidence: 0,
      opened_evidence: 0,
      opened_evidence_share: null,
      citing_page: 0,
      drafts: {
        sent_as_is: 0,
        edited: 0,
        discarded: 0,
        hours_to_resolve: { median: null, p90: null },
      },
    });
  });
});

describe("satisfySpans", () => {
  const spans = (...entries: ScanEntry[]) => satisfySpans(entries, "budget");
  const opened = (hours: number, from: RequirementStatus = "blocked") =>
    entry(hours, { budget: from }, { budget: "open" });
  const to = (hours: number, from: RequirementStatus, status: RequirementStatus) =>
    entry(hours, { budget: from }, { budget: status });

  it("counts from when it opened to when it was satisfied", () => {
    expect(spans(opened(1), to(5, "open", "satisfied"))).toEqual({
      closed: [4 * HOUR],
      open: null,
    });
  });

  it("keeps the first start when it reopens while a span is open", () => {
    const again = to(2, "open", "needs_reconfirmation");
    expect(spans(opened(1), again, to(6, "needs_reconfirmation", "satisfied"))).toEqual({
      closed: [5 * HOUR],
      open: null,
    });
  });

  it("drops a span that is waived, and starts again when it opens after", () => {
    const waived = to(3, "open", "waived");
    expect(spans(opened(1), waived, opened(4, "waived"), to(6, "open", "satisfied"))).toEqual({
      closed: [2 * HOUR],
      open: null,
    });
  });

  it("says when the span still open last opened, by the instant the entry records", () => {
    const recorded = entry(
      2,
      { budget: "blocked" },
      { budget: "open" },
      { detail: { changes: [], opened: [{ requirement_id: "budget", at: at(1).toISOString() }] } },
    );
    expect(spans(recorded)).toEqual({ closed: [], open: at(1).getTime() });
    expect(spans(opened(1), to(3, "open", "satisfied"), opened(4, "satisfied"))).toEqual({
      closed: [2 * HOUR],
      open: at(4).getTime(),
    });
  });
});

describe("time in stage (CMP-9)", () => {
  // Review from the start until Reviewed; Decision from Reviewed until Approved.
  const staged = new Map<string, ScanVersion>([
    [
      "v1",
      {
        id: "v1",
        version_number: 1,
        definition: {
          stages: [
            { id: "review", name: "Review", requirements: [], completesAt: "reviewed" },
            {
              id: "decision",
              name: "Decision",
              requirements: [],
              entersWhen: "reviewed",
              completesAt: "approved",
            },
          ],
        } as unknown as ProcessDefinition,
      },
    ],
  ]);
  const reached = (hours: number, milestones: string[], patch: Partial<ScanEntry> = {}) =>
    entry(hours, {}, {}, { milestones_after: milestones, ...patch });
  const ended = (hours: number, milestones: string[]) =>
    reached(hours, milestones, {
      detail: {
        changes: [
          {
            kind: "ended",
            state: "closed",
            sequence: 0,
            at: "1970-01-01T00:00:00.000Z",
            by: "a",
          },
        ],
      },
    });
  const inStage = (entries: ScanEntry[], ids: string[], now = 100) => {
    const found = stageTime(entries, staged, ids, at(now));
    return (
      found && { hours: found.ms / HOUR, left: found.left === null ? null : found.left / HOUR }
    );
  };

  it("counts from the start to the milestone that completes the stage, and when it left", () => {
    expect(inStage([reached(0, []), reached(5, ["reviewed"])], ["review"])).toEqual({
      hours: 5,
      left: 5,
    });
  });

  it("counts a stage still in force to now, with no time it left", () => {
    expect(inStage([reached(0, []), reached(5, ["reviewed"])], ["decision"], 12)).toEqual({
      hours: 7,
      left: null,
    });
  });

  it("is null for a case never in the stages chosen", () => {
    expect(inStage([reached(0, [])], ["decision"])).toBeNull();
  });

  it("sums the time again in a stage after a return loses its milestone", () => {
    const entries = [
      reached(0, []),
      reached(4, ["reviewed"]),
      reached(6, []),
      reached(9, ["reviewed"]),
    ];
    expect(inStage(entries, ["review"])).toEqual({ hours: 7, left: 9 });
    expect(inStage(entries, ["decision"], 10)).toEqual({ hours: 3, left: null });
  });

  it("counts time in two stages chosen once, through the move from one to the next", () => {
    const entries = [
      reached(0, []),
      reached(4, ["reviewed"]),
      reached(10, ["reviewed", "approved"]),
    ];
    expect(inStage(entries, ["review", "decision"])).toEqual({ hours: 10, left: 10 });
  });

  it("reads each entry's stages from its own version, across a migration whose stage ids differ (review N7)", () => {
    const migrated = new Map(staged);
    migrated.set("v2", {
      id: "v2",
      version_number: 2,
      definition: {
        stages: [{ id: "triage", name: "Triage", requirements: [], completesAt: "reviewed" }],
      } as unknown as ProcessDefinition,
    });
    const entries = [
      reached(0, []),
      reached(3, [], { process_version_id: "v2" }),
      reached(8, ["reviewed"], { process_version_id: "v2" }),
    ];
    const hoursIn = (ids: string[]) => {
      const found = stageTime(entries, migrated, ids, at(20));
      return found && found.ms / HOUR;
    };
    expect(hoursIn(["review"])).toBe(3);
    expect(hoursIn(["triage"])).toBe(5);
    expect(hoursIn(["review", "triage"])).toBe(8);
  });

  it("stops at the case's end, and counts again once it is reopened", () => {
    expect(inStage([reached(0, []), ended(3, [])], ["review"])).toEqual({ hours: 3, left: 3 });
    const reopened = reached(8, [], {
      detail: {
        changes: [
          {
            kind: "case_reopened",
            reason: "Wrong vendor.",
            sequence: 0,
            at: "1970-01-01T00:00:00.000Z",
            by: "a",
          },
        ],
      },
    });
    expect(inStage([reached(0, []), ended(3, []), reopened], ["review"], 10)).toEqual({
      hours: 5,
      left: null,
    });
  });
});
