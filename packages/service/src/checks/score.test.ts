import type { HistoryChange, ReturnAskAbout, StoredReturnAsk } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import type { Scan, ScanEntry } from "../processes/history-scan.ts";
import { purchaseRequestTemplate } from "../templates/purchase-request.ts";
import { terms } from "../testing/checks.ts";
import { figuresOf, type ScoredRun, scoreRuns, tally } from "./score.ts";

/**
 * Scoring against what people decided (docs/assisted-submission.md, Scoring), over histories built
 * by hand: a fixture per row of the table, the window of a submission, a `start-case`, and the
 * sample of an acknowledgement.
 */
const definition = {
  ...purchaseRequestTemplate.process.definition,
  requirements: [...purchaseRequestTemplate.process.definition.requirements, terms],
};
const versions: Scan["versions"] = new Map([["v1", { id: "v1", version_number: 1, definition }]]);

/** One Case's history, its entries numbered in order and a second apart. */
function history(...parts: Partial<ScanEntry>[]): ScanEntry[] {
  return parts.map((p, i) => ({
    history_id: `h${i + 1}`,
    case_id: "c1",
    sequence: i + 1,
    occurred_at: new Date((i + 1) * 1000),
    command: "decide",
    process_version_id: "v1",
    requirement_id: null,
    actor_kind: "member",
    authority: "assignee",
    check_run_ids: [],
    check_overrides: [],
    milestones_before: [],
    milestones_after: [],
    requirement_statuses_before: {},
    requirement_statuses_after: {},
    detail: { changes: [] },
    effect: null,
    asks: null,
    names_document: false,
    opened_evidence: false,
    cites_page: false,
    ...p,
  }));
}

const change = { sequence: 0, at: "1970-01-01T00:00:00.000Z", by: "a" };
const start = (runs: string[] = []): Partial<ScanEntry> => ({
  command: "start_case",
  check_run_ids: runs,
});
/** A satisfying submit of Quote and justification resting on `runs`. */
const submit = (runs: string[], patch: Partial<ScanEntry> = {}): Partial<ScanEntry> => ({
  requirement_id: "documents",
  effect: "satisfies",
  check_run_ids: runs,
  ...patch,
});
const ask = (about: ReturnAskAbout): StoredReturnAsk => ({
  id: "1",
  about,
  text: "Fix it.",
  origin: "named",
});
/** A person's Return of Quote and justification from Approval, with `asks`. */
const returned = (asks: StoredReturnAsk[], patch: Partial<ScanEntry> = {}): Partial<ScanEntry> => ({
  requirement_id: "approval",
  effect: "returns",
  asks,
  detail: {
    changes: [
      {
        kind: "returned",
        requirementId: "documents",
        byRequirementId: "approval",
        decisionId: "d",
        ...change,
      },
    ],
  },
  ...patch,
});
const reviewed: Partial<ScanEntry> = { milestones_before: [], milestones_after: ["reviewed"] };
const ended = (state: "approved" | "rejected" | "closed"): Partial<ScanEntry> => ({
  detail: { changes: [{ kind: "ended", state, ...change } as HistoryChange] },
});

const run = (id: string, patch: Partial<ScoredRun> = {}): ScoredRun => ({
  id,
  check_id: "vendor-on-quote",
  check_snapshot: definition.documentTypes?.[0]?.checks[0] as ScoredRun["check_snapshot"],
  process_version_id: "v1",
  version_number: 1,
  attached_to: "document_type",
  result: "clear",
  setting_in_force: "advise",
  sampled: false,
  adapter: "scripted",
  model_name: "scripted",
  model_version: "1",
  case_id: "c1",
  requirement_id: null,
  created_at: new Date(0),
  hidden: false,
  ...patch,
});

const scored = (entries: ScanEntry[], runs: ScoredRun[]) =>
  scoreRuns({ entries, versions }, runs).map((p) => [p.run.id, p.outcome, p.score]);

describe("scoring a submission's runs", () => {
  it("scores a clear run accepted as a hit, and returned for its check as a miss", () => {
    expect(scored(history(start(), submit(["r"]), reviewed), [run("r")])).toEqual([
      ["r", "accepted", "hit"],
    ]);
    expect(
      scored(history(start(), submit(["r"]), returned([ask({ check: "vendor-on-quote" })])), [
        run("r"),
      ]),
    ).toEqual([["r", "returned_for_check", "miss"]]);
  });

  it("scores a concern submitted under advise and returned for its check as a hit", () => {
    const concern = run("r", { result: "concern" });
    expect(
      scored(history(start(), submit(["r"]), returned([ask({ check: "vendor-on-quote" })])), [
        concern,
      ]),
    ).toEqual([["r", "returned_for_check", "hit"]]);
  });

  it("scores a concern submitted with a reason and accepted as a false alarm, and one held without a reason not at all", () => {
    const overridden = submit(["r"], {
      check_overrides: [
        {
          check_run_id: "r",
          check_id: "vendor-on-quote",
          reason_kind: "check_wrong",
          reason: null,
        },
      ],
    });
    const concern = run("r", { result: "concern", setting_in_force: "require" });
    expect(scored(history(start(), overridden, ended("approved")), [concern])).toEqual([
      ["r", "accepted", "false_alarm"],
    ]);
    expect(scored(history(start(), submit(["r"]), reviewed), [concern])).toEqual([
      ["r", "accepted", "not_scored"],
    ]);
  });

  it("scores nothing returned for another reason, without asks, still open, or rejected", () => {
    // An ask about a document attributes the Return to no Check.
    expect(
      scored(history(start(), submit(["r"]), returned([ask({ document: "quote" })])), [run("r")]),
    ).toEqual([["r", "returned_for_other_reason", "not_scored"]]);
    expect(scored(history(start(), submit(["r"]), returned([])), [run("r")])).toEqual([
      ["r", "returned_without_asks", "not_scored"],
    ]);
    expect(scored(history(start(), submit(["r"])), [run("r")])).toEqual([
      ["r", "open", "not_scored"],
    ]);
    expect(scored(history(start(), submit(["r"]), ended("rejected")), [run("r")])).toEqual([
      ["r", "rejected", "not_scored"],
    ]);
  });

  it("score reads a rejected case reopened as open", () => {
    const reopened: Partial<ScanEntry> = {
      command: "reopen_case",
      detail: { changes: [{ kind: "case_reopened", reason: "New quote.", ...change }] },
    };
    expect(
      scored(history(start(), submit(["r"]), ended("rejected"), reopened), [run("r")]),
    ).toEqual([["r", "open", "not_scored"]]);
  });

  it("scores neither not sure, could not run, nor a result the sample still hides", () => {
    const entries = history(start(), submit(["u", "x", "h"]), reviewed);
    expect(
      scored(entries, [
        run("u", { result: "unsure" }),
        run("x", { result: "unavailable" }),
        run("h", { hidden: true }),
      ]),
    ).toEqual([
      ["u", "accepted", "not_scored"],
      ["x", "accepted", "not_scored"],
      ["h", "accepted", "not_scored"],
    ]);
  });

  it("looks for a return only until the next submission, and counts a person's alone", () => {
    const entries = history(
      start(),
      submit(["a"]),
      returned([], { actor_kind: "agent" }),
      submit(["b"]),
      returned([ask({ check: "vendor-on-quote" })]),
    );
    expect(scored(entries, [run("a"), run("b")])).toEqual([
      ["a", "open", "not_scored"],
      ["b", "returned_for_check", "miss"],
    ]);
  });

  it("accepts a submission only within its window, its own entry included", () => {
    // A superseded submission and its resubmission score once.
    expect(scored(history(start(), submit(["r"]), submit(["r"]), reviewed), [run("r")])).toEqual([
      ["r", "open", "not_scored"],
      ["r", "accepted", "hit"],
    ]);
    expect(scored(history(start(), submit(["r"], reviewed)), [run("r")])).toEqual([
      ["r", "accepted", "hit"],
    ]);
  });

  it("counts no reconfirmation as a submission, so a return after it answers the submission before", () => {
    const entries = history(
      start(),
      submit(["r"]),
      submit([], { command: "reconfirm" }),
      returned([ask({ check: "vendor-on-quote" })]),
    );
    expect(scored(entries, [run("r")])).toEqual([["r", "returned_for_check", "miss"]]);
  });

  it("scores a run once for each submission that rested on it", () => {
    const entries = history(start(), submit(["r"]), returned([]), submit(["r"]), reviewed);
    expect(scored(entries, [run("r")])).toEqual([
      ["r", "returned_without_asks", "not_scored"],
      ["r", "accepted", "hit"],
    ]);
  });

  it("counts a start as accepted only once the case ends approved or closed, and any return on the case against it", () => {
    const intake = run("i", { check_id: "vendor-named", attached_to: "form" });
    expect(scored(history(start(["i"]), submit([]), reviewed), [intake])).toEqual([
      ["i", "open", "not_scored"],
    ]);
    expect(scored(history(start(["i"]), ended("closed")), [intake])).toEqual([
      ["i", "accepted", "hit"],
    ]);
    // The window of a start has no end: a Return after later submissions still counts.
    expect(scored(history(start(["i"]), submit([]), returned([])), [intake])).toEqual([
      ["i", "returned_without_asks", "not_scored"],
    ]);
  });

  it("scores a decision made by a check as a submission", () => {
    const entries = history(
      start(),
      {
        requirement_id: "terms",
        effect: "satisfies",
        authority: "check",
        actor_kind: "check",
        check_run_ids: ["s"],
      },
      ended("approved"),
    );
    const signed = run("s", {
      check_id: "terms-signed",
      attached_to: "requirement",
      requirement_id: "terms",
    });
    expect(scored(entries, [signed])).toEqual([["s", "accepted", "hit"]]);
  });
});

describe("scoring the sample of an acknowledgement", () => {
  const sampled = (id: string, patch: Partial<ScoredRun> = {}) =>
    run(id, {
      check_id: "terms-signed",
      attached_to: "requirement",
      requirement_id: "terms",
      setting_in_force: "decide",
      sampled: true,
      created_at: new Date(1500),
      ...patch,
    });
  const decided = (effect: "satisfies" | "returns", asks: StoredReturnAsk[] = []) => ({
    requirement_id: "terms",
    effect,
    asks,
  });

  it("scores the first decision a person records after the run", () => {
    expect(scored(history(start(), decided("satisfies")), [sampled("s")])).toEqual([
      ["s", null, "hit"],
    ]);
    expect(scored(history(start(), decided("returns")), [sampled("s")])).toEqual([
      ["s", null, "miss"],
    ]);
    expect(
      scored(history(start(), decided("returns", [ask({ check: "terms-signed" })])), [
        sampled("s"),
      ]),
    ).toEqual([["s", null, "miss"]]);
    // Asks that name only other things leave it unscored.
    expect(
      scored(history(start(), decided("returns", [ask({ check: "terms-dated" })])), [sampled("s")]),
    ).toEqual([["s", null, "not_scored"]]);
  });

  it("ends the claim at the first decision by anyone, or a later run of the check, scoring a person's alone", () => {
    const byCheck = {
      requirement_id: "terms",
      effect: "satisfies" as const,
      authority: "check" as const,
      actor_kind: "check" as const,
      check_run_ids: ["s2"],
    };
    const entries = history(start(), byCheck, decided("returns"));
    const runs = [sampled("s1"), sampled("s2", { sampled: false, created_at: new Date(1800) })];
    expect(scored(entries, runs).filter(([id]) => id === "s1")).toEqual([]);
    expect(scored(history(start(), byCheck, decided("returns")), [sampled("s1")])).toEqual([
      ["s1", null, "not_scored"],
    ]);
  });

  it("leaves out a run with no decision after it, one a later sampled run replaced, and any not clear", () => {
    expect(scored(history(start()), [sampled("s")])).toEqual([]);
    const entries = history(start(), {}, decided("satisfies"));
    expect(scored(entries, [sampled("s1"), sampled("s2", { created_at: new Date(2500) })])).toEqual(
      [["s2", null, "hit"]],
    );
    expect(scored(entries, [sampled("s", { result: "concern" })])).toEqual([]);
  });

  it("tallies the sample's hits beside the others, and the rates", () => {
    const entries = history(
      start(),
      submit(["r", "m"]),
      decided("satisfies"),
      returned([ask({ check: "vendor-on-quote" })]),
    );
    const runs = [
      run("r"),
      run("m", { check_id: "quote-amount" }),
      sampled("s", { created_at: new Date(2500) }),
    ];
    const pairs = scoreRuns({ entries, versions }, runs);
    const t = tally(runs, pairs);
    expect(t).toMatchObject({
      runs: { clear: 3, concern: 0, unsure: 0, unavailable: 0, hidden: 0 },
      hits: 1,
      misses: 1,
      false_alarms: 0,
      not_scored: 1,
      clear_hits: 1,
      from_sample: 1,
      accuracy: 0.5,
      agreement_when_clear: 0.5,
    });
    expect(t.submissions).toMatchObject({ returned_for_check: 1, returned_for_other_reason: 1 });
    // Scores count pairs; a submission resting on two runs is one submission.
    const two = [run("a"), run("b")];
    const once = tally(
      two,
      scoreRuns({ entries: history(start(), submit(["a", "b"]), reviewed), versions }, two),
    );
    expect([once.submissions.accepted, once.hits]).toEqual([1, 2]);
    expect(figuresOf(pairs)).toEqual({ hits: 1, misses: 1, false_alarms: 0, scored: 2 });
    expect(tally([], [])).toMatchObject({ accuracy: null, agreement_when_clear: null });
  });
});
