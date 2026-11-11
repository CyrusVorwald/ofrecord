import {
  type Channel,
  channels,
  type FormSchema,
  historyCommands,
  type Requirement,
  type RequirementStatus,
} from "@ofrecord/schemas";
import { describe, expect, it } from "vitest";
import {
  CHECK_ADVICE,
  heldSentence,
  overrideConfirmation,
  requesterSentence,
  reviewerSentences,
  type StoredRun,
} from "./check-sentences.ts";
import { preview, run } from "./commands/run.ts";
import { consequence } from "./difference.ts";
import { asks, evaluate } from "./evaluate/index.ts";
import { check, checkReferences, environment, withChecks } from "./fixtures/checks.ts";
import { partyCase } from "./fixtures/participants.ts";
import { purchaseRequest, references, withMilestone } from "./fixtures/purchase-request.ts";
import {
  checkSentenceSamples,
  definitionChangeSamples,
  findingSamples,
  noticeSamples,
  refusalSamples,
  runSamples,
} from "./fixtures/samples.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decide,
  decision,
  document,
  okAt,
  reassignment,
} from "./fixtures/state.ts";
import {
  breaches,
  definitionNames,
  expectWritten,
  name,
  renamed,
  sampleNames,
  stateNames,
} from "./fixtures/writing.ts";
import { formChanges } from "./form-changes.ts";
import {
  type HistoryNames,
  type HistorySentenceEntry,
  historySentence,
  historyStateSentence,
} from "./history-sentence.ts";
import { evidenceStanding } from "./index.ts";
import { refusals, statusPhrase } from "./refusals.ts";
import {
  ASKS_LINE,
  ASKS_UNAVAILABLE,
  askStandingSentence,
  askTally,
  askText,
  returnedLead,
} from "./return-ask-sentences.ts";
import type { CaseState } from "./state.ts";
import { describeTests } from "./text.ts";
import { verify } from "./verify.ts";
import { unavailableSentence } from "./verify-checks.ts";

/**
 * The writing rules (docs/glossary.md, How the product writes, as fixtures/writing.ts checks them)
 * over what the engine says: every finding, refusal, and sentence function by its sample in
 * fixtures/samples.ts, which the compiler holds to the modules, and the composed families no module
 * test renders. What each sentence says word for word is pinned once, in the test of the module
 * that renders it.
 */
describe("how the engine writes", () => {
  it("holds the rules the checker enforces", () => {
    expect(breaches("This case ended on 1 May 2026 as closed.", [])).toEqual([]);
    expect(breaches("Case 4 was returned.", [])).toEqual([]);
    expect(breaches("Evidence cannot be added.", [])).toEqual([]);
    expect(breaches("It applies to every Case.", [])).toEqual(['capitalized "Case"']);
    expect(breaches("'Approval' waits for itself.", [])).toEqual(["quotation mark"]);
    expect(breaches("Approval waits for itself", [])).toEqual(["no full stop"]);
    // "Step" is the on-screen word for a requirement (owner, 23 October 2026).
    expect(breaches("The next step is Approval.", [])).toEqual([]);
    expect(breaches("That requirement is not on this case.", [])).toEqual([
      'internal word "requirement"',
    ]);
    expect(breaches("Budget review is not on this case.", ["Budget review"])).toEqual([]);
    expect(breaches("Final Decision is reached.", ["Final Decision"])).toEqual([]);
    expect(breaches("Started by Someone on 1 May 2026.", [])).toEqual(['capitalized "Someone"']);
    expect(breaches("vendor-record-review is not on the case.", [])).toEqual([
      "lowercase opening",
      "raw id",
    ]);
  });

  it("writes every finding by the rules", () => {
    const rendered = Object.values(findingSamples).flat();
    const checked = withChecks({
      forms: [
        {
          form: "supplier",
          checks: [
            check("f", "Vendor Form Check", {
              setting: "decide",
              reads: [{ fact: "amount" }, { returnReason: true }],
            }),
          ],
        },
      ],
      documentTypes: [
        {
          type: "quote",
          checks: [
            check("q", name.check, {
              answer: { type: "value", of: "date", compare: { op: "=", with: { fact: "amount" } } },
            }),
          ],
        },
      ],
      requirements: {
        budget: [
          check("b", "Budget Review Check", {
            setting: "decide",
            reads: [],
            answer: { type: "score", min: 1, max: 5, expectAtLeast: 9 },
          }),
        ],
        documents: [check("d", "Record Decision Check", { setting: "decide", threshold: 2 })],
      },
    });
    const verified = [
      ...verify(withMilestone("reviewed", { requires: ["documents"] }), references).findings,
      ...verify(purchaseRequest, references).findings,
      ...verify(checked, checkReferences(environment({ ceiling: "require" }))).findings,
      ...verify(checked, references).findings,
    ];
    expectWritten(
      [...rendered, ...verified].map((f) => f.message),
      [
        ...sampleNames,
        ...definitionNames(purchaseRequest),
        "r-condition-1-provide",
        "Procurement policy",
        "Delegation of authority",
        "Vendor Form Check",
        "Budget Review Check",
        "Record Decision Check",
      ],
    );
  });

  it("writes every refusal by the rules", () => {
    const rendered = Object.values(refusalSamples).flat();
    // How each status reads inside a refusal.
    const statuses = (Object.keys(statusPhrase) as RequirementStatus[]).map(
      (status) => refusals.notOpen(name.requirement, "waived", status).message,
    );
    expectWritten(
      [...rendered.map((x) => x.message), ...statuses],
      [...sampleNames, "Maybe", "Return"],
    );
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  it("writes every explanation and difference by the rules", () => {
    const state = (patch: Partial<CaseState> = {}) => renamed(caseWith(patch));
    const quote = document(2, "documents", "doc-quote", "v1");
    const states = [
      state(),
      state({ facts: { amount: 100 } }),
      state({
        evidence: [quote],
        decisions: [
          decision(3, "documents", "ana"),
          decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
        ],
      }),
      state({
        evidence: [quote, document(5, "documents", "doc-quote", "v2")],
        decisions: [
          decision(3, "documents", "ana"),
          decision(4, "budget", "sam", { evidenceIds: [quote.id] }),
        ],
      }),
      state({
        changes: [
          change(3, { kind: "waived", requirementId: "legal", reason: "Covered" }),
          change(4, { kind: "ended", state: "closed", reason: "Done." }),
        ],
      }),
    ];
    states.push(
      { ...state(), names: { ...state().names, project: "Zed Project Office" } },
      state({
        eligibility: { ...caseWith().eligibility, documents: ["ana", "kim"] },
        reassignments: [reassignment(2, "documents", ["kim"])],
      }),
      // A pool that asks no one.
      state({ eligibility: { ...caseWith().eligibility, documents: [] } }),
    );
    const sentences: string[] = [];
    for (const s of states) {
      for (const reader of [...Object.values(actors), undefined]) {
        const e = evaluate(s, at(80), reader, reader?.id);
        sentences.push(...e.blockers, ...(e.headline ? [e.headline] : []));
        for (const r of e.requirements) {
          sentences.push(r.whyRequired, r.explanation, ...r.evidence.missing, ...r.evidence.stale);
          sentences.push(...r.evidence.superseded, ...r.barred.map((b) => b.reason));
          sentences.push(...r.evidence.accepts.flatMap((t) => t.replaces?.sentence ?? []));
          sentences.push(...r.needsReconfirmation.map((n) => n.trigger), r.reasonHelp);
          sentences.push(...[r.whyYouMayAct, r.dueSentence].filter((x) => x !== null));
        }
        for (const x of [...e.stages, ...e.milestones]) sentences.push(x.explanation);
        if (reader) {
          for (const v of asks(s, at(80), reader).values()) {
            sentences.push(...[v.ask].filter((x) => x !== null));
          }
        }
      }
      for (const standing of evidenceStanding(s).values()) {
        sentences.push(
          ...[standing.staleSentence, standing.supersededSentence].filter((x) => x !== null),
        );
      }
    }
    const reviewed = states[2] as CaseState;
    for (const [input, actor] of [
      [
        { command: "decide", requirementId: "approval", decisionId: "d9", outcome: "Approve" },
        actors.kim,
      ],
      [
        {
          command: "decide",
          requirementId: "approval",
          decisionId: "d9",
          outcome: "Return",
          rationale: "Out of date",
        },
        actors.kim,
      ],
      [
        { command: "decide", requirementId: "legal", decisionId: "d9", outcome: "Approve" },
        actors.lee,
      ],
      [{ command: "set-fact", attribute: "amount", value: 10 }, actors.kim],
    ] as const) {
      const p = preview(reviewed, input, actor, at(9));
      if (!p.ok) {
        sentences.push(p.refusal.message);
        continue;
      }
      const act = input.command === "decide" ? input : undefined;
      sentences.push(
        `Doing this ${consequence(p.before, p.after, {
          caseName: "Case 4",
          ...(act ? { requirementId: act.requirementId, outcome: act.outcome } : {}),
        })}`,
      );
    }
    for (const input of [
      { command: "set-fact", attribute: "amount", value: 10 },
      { command: "waive-requirement", requirementId: "legal", reason: "Covered" },
      { command: "close-case", reason: "Withdrawn by the requester" },
    ] as const) {
      const r = run(states[0] as CaseState, input, actors.kim, at(9));
      sentences.push(
        ...(r.ok
          ? [...r.difference.sentences, ...(r.difference.noOneAble ?? [])]
          : [r.refusal.message]),
      );
    }
    // A requirement the case added from its version, withdrawn by a newer version that drops it.
    const optional = {
      ...(purchaseRequest.requirements[1] as Requirement),
      id: "optional",
      name: name.other,
      discretionary: true,
    };
    const fuller = caseWith({
      definition: { ...purchaseRequest, requirements: [...purchaseRequest.requirements, optional] },
    });
    const added = run(
      fuller,
      { command: "add-requirement", requirementId: "optional", reason: "Large order" },
      actors.kim,
      at(9),
    );
    const migrated = added.ok
      ? run(
          added.state,
          { command: "migrate-case", definition: purchaseRequest },
          actors.kim,
          at(10),
        )
      : added;
    const withdrawn = migrated.ok ? migrated.difference.sentences : [];
    expect(withdrawn).toContain(`This withdraws ${name.other}.`);
    sentences.push(...withdrawn);
    expect(sentences.length).toBeGreaterThan(100);
    expect(sentences).toContain("Zed Budget review ended with the case.");
    expectWritten(sentences, [
      name.other,
      ...stateNames(states[0] as CaseState),
      "Zed Project Office",
      "you",
      "You",
    ]);
  });

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  it("writes every history sentence by the rules", () => {
    const names: HistoryNames = {
      actors: { ana: name.actor, kim: "Kim Chen", system: "System" },
      // A connected client as its Organization named it, beside one only its slug names (web-12b).
      clients: { "mcp:named-client": "Claude Code" },
      requirements: { legal: name.requirement, budget: name.other, security: "Security Form" },
      milestones: { submitted: "Submitted", approved: name.milestone },
      attributes: { amount: name.attribute },
      outcomes: { d1: name.outcome },
      evidence: { e1: "Quote Document version 2" },
      values: {
        v1: { attribute: "amount", value: "25,000" },
        v2: { attribute: "amount", value: null },
      },
      processVersions: { pv2: "Purchase Process version 2" },
    };
    const base = { sequence: 2, at: "2026-05-01T09:00:00.000Z", by: "kim" };
    const changes: HistorySentenceEntry["detail"]["changes"] = [
      {
        kind: "returned",
        requirementId: "budget",
        byRequirementId: "legal",
        decisionId: "d1",
        ...base,
      },
      { kind: "added", requirementId: "security", byMigration: true, ...base },
      { kind: "removed", requirementId: "budget", byMigration: true, ...base },
      { kind: "migrated", requirementIds: ["legal"], byMigration: true, ...base },
      ...(["approved", "rejected", "closed"] as const).map((state) => ({
        kind: "ended" as const,
        state,
        ...base,
      })),
    ];
    const rendered: string[] = [];
    // The prefixed channels too: an MCP client's name, or its slug in words, and an App's nothing
    // (web-12, web-12b).
    const every: Channel[] = [
      ...channels,
      "mcp:named-client",
      "mcp:claude-code",
      "app:expense-sync",
    ];
    for (const command of historyCommands) {
      for (const channel of every) {
        for (const variant of [0, 1]) {
          const entry: HistorySentenceEntry = {
            command,
            process_version_id: variant ? "pv2" : "pv9",
            requirement_id: variant ? "legal" : null,
            decision_id: variant ? "d1" : null,
            attribute_value_id: variant ? "v1" : "v2",
            actor_id: variant ? "kim" : "ghost",
            authority: "route",
            on_behalf_of_actor_id: variant ? "ana" : null,
            channel,
            reason: variant ? "Covered by the agreement" : null,
            milestones_before: ["submitted", "approved"],
            milestones_after: variant ? ["submitted"] : [],
            open_requirements_after: variant ? [name.requirement] : [],
            milestone_names_after: variant ? ["Submitted"] : [],
            evidence_ids: variant ? ["e1"] : [],
            detail: {
              changes,
              changed_attributes: variant ? ["amount"] : [],
              reassignment: { actor_ids: variant ? ["ana", "kim"] : null },
              opened: [{ requirement_id: "legal", at: at(1).toISOString() }],
            },
          };
          rendered.push(
            historySentence(entry, names),
            historySentence(entry, names, "kim"),
            historyStateSentence(entry, names),
          );
          // The single audit watch's start (2): a timer's, on the System's own channel.
          if (command === "start_case" && channel === "system" && !variant)
            rendered.push(
              historySentence({ ...entry, actor_id: "system", detail: { changes: [] } }, names),
            );
        }
      }
    }
    expect(rendered).toContain("System started the case.");
    // The `opens` timer's re-evaluation records the opening (2).
    expect(rendered).toContainEqual(expect.stringMatching(`^${names.requirements.legal} opened. `));
    expectWritten(rendered, [
      ...sampleNames,
      ...Object.values(names.requirements),
      ...Object.values(names.evidence),
      ...Object.values(names.processVersions),
      "Kim Chen",
      "System",
      "Submitted",
      "Someone",
      "You",
    ]);
  });

  it("writes every check run sentence by the rules", () => {
    const sentences = [
      ...Object.values(checkSentenceSamples).flat(),
      CHECK_ADVICE,
      unavailableSentence(),
    ].filter((s): s is string => s !== null);
    // The reviewer reads at least one sentence of every run, beside the summaries and the advice.
    expect(checkSentenceSamples.reviewerSentences.length).toBeGreaterThan(runSamples.length);
    expectWritten(sentences, sampleNames);
  });

  it("writes every sentence a notice and a version's changes say by the rules", () => {
    expectWritten(
      [...Object.values(noticeSamples), ...Object.values(definitionChangeSamples)]
        .flat()
        .filter((s): s is string => s !== null),
      [...sampleNames, ...definitionNames(purchaseRequest), "Risk review", "OfRecord"],
    );
  });

  it("writes every sentence of a return's asks by the rules", () => {
    const texts = [
      askText({ document: "Quote", bound: true }),
      askText({ document: "Signed quote", bound: false }),
      askText({ field: name.field, filled: true }),
      askText({ check: name.check }),
      askText({ check: name.check, advice: "Name the vendor as on the quote." }),
    ];
    const askRun = (result: StoredRun["result"], answered: boolean, other: boolean): StoredRun => ({
      override: { person: name.actor, reasonKind: "other", reason: "Signed on paper." },
      name: texts[0] as string,
      settingInForce: "require",
      result,
      unavailableReason: null,
      confidence: 0.9,
      steering: false,
      cut: false,
      ask: {
        text: texts[0] as string,
        suggestion: false,
        answered,
        kind: other ? "other" : "document",
      },
    });
    const runs = [
      askRun("clear", true, false),
      askRun("concern", true, false),
      askRun("concern", false, false),
      askRun("unsure", true, true),
      askRun("unavailable", false, true),
    ];
    const sentences = [
      ...texts,
      ASKS_LINE,
      ASKS_UNAVAILABLE,
      returnedLead(name.actor, false, 3),
      returnedLead(name.actor, true, 1),
      ...(["done", "to_do", "doubt", "judge"] as const).flatMap((s) =>
        texts.map((t) => askStandingSentence(s, t)),
      ),
      ...runs.flatMap((r) => [requesterSentence(r), ...reviewerSentences(r), heldSentence(r)]),
      overrideConfirmation([
        { name: "ask:document:quote", ask: texts[0], reasonKind: "other", reason: "Signed." },
      ]),
      ...[
        [3, 3],
        [1, 3],
        [1, 1],
        [0, 1],
      ].flatMap(([m, n]) =>
        [true, false].map((you) => askTally(name.actor, you, m as number, n as number)),
      ),
    ].filter((s): s is string => s !== null);
    expectWritten(sentences, [...sampleNames, "Vendor"]);
  });

  it("says what a form version changes by the rules (wave 7, AU-10)", () => {
    const field = (over: object) => ({ slug: "f", label: name.field, type: "text", ...over });
    const choice = (labels: string[]) => ({
      type: "select",
      options: labels.map((label, i) => ({ id: `o${i}`, label })),
    });
    const before = {
      schemaVersion: 1 as const,
      fields: [
        field({ required: true, attribute: "a", description: "Help." }),
        field({ slug: "g", label: name.check, ...choice([name.outcome, name.role]) }),
        field({ slug: "h", label: name.milestone }),
      ],
    } as FormSchema;
    const after = {
      schemaVersion: 1 as const,
      fields: [
        field({ slug: "g", label: name.check, ...choice([name.outcome, name.policy]) }),
        field({ label: name.requirement, type: "number", attribute: "b" }),
        field({ slug: "n", label: name.other, ...choice([name.project]), required: true }),
      ],
    } as FormSchema;
    const attributes = { a: name.attribute, b: name.actor };
    expectWritten(
      [
        ...formChanges(null, before, attributes),
        ...formChanges(before, after, attributes),
        ...formChanges(after, before, attributes),
        // An option renamed and options reordered, matched by id (review S1).
        ...formChanges(
          after,
          {
            ...after,
            fields: after.fields.map((f) =>
              f.options ? { ...f, options: [...f.options].reverse() } : f,
            ),
          },
          attributes,
        ),
      ],
      sampleNames,
    );
  });

  it("writes the explanations no other case here reads, by the rules", () => {
    const ok = okAt(at(10));
    const quote = document(2, "documents", "doc-quote", "v1");
    const just = document(2, "documents", "doc-just", "v1", { documentTypeSlug: "justification" });
    const base = renamed(
      caseWith({
        evidence: [quote, just],
        decisions: [
          decision(3, "documents", "ana", { outcome: "Submit", evidenceIds: [quote.id, just.id] }),
          decision(4, "budget", "sam"),
          decision(5, "legal", "lee"),
        ],
        lastSequence: 5,
      }),
    );
    const read = (s: CaseState, when = at(10), reader?: string) => {
      const e = evaluate(s, when, actors.kim, reader);
      return [
        ...e.requirements.flatMap((r) => [
          r.explanation,
          r.whyRequired,
          r.dueSentence,
          r.whyYouMayAct,
          ...r.needsReconfirmation.map((x) => x.trigger),
        ]),
        ...e.stages.map((x) => x.explanation),
        ...e.blockers,
      ].filter((x): x is string => typeof x === "string");
    };
    // A Return reopens what it sends back, and the Approval waits for its resubmission.
    const returned = ok(
      base,
      decide("approval", "Return", { rationale: "The quote is old" }),
      actors.kim,
    );
    const remove = {
      command: "remove-requirement",
      requirementId: "budget",
      reason: "Below the bar",
    } as const;
    const extra: Requirement = {
      id: "extra",
      name: "Insurance Record Check",
      kind: "review",
      satisfiedBy: { atLeast: 2 },
      assignment: { role: "Finance" },
      outcomes: [{ name: "Approve", effect: "satisfies" }],
    };
    const add = {
      command: "add-requirement",
      requirement: extra,
      reason: "Insurer asks",
      references,
    } as const;
    const sentences = [
      ...read(returned.state),
      ...read(ok(base, remove, actors.kim).state),
      ...read(ok(base, add, actors.kim).state),
      ...read({ ...base, policies: base.policies.filter((p) => p.versionId !== "pp-v2") }),
      ...read(renamed(caseWith()), at(9)),
      ...read(renamed(caseWith()), at(200)),
      ...read(partyCase({ names: { ...partyCase().names, parties: {} } }), at(10), "dana"),
      consequence(evaluate(base, at(10)), returned.after, {
        caseName: "Case 4",
        requirementId: "approval",
        outcome: "Return",
      }),
      `${describeTests(name.attribute, { not: ["a", "b"] })}.`,
    ];
    const said = sentences.join(" ");
    for (const part of [
      "returned it from",
      "waits for it to be resubmitted",
      "was removed.",
      "was removed by",
      "was added by",
      "(no version in force today)",
      "It is due on",
      "days ago.",
      "You were asked to act on this step.",
      "stage is active",
      "stage begins at",
      "pending.",
      "neither",
    ])
      expect(said).toContain(part);
    expectWritten(
      sentences.map((x) => (/^[a-z]/.test(x) ? `Returning it ${x}` : x)),
      [
        ...stateNames(base),
        ...stateNames(partyCase()),
        "Insurance Record Check",
        name.attribute,
        "you",
      ],
    );
  });
});
