import type { ProcessDefinition } from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import type { CommandInput } from "./commands/context.ts";
import { run, startCase } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import { purchaseRequest, withMilestone, withRequirement } from "./fixtures/purchase-request.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decision,
  document,
  reassignment,
} from "./fixtures/state.ts";

type Who = keyof typeof actors;
type Play = [Who, CommandInput][];

/** Starts a Case under `definition` and plays the commands in order, one entry an hour. */
function play(definition: ProcessDefinition, facts: Record<string, number>, commands: Play) {
  const base = caseWith();
  const started = startCase(
    {
      definition,
      facts,
      intake: { formId: "form", formResponseId: "response", evidenceId: "intake" },
      policies: base.policies,
      eligibility: base.eligibility,
      plannable: base.plannable,
      escalationEligibility: base.escalationEligibility,
      names: base.names,
    },
    actors.ana,
    at(1),
  );
  const out = [`start-case ${started.ended?.state ?? "active"}`];
  let state = started.state;
  commands.forEach(([who, input], i) => {
    const r = run(state, input, actors[who], at(i + 2));
    if (!r.ok) throw new Error(`${input.command} was refused: ${r.refusal.message}`);
    out.push(`${input.command} ${r.ended?.state ?? "active"}`);
    state = r.state;
  });
  return out;
}

const file = (requirementId: string, type: string): [Who, CommandInput] => [
  "ana",
  {
    command: "add-evidence",
    evidenceId: `e-${type}`,
    kind: "document",
    requirementId,
    documentId: `doc-${type}`,
    documentVersionId: `v-${type}`,
    documentCurrentVersionId: `v-${type}`,
    documentTypeSlug: type,
  },
];
const choose = (who: Who, requirementId: string, outcome = "Approve", rationale?: string) =>
  [
    who,
    {
      command: "decide",
      requirementId,
      decisionId: `d-${requirementId}-${outcome}`,
      outcome,
      ...(rationale ? { rationale } : {}),
    },
  ] as [Who, CommandInput];
const reviewed: Play = [
  file("documents", "quote"),
  file("documents", "justification"),
  choose("ana", "documents", "Submit"),
  choose("sam", "budget"),
  choose("lee", "legal"),
];

function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 9301 + 49297) % 233280;
    const j = Math.floor((s / 233280) * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

describe("determinism", () => {
  const quote = document(2, "documents", "doc-quote", "v1");
  const state = caseWith({
    evidence: [
      quote,
      document(6, "documents", "doc-quote", "v2"),
      document(7, "documents", "doc-just", "v1", { documentTypeSlug: "justification" }),
    ],
    decisions: [
      decision(3, "documents", "ana"),
      decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
      decision(5, "legal", "lee"),
    ],
    changes: [change(8, { kind: "reopened", requirementId: "legal", reason: "Recheck." })],
    factChanges: [{ attribute: "vendor", sequence: 9, at: at(9) }],
    // The later reassignment decides whom Approval asks.
    reassignments: [reassignment(10, "approval", ["kim"]), reassignment(11, "approval", ["ana"])],
    lastSequence: 11,
  });

  // What one entry records together shares its sequence: two items, two fact changes, two Returns.
  const ret = decision(7, "approval", "kim", { outcome: "Return", effect: "returns" });
  const ties = caseWith({
    definition: withRequirement(
      "approval",
      {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["documents", "budget"] },
        ],
      },
      withRequirement("legal", {
        appliesWhen: {
          all: [
            { attribute: "amount", is: [{ op: ">=", value: 25000 }] },
            { attribute: "vendor", is: "-" },
          ],
        },
      }),
    ),
    facts: { amount: 30000, vendor: "Acme" },
    evidence: [
      document(2, "documents", "doc-quote", "v1", { documentCurrentVersionId: "v9" }),
      document(2, "documents", "doc-just", "v1", {
        documentTypeSlug: "justification",
        documentCurrentVersionId: "v9",
      }),
    ],
    decisions: [
      decision(3, "documents", "ana"),
      decision(4, "budget", "sam"),
      decision(5, "legal", "lee"),
      ret,
    ],
    factChanges: [
      { attribute: "vendor", sequence: 6, at: at(6) },
      { attribute: "amount", sequence: 6, at: at(6) },
    ],
    changes: [
      change(7, {
        kind: "returned",
        requirementId: "documents",
        byRequirementId: "approval",
        decisionId: ret.id,
      }),
      change(7, {
        kind: "returned",
        requirementId: "budget",
        byRequirementId: "approval",
        decisionId: ret.id,
      }),
    ],
    lastSequence: 7,
  });

  it("does not depend on the order of input arrays", () => {
    const decide = {
      command: "decide",
      requirementId: "legal",
      decisionId: "d-x",
      outcome: "Approve",
    } as const;
    const baseRun = run(state, decide, actors.lee, at(21));
    if (!baseRun.ok) throw new Error("decide was refused");
    for (const s of [state, ties]) {
      const base = evaluate(s, at(20), actors.kim);
      for (const seed of [1, 2, 3]) {
        const mixed = {
          ...s,
          evidence: shuffled(s.evidence, seed),
          decisions: shuffled(s.decisions, seed + 10),
          changes: shuffled(s.changes, seed + 20),
          factChanges: shuffled(s.factChanges, seed + 30),
          policies: shuffled(s.policies, seed + 40),
          reassignments: shuffled(s.reassignments, seed + 50),
        };
        expect(evaluate(mixed, at(20), actors.kim)).toEqual(base);
        if (s !== state) continue;
        const mixedRun = run(mixed, decide, actors.lee, at(21));
        if (!mixedRun.ok) throw new Error("decide was refused");
        expect(mixedRun.after).toEqual(baseRun.after);
      }
    }
  });
});

describe("how a case ends", () => {
  const approve = choose("kim", "approval");
  const plays: [string, ProcessDefinition, Play][] = [
    ["approved", purchaseRequest, [...reviewed, approve]],
    ["rejected", purchaseRequest, [...reviewed, choose("kim", "approval", "Reject", "Too much.")]],
    ["closed", purchaseRequest, [["kim", { command: "close-case", reason: "Not needed." }]]],
    ["returned", purchaseRequest, [...reviewed, choose("kim", "approval", "Return", "Redo.")]],
    ["a final milestone needing nothing", withMilestone("approved", { requires: [] }), []],
    [
      "migrated into a final milestone",
      purchaseRequest,
      [
        ...reviewed,
        [
          "kim",
          { command: "migrate-case", definition: withMilestone("reviewed", { final: "closed" }) },
        ],
      ],
    ],
    [
      "re-evaluated",
      purchaseRequest,
      [
        ...reviewed.slice(0, 4),
        [
          "system",
          { command: "reevaluate", facts: { amount: 100 }, changedAttributes: ["amount"] },
        ],
        approve,
      ],
    ],
    [
      "waived",
      purchaseRequest,
      [
        ...reviewed.slice(0, 4),
        ["kim", { command: "waive-requirement", requirementId: "legal", reason: "Known." }],
        approve,
      ],
    ],
    [
      "a discretionary requirement added",
      withRequirement("legal", { discretionary: true }),
      [
        ...reviewed.slice(0, 4),
        ["kim", { command: "add-requirement", requirementId: "legal", reason: "Large." }],
        choose("lee", "legal"),
        approve,
      ],
    ],
  ];

  const reviewedEntries = [
    "start-case active",
    "add-evidence active",
    "add-evidence active",
    "decide active",
    "decide active",
    "decide active",
  ];

  it("a case never reopened ends as it did before the transition rule", () => {
    expect(plays.map(([name, d, p]) => [name, play(d, { amount: 30000 }, p)])).toEqual([
      ["approved", [...reviewedEntries, "decide approved"]],
      ["rejected", [...reviewedEntries, "decide rejected"]],
      ["closed", ["start-case active", "close-case closed"]],
      ["returned", [...reviewedEntries, "decide active"]],
      ["a final milestone needing nothing", ["start-case approved"]],
      ["migrated into a final milestone", [...reviewedEntries, "migrate-case closed"]],
      ["re-evaluated", [...reviewedEntries.slice(0, 5), "reevaluate active", "decide approved"]],
      ["waived", [...reviewedEntries.slice(0, 5), "waive-requirement active", "decide approved"]],
      [
        "a discretionary requirement added",
        [
          ...reviewedEntries.slice(0, 5),
          "add-requirement active",
          "decide active",
          "decide approved",
        ],
      ],
    ]);
  });
});
