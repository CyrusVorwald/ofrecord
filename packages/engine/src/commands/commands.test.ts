import {
  type Check,
  commandContracts,
  historyCommands,
  type ProcessDefinition,
  type Requirement,
  type RuleTable,
} from "@ofrecord/schemas";
import { EVIDENCE_PER_CASE_MAX } from "@ofrecord/schemas/limits";
import { describe, expect, it } from "vitest";
import { normalize, normalizeRequirement } from "../definition.ts";
import { definitionSentences } from "../definition-sentences.ts";
import { consequence, difference } from "../difference.ts";
import { commandPermissions } from "../evaluate/actions.ts";
import { delegationStanding } from "../evaluate/delegations.ts";
import { asks, evaluate } from "../evaluate/index.ts";
import { check, checkActor, withChecks } from "../fixtures/checks.ts";
import { conditional, conditioned } from "../fixtures/conditions.ts";
import {
  bothDocuments,
  purchaseRequest,
  references,
  withMilestone,
  withRequirement,
} from "../fixtures/purchase-request.ts";
import { engineProvenRefusals } from "../fixtures/refusal-proofs.ts";
import {
  actors,
  at,
  caseWith,
  change,
  decision,
  document,
  okAt,
  reassignment,
  upload,
} from "../fixtures/state.ts";
import { largeOrNew, vendorRisk, withTable } from "../fixtures/tables.ts";
import { addFileRefusal } from "../index.ts";
import { closedReason, reassignedRequirements } from "../projections.ts";
import { refusals } from "../refusals.ts";
import type { Actor, CaseState, Delegation } from "../state.ts";
import type { Command } from "./context.ts";
import { tightened } from "./lifecycle.ts";
import {
  type CommandInput,
  decideBlocker,
  historyCommand,
  preview,
  run,
  startCase,
} from "./run.ts";

const now = at(10);
let n = 0;
const id = (p: string) => `${p}-${++n}`;

const ok = okAt(now);
/** Each command's contract errors, which every refusal a fixture here draws must be among. */
const listed = new Map<string, readonly string[]>(
  commandContracts.map((c) => [c.name, c.errors ?? []]),
);
/** Each `<command>:<code>` a fixture here drew, which the reverse half checks after them all. */
const drawn = new Set<string>();
function refused(state: CaseState, input: CommandInput, actor: Actor, when = now) {
  const r = run(state, input, actor, when);
  if (r.ok) throw new Error("expected a refusal");
  // A claim is a reassignment its own operation answers for.
  const command = "claim" in input ? "claim-assignment" : input.command;
  expect(listed.get(command), `${command}'s contract lists ${r.refusal.code}`).toContain(
    r.refusal.code,
  );
  drawn.add(`${command}:${r.refusal.code}`);
  return r.refusal;
}
const status = (r: { after: { requirements: { id: string; status: string }[] } }, rid: string) =>
  r.after.requirements.find((x) => x.id === rid)?.status;

const requirement = (e: ReturnType<typeof evaluate>, id: string) =>
  e.requirements.find((r) => r.id === id);

const quote = document(2, "documents", "doc-quote", "v1", { documentTypeSlug: "quote" });
const justification = document(3, "documents", "doc-just", "v1", {
  documentTypeSlug: "justification",
});
const submitted = () =>
  caseWith({
    evidence: [quote, justification],
    decisions: [decision(4, "documents", "ana", { outcome: "Submit" })],
    lastSequence: 4,
  });
const submittedWith = (patch: Partial<CaseState>) => caseWith({ ...submitted(), ...patch });
const reviewed = () =>
  caseWith({
    ...submitted(),
    decisions: [
      ...submitted().decisions,
      decision(5, "budget", "sam"),
      decision(6, "legal", "lee"),
    ],
    lastSequence: 6,
  });
const decideOn = (
  requirementId: string,
  outcome: string,
  extra: Partial<Extract<CommandInput, { command: "decide" }>> = {},
): CommandInput => ({
  command: "decide",
  requirementId,
  decisionId: id("d"),
  outcome,
  ...extra,
});

describe("decide", () => {
  it("records a Decision with the Policy versions in force and the deadline", () => {
    const r = ok(
      submitted(),
      decideOn("budget", "Approve", { evidenceIds: [quote.id] }),
      actors.sam,
    );
    expect(r.decision).toMatchObject({
      requirementId: "budget",
      deciderId: "sam",
      effect: "satisfies",
      policyVersionIds: ["pp-v2"],
      authority: "eligibility",
    });
    expect(r.decision?.dueAt).toEqual(at(1 + 72));
    expect(status(r, "budget")).toBe("satisfied");
    expect(r.entry).toMatchObject({
      command: "decide",
      requirementId: "budget",
      authority: "eligibility",
      milestonesBefore: [],
      milestonesAfter: [],
    });
    expect(r.entry.requirementStatusesBefore.budget).toBe("open");
    expect(r.entry.requirementStatusesAfter.budget).toBe("satisfied");
    expect(r.entry.detail).toEqual({ changes: [] });
    expect(r.events).toContainEqual({
      type: "case.requirement_changed",
      payload: { requirement_id: "budget", from: "open", to: "satisfied" },
    });
    expect(r.assignments.some((a) => a.requirementId === "budget")).toBe(false);
    expect(r.events.filter((e) => e.type === "case.stage_changed")).toEqual([]);
    expect(closedReason(r.after, { requirementId: "budget", assigneeActorId: null })).toBe(
      "completed",
    );
    expect(r.difference.sentences).toEqual([]);
  });

  it("refuses with plain reasons", () => {
    const s = submitted();
    expect(refused(caseWith(), decideOn("budget", "Approve"), actors.sam)).toEqual(
      refusals.blocked("Budget review", "decided", ["Quote"]),
    );
    expect(refused(s, decideOn("budget", "Approve"), actors.lee)).toEqual(
      refusals.notEligible("Lee Park", "decide Budget review"),
    );
    expect(refused(s, decideOn("budget", "Approve"), actors.system)).toEqual(
      refusals.notHuman("System", "decide Budget review"),
    );
    expect(refused(s, decideOn("budget", "Maybe"), actors.sam)).toEqual(
      refusals.unknownOutcome("Budget review", "Maybe", ["Approve", "Return"]),
    );
    expect(refused(s, decideOn("budget", "Return"), actors.sam)).toEqual(
      refusals.rationaleRequired("Return", "Budget review"),
    );
    expect(refused(s, decideOn("nope", "Approve"), actors.sam)).toEqual(
      refusals.unknownRequirement(),
    );
    const noPolicy = { ...s, policies: s.policies.filter((p) => p.versionId !== "pp-v2") };
    expect(refused(noPolicy, decideOn("budget", "Approve"), actors.sam)).toEqual(
      refusals.noPolicyVersion("Procurement policy", "Budget review", "decided"),
    );
    // Sam alone may act and is asked already, so there is nothing to assign.
    expect(evaluate(noPolicy, now, actors.sam).actions).toEqual([
      { command: "add-evidence" },
      { command: "set-fact" },
    ]);
    expect(
      refused(caseWith({ definition: bothDocuments }), decideOn("documents", "Submit"), actors.ana),
    ).toEqual(
      refusals.evidenceMissing(
        "Quote",
        "Submit",
        ["The quote is missing.", "The justification is missing."],
        ["the quote", "the justification"],
      ),
    );
    const removed = ok(
      s,
      { command: "remove-requirement", requirementId: "budget", reason: "Renewal." },
      actors.kim,
    );
    expect(refused(removed.state, decideOn("budget", "Approve"), actors.sam, at(11))).toEqual(
      refusals.removedRequirement("Budget review", now),
    );
  });

  it("refuses a Decision that cites superseded Evidence and allows stale Evidence", () => {
    const newer = document(5, "documents", "doc-quote", "v2");
    const s = caseWith({
      ...submitted(),
      evidence: [quote, justification, newer],
      lastSequence: 5,
    });
    expect(
      refused(s, decideOn("budget", "Approve", { evidenceIds: [quote.id] }), actors.sam),
    ).toEqual(refusals.evidenceReplaced("Budget review"));
    const stale = caseWith({
      ...submitted(),
      evidence: [{ ...quote, documentCurrentVersionId: "v9" }, justification],
    });
    const r = ok(stale, decideOn("budget", "Approve", { evidenceIds: [quote.id] }), actors.sam);
    expect(r.decision?.evidenceIds).toEqual([quote.id]);
    expect(status(r, "budget")).toBe("satisfied");
  });

  it("enforces separation of duties", () => {
    expect(refused(reviewed(), decideOn("approval", "Approve"), actors.ana)).toEqual(
      refusals.separationOfDuties("Ana Ruiz", "Quote", "Approval"),
    );
    ok(reviewed(), decideOn("approval", "Approve"), actors.kim);
  });

  it("keeps a barred person from waiving or removing what they may not decide, but an organization owner", () => {
    const s = caseWith({ ...submitted(), submitterId: "kim" });
    const waive = {
      command: "waive-requirement",
      requirementId: "budget",
      reason: "Urgent",
    } as const;
    const remove = { ...waive, command: "remove-requirement" } as const;
    expect(refused(s, waive, actors.kim)).toEqual(
      refusals.submitterBarred("Kim Chen", "Budget review", "they", "waive"),
    );
    expect(refused(s, remove, actors.kim)).toEqual(
      refusals.submitterBarred("Kim Chen", "Budget review", "they", "remove"),
    );
    const offered = evaluate(s, now, actors.kim).actions.filter(
      (a) => "requirementId" in a && a.requirementId === "budget",
    );
    expect(offered.map((a) => a.command)).not.toContain("waive-requirement");
    expect(offered.map((a) => a.command)).not.toContain("remove-requirement");
    // Someone who decided a Requirement the rule names is barred the same way.
    const ana: Actor = { ...actors.ana, permissions: [...actors.kim.permissions] };
    expect(refused(reviewed(), { ...waive, requirementId: "approval" }, ana)).toEqual(
      refusals.separationOfDuties("Ana Ruiz", "Quote", "Approval", "they", "waive"),
    );
    // An Organization owner may, and the entry records the bypass for its sentence and the audit log.
    const owner: Actor = { ...actors.kim, permissions: [...actors.kim.permissions, "org.manage"] };
    const waived = ok(s, waive, owner);
    expect(waived.entry.detail.separation_bypassed).toEqual({ requirement_id: null });
    expect(evaluate(s, now, owner).actions).toContainEqual({
      command: "waive-requirement",
      requirementId: "budget",
      authority: "waive",
    });
    const unbarred = ok(caseWith({ ...submitted(), submitterId: "ana" }), waive, owner);
    expect(unbarred.entry.detail.separation_bypassed).toBeUndefined();
  });

  it("never lets an agent past separation of duties, whatever its grants (ADR 0017, section 5)", () => {
    const s = caseWith({ ...submitted(), submitterId: "kim" });
    const waive = {
      command: "waive-requirement",
      requirementId: "budget",
      reason: "Urgent",
    } as const;
    // An Agent whose Sponsor holds org.manage would hold it too; the bypass stays a person's.
    const agent: Actor = {
      ...actors.kim,
      kind: "agent",
      permissions: [...actors.kim.permissions, "org.manage"],
    };
    expect(refused(s, waive, agent)).toEqual(
      refusals.submitterBarred("Kim Chen", "Budget review", "they", "waive"),
    );
    expect(refused(s, { ...waive, command: "remove-requirement" }, agent).code).toBe(
      "separation-of-duties",
    );
    const offered = evaluate(s, now, agent).actions.filter(
      (a) => "requirementId" in a && a.requirementId === "budget",
    );
    expect(offered.map((a) => a.command)).not.toContain("waive-requirement");
    expect(offered.map((a) => a.command)).not.toContain("remove-requirement");
    for (const kind of ["automation", "api_token", "system", "check"] as const)
      expect(refused(s, waive, { ...agent, kind }).code).toBe("separation-of-duties");
  });

  it("keeps the person who submitted the case from a requirement distinct from the submitter", () => {
    const s = caseWith({ ...reviewed(), submitterId: "kim" });
    expect(refused(s, decideOn("approval", "Approve"), actors.kim)).toEqual(
      refusals.submitterBarred("Kim Chen", "Approval"),
    );
    expect(
      refused(s, { command: "reassign", requirementId: "approval", actorIds: ["kim"] }, actors.kim),
    ).toEqual(refusals.reassignSubmitter("Kim Chen", "Approval"));
    const approval = evaluate(s, now, actors.kim, "kim").requirements.find(
      (r) => r.id === "approval",
    );
    expect(approval?.barred).toEqual([
      {
        actorId: "ana",
        reason: "Ana Ruiz cannot decide Approval because they decided Quote.",
      },
      { actorId: "kim", reason: "You cannot decide Approval because you submitted the case." },
    ]);
    expect(approval?.eligible).toEqual([]);
    // Without the rule, the person who submitted the case decides as anyone eligible does.
    const off = withRequirement("approval", { distinctFromSubmitter: undefined });
    ok(caseWith({ ...s, definition: off }), decideOn("approval", "Approve"), actors.kim);
  });

  it("records a second satisfying Decision without changing the count and closes the open Assignment", () => {
    const two = withRequirement("budget", {
      assignment: { members: ["sam@example.org", "lee@example.org"] },
    });
    const s = caseWith({
      ...submitted(),
      definition: two,
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    const first = ok(s, decideOn("budget", "Approve"), actors.sam);
    expect(first.assignments.some((a) => a.assigneeActorId === "lee")).toBe(false);
    expect(closedReason(first.after, { requirementId: "budget", assigneeActorId: "lee" })).toBe(
      "no_longer_needed",
    );
    expect(closedReason(first.after, { requirementId: "budget", assigneeActorId: "sam" })).toBe(
      "completed",
    );
    const second = ok(first.state, decideOn("budget", "Approve"), actors.lee);
    expect(second.after.requirements.find((r) => r.id === "budget")?.satisfiedBy).toHaveLength(2);
    expect(second.after.requirements.find((r) => r.id === "budget")?.remaining.decided).toBe(1);
    expect(second.difference.sentences).toEqual([]);
    for (const assigneeActorId of ["sam", "lee"]) {
      expect(closedReason(second.after, { requirementId: "budget", assigneeActorId })).toBe(
        "completed",
      );
    }
    expect(closedReason(second.after, { requirementId: "legal", assigneeActorId: "lee" })).toBe(
      "no_longer_needed",
    );
  });

  it("returns, supersedes the returned Decisions, and blocks the returner until resubmission", () => {
    const base = reviewed();
    const input = decideOn("approval", "Return", { rationale: "Quote is out of date." });
    const p = preview(base, input, actors.kim, now);
    expect(p.ok && p.difference.sentences).toEqual([
      "This reopens Quote and requires Budget review and Legal review to reconfirm.",
      "The Reviewed milestone would no longer be reached.",
    ]);
    const r = ok(base, input, actors.kim);
    expect(r.entry.detail.changes.map((c) => c.kind)).toEqual(["returned"]);
    expect(r.entry.detail.changes[0]).toMatchObject({
      kind: "returned",
      requirementId: "documents",
      byRequirementId: "approval",
    });
    expect(r.supersededDecisionIds).toEqual([base.decisions[0]?.id]);
    expect(
      r.entry.detail.changes.filter((c) => c.kind === "returned").map((c) => c.requirementId),
    ).toEqual(["documents"]);
    expect(status(r, "documents")).toBe("open");
    expect(status(r, "approval")).toBe("blocked");
    expect(r.events).toContainEqual({
      type: "case.milestone_lost",
      payload: { milestone_id: "reviewed" },
    });
    expect(r.entry.detail.opened).toBeUndefined();
  });

  it("names a returned dependency once, as the Return it waits for", () => {
    const input = decideOn("budget", "Return", { rationale: "Quote is out of date." });
    const p = preview(submitted(), input, actors.sam, now);
    if (!p.ok) throw new Error(p.refusal.message);
    expect(p.after.requirements.find((r) => r.id === "budget")?.blockedBy).toEqual(["documents"]);
    expect(
      consequence(p.before, p.after, {
        caseName: "Case 35",
        requirementId: "budget",
        outcome: "Return",
      }),
    ).toBe("sends Quote back for resubmission. Waiting on Ana Ruiz for Quote.");
    const r = ok(submitted(), input, actors.sam);
    expect(refused(r.state, decideOn("budget", "Approve"), actors.sam, at(11))).toEqual(
      refusals.blocked("Budget review", "decided", ["Quote to be resubmitted"]),
    );
  });

  it("rejects and ends the Case, after which every command is refused", () => {
    const r = ok(
      reviewed(),
      decideOn("approval", "Reject", { rationale: "Over budget." }),
      actors.kim,
    );
    expect(r.ended).toEqual({ state: "rejected" });
    expect(r.after.ended?.state).toBe("rejected");
    expect(r.difference.sentences).toEqual(["This ends the case as rejected."]);
    expect(r.events).toContainEqual({ type: "case.ended", payload: { state: "rejected" } });
    expect(r.entry.detail.changes.map((c) => c.kind)).toEqual(["ended"]);
    expect(
      refused(r.state, { command: "set-fact", attribute: "amount", value: 1 }, actors.kim, at(11)),
    ).toEqual(refusals.ended("rejected", now));
  });

  it("says what a decision does, leading with its outcome, then whom the case waits on", () => {
    const said = (state: CaseState, input: CommandInput, actor: Actor) => {
      const p = preview(state, input, actor, now);
      if (!p.ok) throw new Error(p.refusal.message);
      const r = input.command === "decide" ? input : undefined;
      return consequence(p.before, p.after, {
        caseName: "Case 35",
        ...(r ? { requirementId: r.requirementId, outcome: r.outcome } : {}),
      });
    };
    expect(said(reviewed(), decideOn("approval", "Approve"), actors.kim)).toBe(
      "ends Case 35 as approved.",
    );
    expect(said(submitted(), decideOn("budget", "Approve"), actors.sam)).toBe(
      "satisfies Budget review. Waiting on Lee Park for Legal review.",
    );
    expect(
      said(reviewed(), decideOn("approval", "Return", { rationale: "Out of date." }), actors.kim),
    ).toBe(
      "sends Quote back for resubmission and requires Budget review and Legal review to reconfirm. The Reviewed milestone would no longer be reached. Waiting on Ana Ruiz for Quote.",
    );
    const lee = said(submitted(), decideOn("legal", "Approve"), actors.lee);
    expect(lee).toBe("satisfies Legal review. Waiting on Sam Lee for Budget review.");
    const twice = caseWith({
      ...submitted(),
      definition: withRequirement("budget", {
        satisfiedBy: { atLeast: 2 },
        assignment: { members: ["sam@example.org", "lee@example.org"] },
      }),
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    expect(said(twice, decideOn("budget", "Approve"), actors.sam)).toBe(
      "counts toward Budget review. Waiting on Lee Park for Budget review and Legal review.",
    );
    const nowhere = caseWith({
      ...submitted(),
      definition: withRequirement("approval", {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["legal"] },
        ],
      }),
      facts: { amount: 1000 },
      decisions: [...submitted().decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
    });
    expect(
      said(nowhere, decideOn("approval", "Return", { rationale: "Out of date." }), actors.kim),
    ).toBe("keeps Approval open. Waiting on you for Approval.");
    const nothing = preview(
      reviewed(),
      { command: "set-fact", attribute: "amount", value: 30000 },
      actors.ana,
      now,
    );
    if (!nothing.ok) throw new Error(nothing.refusal.message);
    expect(consequence(nothing.before, nothing.after, { caseName: "Case 35" })).toBe(
      "requires Legal review to reconfirm. Quote and Budget review remain valid. The Reviewed milestone would no longer be reached. Waiting on Lee Park for Legal review.",
    );
    expect(consequence(nothing.before, nothing.before, { caseName: "Case 35" })).toBe(
      "changes nothing else.",
    );
    // A reopening that loses a milestone leads with the loss, not with "nothing else".
    const reopening = preview(
      reviewed(),
      { command: "reopen-requirement", requirementId: "budget", reason: "Recheck." },
      actors.kim,
      now,
    );
    if (!reopening.ok) throw new Error(reopening.refusal.message);
    expect(
      consequence(reopening.before, reopening.after, {
        caseName: "Case 35",
        requirementId: "budget",
      }),
    ).toBe(
      "means the Reviewed milestone would no longer be reached. Waiting on Sam Lee for Budget review.",
    );
    // A waiver that frees what waited on it opens those, and says whom the case then waits on.
    const waiving = preview(
      caseWith(),
      { command: "waive-requirement", requirementId: "documents", reason: "Vendor on file." },
      actors.kim,
      now,
    );
    if (!waiving.ok) throw new Error(waiving.refusal.message);
    expect(
      consequence(waiving.before, waiving.after, {
        caseName: "Case 35",
        requirementId: "documents",
      }),
    ).toBe(
      "opens Budget review and Legal review. Waiting on Sam Lee for Budget review and on Lee Park for Legal review.",
    );
  });

  it("addresses a preview to its actor", () => {
    const p = preview(submitted(), decideOn("budget", "Approve"), actors.sam, now);
    expect(p.ok && p.before.headline).toBe(
      "Waiting on you for Budget review and on Lee Park for Legal review.",
    );
  });

  it("reaches the final Milestone and ends the Case as approved", () => {
    const p = preview(reviewed(), decideOn("approval", "Approve"), actors.kim, now);
    expect(p.ok && p.difference.sentences).toEqual([
      "This reaches the Approved milestone and ends the case as approved.",
    ]);
    const r = ok(reviewed(), decideOn("approval", "Approve"), actors.kim);
    expect(r.ended).toEqual({ state: "approved" });
    expect(r.entry.detail.changes.map((c) => c.kind)).toEqual(["ended"]);
    expect(r.entry.milestonesAfter).toEqual(["reviewed", "approved"]);
    // The entry records the Stages active after it: none, once the Case has ended.
    expect(r.entry.stagesAfter).toEqual([]);
    expect(r.assignments).toEqual([]);
  });

  it("refuses a decision whose shown evidence differs from the current set, even at the same size", () => {
    const newer = document(5, "documents", "doc-quote", "v2");
    const state = submittedWith({ evidence: [quote, justification, newer], lastSequence: 5 });
    const decide = (shownEvidenceIds: string[]): CommandInput => ({
      command: "decide",
      requirementId: "budget",
      decisionId: `d-${shownEvidenceIds.length}-${shownEvidenceIds[0]}`,
      outcome: "Approve",
      shownEvidenceIds,
    });
    // The current set is the newer quote and the justification; the replaced quote is not in it.
    expect(ok(state, decide([newer.id, justification.id]), actors.sam).decision).toBeDefined();
    for (const shown of [[quote.id, justification.id], [newer.id]])
      expect(refused(state, decide(shown), actors.sam).code).toBe("evidence-replaced");
  });

  it("refuses a shown set that names more than the current evidence", () => {
    const r = refused(
      submitted(),
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-more",
        outcome: "Approve",
        shownEvidenceIds: [quote.id, justification.id, "e-gone"],
      },
      actors.sam,
    );
    expect(r.code).toBe("evidence-replaced");
  });

  it("waits for a dependency it returned only as the Return", () => {
    const returning = withRequirement("budget", {
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents"] },
      ],
    });
    const r = ok(
      submittedWith({ definition: returning }),
      {
        command: "decide",
        requirementId: "budget",
        decisionId: "d-ret",
        outcome: "Return",
        rationale: "The quote is old.",
      },
      actors.sam,
    );
    expect(requirement(r.after, "budget")?.blockedBy).toEqual(["documents"]);
  });

  it("records no Return to a target that does not apply", () => {
    const returning = withRequirement("approval", {
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["documents", "legal"] },
      ],
    });
    // At 10,000 Legal review does not apply, so Approval waits only for the budget review.
    const state = submittedWith({
      definition: returning,
      facts: { amount: 10000 },
      decisions: [
        decision(4, "documents", "ana", { outcome: "Submit" }),
        decision(5, "budget", "sam"),
      ],
      lastSequence: 5,
    });
    const r = ok(
      state,
      {
        command: "decide",
        requirementId: "approval",
        decisionId: "d-app",
        outcome: "Return",
        rationale: "Missing a page.",
      },
      actors.kim,
    );
    expect(
      r.entry.detail.changes.flatMap((c) => (c.kind === "returned" ? [c.requirementId] : [])),
    ).toEqual(["documents"]);
  });

  it("supersedes nothing by a decision that does not return", () => {
    const two = submittedWith({
      definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
      decisions: [...submitted().decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
    });
    const r = ok(
      two,
      { command: "decide", requirementId: "budget", decisionId: "d-lee", outcome: "Approve" },
      actors.lee,
    );
    expect(r.supersededDecisionIds).toEqual([]);
  });
});

describe("decideBlocker", () => {
  // Quality J-4: what refuses a decision before its Outcome is read, as `decide` itself refuses it.
  const ended = () =>
    ok(reviewed(), decideOn("approval", "Reject", { rationale: "Over budget." }), actors.kim).state;
  const cases: [string, CaseState, string, Actor][] = [
    ["someone who may not decide it", submitted(), "budget", actors.ana],
    ["a Requirement that waits on others", submitted(), "approval", actors.kim],
    ["an unknown Requirement", submitted(), "nowhere", actors.sam],
    ["an ended Case", ended(), "budget", actors.sam],
  ];
  for (const [what, state, requirementId, actor] of cases) {
    it(`says what decide says for ${what}`, () => {
      const blocker = decideBlocker(state, requirementId, actor, now);
      const tried = refused(state, decideOn(requirementId, "Approve"), actor);
      expect(blocker).toEqual(tried);
    });
  }

  it("is null for someone who may decide, whatever the Outcome would need", () => {
    expect(decideBlocker(submitted(), "budget", actors.sam, now)).toBeNull();
    // `decide` still refuses an Outcome the Requirement does not offer; the blocker never reads one.
    expect(run(submitted(), decideOn("budget", "Maybe"), actors.sam, now).ok).toBe(false);
  });
});

describe("reconfirm", () => {
  const affected = () => {
    const s = submitted();
    const budget = decision(5, "budget", "sam", { evidenceIds: [quote.id] });
    const newer = document(6, "documents", "doc-quote", "v2");
    return {
      state: caseWith({
        ...s,
        evidence: [...s.evidence, newer],
        decisions: [...s.decisions, budget],
        lastSequence: 6,
      }),
      budget,
      newer,
    };
  };

  it("clears the affected Decision against the current Evidence", () => {
    const { state, budget, newer } = affected();
    const r = ok(
      state,
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
      actors.sam,
    );
    expect(r.decision).toMatchObject({
      kind: "reconfirm",
      reconfirmsDecisionId: budget.id,
      evidenceIds: [newer.id],
      outcome: "Reconfirm",
      effect: "satisfies",
      authority: "eligibility",
      dueAt: at(1 + 72),
    });
    expect(r.entry).toMatchObject({ command: "reconfirm", decisionId: r.decision?.id });
    expect(status(r, "budget")).toBe("satisfied");
    expect(r.entry.requirementStatusesBefore.budget).toBe("needs_reconfirmation");
  });

  it("refuses when nothing needs reconfirming, when superseded, and when ineligible", () => {
    const { state, budget } = affected();
    expect(
      refused(
        state,
        { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
        actors.lee,
      ).code,
    ).toBe("not-eligible");
    expect(
      refused(
        state,
        { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: "ghost" },
        actors.sam,
      ),
    ).toEqual(refusals.unknownDecision());
    const fine = ok(
      state,
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
      actors.sam,
    );
    expect(
      refused(
        fine.state,
        { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
        actors.sam,
      ),
    ).toEqual(refusals.reconfirmNotNeeded("Budget review"));
    // A reconfirmation is no decision to reconfirm.
    expect(
      refused(
        fine.state,
        {
          command: "reconfirm",
          decisionId: id("d"),
          reconfirmsDecisionId: fine.decision?.id as string,
        },
        actors.sam,
      ),
    ).toEqual(refusals.unknownDecision());
    const reopened = ok(
      fine.state,
      { command: "reopen-requirement", requirementId: "budget", reason: "Recheck." },
      actors.kim,
    );
    expect(reopened.supersededDecisionIds).toEqual([budget.id, fine.decision?.id]);
    expect(
      refused(
        reopened.state,
        { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
        actors.sam,
      ),
    ).toEqual(refusals.decisionSuperseded("Budget review"));
  });

  it("refuses, and does not offer, a reconfirmation the Requirement could not take as a decision", () => {
    const { state, budget } = affected();
    const reconfirm: CommandInput = {
      command: "reconfirm",
      decisionId: id("d"),
      reconfirmsDecisionId: budget.id,
    };
    const noPolicy = { ...state, policies: state.policies.filter((p) => p.versionId !== "pp-v2") };
    expect(refused(noPolicy, reconfirm, actors.sam)).toEqual(
      refusals.noPolicyVersion("Procurement policy", "Budget review", "reconfirmed"),
    );
    const reopened = ok(
      state,
      { command: "reopen-requirement", requirementId: "documents", reason: "Recheck." },
      actors.kim,
    );
    expect(refused(reopened.state, reconfirm, actors.sam, at(11))).toEqual(
      refusals.blocked("Budget review", "reconfirmed", ["Quote"]),
    );
    const waived = ok(
      state,
      { command: "waive-requirement", requirementId: "budget", reason: "Covered." },
      actors.kim,
    );
    expect(refused(waived.state, reconfirm, actors.sam)).toEqual(
      refusals.notOpen("Budget review", "reconfirmed", "waived"),
    );
    for (const s of [noPolicy, waived.state]) {
      expect(evaluate(s, now, actors.sam).actions.map((a) => a.command)).not.toContain("reconfirm");
    }
  });

  it("cites the newest Evidence on a second reconfirmation", () => {
    const { state, budget } = affected();
    const first = ok(
      state,
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
      actors.sam,
    );
    const newest = document(8, "documents", "doc-quote", "v3");
    const second = ok(
      { ...first.state, evidence: [...first.state.evidence, newest], lastSequence: 8 },
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budget.id },
      actors.sam,
      at(11),
    );
    expect(second.decision?.evidenceIds).toEqual([newest.id]);
  });

  it("asks an affected decider again under atLeast and all, to reconfirm or decide anew", () => {
    for (const satisfiedBy of [{ atLeast: 2 }, { all: true }] as const) {
      const sam = decision(5, "budget", "sam", { evidenceIds: [quote.id] });
      const lee = decision(6, "budget", "lee", { evidenceIds: [quote.id] });
      const state = caseWith({
        ...submitted(),
        definition: withRequirement("budget", { satisfiedBy }),
        eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
        evidence: [quote, justification, document(7, "documents", "doc-quote", "v2")],
        decisions: [...submitted().decisions, sam, lee],
        lastSequence: 7,
      });
      const budget = evaluate(state, now, actors.sam).requirements.find((r) => r.id === "budget");
      expect(budget?.explanation).toContain("Waiting on Sam Lee and Lee Park.");
      expect(
        evaluate(state, now, actors.sam)
          .actions.filter((a) => a.requirementId === "budget")
          .map((a) => a.command),
      ).toEqual(["decide", "reconfirm", "reconfirm"]);
      const again = ok(
        state,
        { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: sam.id },
        actors.sam,
      );
      expect(again.decision?.deciderId).toBe("sam");
      expect(ok(state, decideOn("budget", "Approve"), actors.lee).decision?.deciderId).toBe("lee");
    }
  });
});

describe("add-evidence and facts", () => {
  it("binds a Version and names what it supersedes", () => {
    const s = submitted();
    const r = ok(
      s,
      {
        command: "add-evidence",
        evidenceId: id("e"),
        kind: "document",
        requirementId: "documents",
        documentId: "doc-quote",
        documentVersionId: "v2",
        documentCurrentVersionId: "v2",
        documentTypeSlug: "quote",
      },
      actors.ana,
    );
    expect(r.supersedesEvidenceId).toBe(quote.id);
    expect(r.entry).toMatchObject({ command: "add_evidence", evidenceIds: [r.evidence?.id] });
    expect(
      refused(
        s,
        {
          command: "add-evidence",
          evidenceId: id("e"),
          kind: "document",
          requirementId: "ghost",
          documentId: "x",
          documentVersionId: "v1",
        },
        actors.ana,
      ).code,
    ).toBe("unknown-requirement");
    expect(
      refused(
        s,
        {
          command: "add-evidence",
          evidenceId: id("e"),
          kind: "document",
          documentId: "x",
          documentVersionId: "v1",
        },
        actors.system,
      ).code,
    ).toBe("not-permitted");
  });

  it("refuses the version already bound toward the same requirement and role", () => {
    const s = submitted();
    const again: CommandInput = {
      command: "add-evidence",
      evidenceId: id("e"),
      kind: "document",
      requirementId: "documents",
      documentId: "doc-quote",
      documentVersionId: "v1",
      documentCurrentVersionId: "v1",
      documentTypeSlug: "quote",
    };
    expect(refused(s, again, actors.ana)).toEqual(
      refusals.evidenceAlreadyAdded("The quote", "Quote"),
    );
    const documents = evaluate(s, now).requirements.find((r) => r.id === "documents");
    expect(documents?.status).toBe("satisfied");
    expect(documents?.evidence.superseded).toEqual([]);
    // An earlier version bound again after a newer one replaced it, and a second response to the
    // same form, are new bindings.
    const newer = ok(s, { ...again, documentVersionId: "v2" }, actors.ana);
    expect(
      ok(newer.state, { ...again, evidenceId: id("e") }, actors.ana, at(11)).supersedesEvidenceId,
    ).toBe(newer.evidence?.id);
    const response = (formResponseId: string): CommandInput => ({
      command: "add-evidence",
      evidenceId: id("e"),
      kind: "form_response",
      requirementId: "documents",
      formId: "purchase-request",
      formResponseId,
    });
    const first = ok(s, response("fr-1"), actors.ana);
    expect(ok(first.state, response("fr-2"), actors.ana, at(11)).supersedesEvidenceId).toBe(
      first.evidence?.id,
    );
    // The same version in another role, or toward no requirement, is another binding.
    expect(ok(s, { ...again, role: "Signed" }, actors.ana).supersedesEvidenceId).toBeUndefined();
    const { requirementId: _r, ...loose } = again;
    const unbound = ok(s, loose, actors.ana);
    expect(refused(unbound.state, { ...loose, evidenceId: id("e") }, actors.ana, at(11))).toEqual(
      refusals.evidenceAlreadyAdded("The quote"),
    );
  });

  it("refuses a new item on a Case holding the most it may, and takes a new version in its place (runtime R5-1)", () => {
    const s = submitted();
    const pad = Array.from({ length: EVIDENCE_PER_CASE_MAX - s.evidence.length }, (_, i) => ({
      id: id("pad"),
      sequence: 1,
      at: at(1),
      kind: "form_response" as const,
      formId: `form-${i}`,
      formResponseId: `response-${i}`,
    }));
    const full: CaseState = { ...s, evidence: [...s.evidence, ...pad] };
    const quote: CommandInput = {
      command: "add-evidence",
      evidenceId: id("e"),
      kind: "document",
      requirementId: "documents",
      documentId: "doc-quote",
      documentVersionId: "v2",
      documentCurrentVersionId: "v2",
      documentTypeSlug: "quote",
    };
    const { requirementId: _r, ...loose } = { ...quote, documentId: "doc-other" };
    expect(refused(full, loose, actors.ana)).toEqual(refusals.evidenceFull(EVIDENCE_PER_CASE_MAX));
    expect(refusals.evidenceFull(EVIDENCE_PER_CASE_MAX).message).toBe(
      "This case already holds 1,000 evidence items, the most a case can hold. Add a new version of a document already here instead.",
    );
    // A new version replaces the quote's, so the Case holds no more than before.
    expect(ok(full, quote, actors.ana).supersedesEvidenceId).toBeDefined();
    // One under the most, it is taken.
    ok({ ...full, evidence: full.evidence.slice(0, -1) }, loose, actors.ana);
    // The service refuses before it reads a file that would be a new item, and takes one that
    // would replace another.
    expect(addFileRefusal(full, "documents", actors.ana, now, { type: "quote" })).toBeNull();
    expect(
      addFileRefusal(full, "documents", actors.ana, now, { type: "quote", asNew: true }),
    ).toEqual(refusals.evidenceFull(EVIDENCE_PER_CASE_MAX));
  });

  it("adds evidence toward a requirement for those it is asked of and those who manage the route", () => {
    const toward = (requirementId?: string): CommandInput => ({
      command: "add-evidence",
      evidenceId: id("e"),
      kind: "document",
      ...(requirementId ? { requirementId } : {}),
      documentId: "doc-quote",
      documentVersionId: "v1",
      documentCurrentVersionId: "v1",
      documentTypeSlug: "quote",
    });
    const s = caseWith();
    expect(refused(s, toward("documents"), actors.sam)).toEqual(
      refusals.notEligible("Sam Lee", "add evidence toward Quote"),
    );
    ok(s, toward("documents"), actors.ana);
    ok(s, toward("documents"), actors.kim);
    // Toward no requirement, writing to the project is enough.
    ok(s, toward(), actors.sam);
  });

  it("previews what a fact change introduces or withdraws, and opens a Requirement once only", () => {
    const low = caseWith({
      facts: { amount: 1000 },
      openedAt: { documents: at(1), budget: at(1), approval: at(1) },
    });
    const up = preview(
      low,
      { command: "set-fact", attribute: "amount", value: 30000 },
      actors.ana,
      now,
    );
    expect(up.ok && up.difference).toMatchObject({
      introduced: ["legal"],
      sentences: ["This introduces Legal review."],
    });
    const applied = ok(low, { command: "set-fact", attribute: "amount", value: 30000 }, actors.ana);
    expect(applied.entry.command).toBe("set_fact");
    expect(applied.entry.detail.opened).toEqual([
      { requirement_id: "legal", at: now.toISOString() },
    ]);
    const down = ok(
      applied.state,
      { command: "set-fact", attribute: "amount", value: 100 },
      actors.ana,
      at(11),
    );
    expect(down.difference.sentences).toEqual(["This withdraws Legal review."]);
    const backUp = ok(
      down.state,
      { command: "set-fact", attribute: "amount", value: 40000 },
      actors.ana,
      at(12),
    );
    expect(backUp.entry.detail.opened).toBeUndefined();
    expect(backUp.state.openedAt.legal).toEqual(now);
    expect(
      refused(caseWith(), { command: "set-fact", attribute: "colour", value: "red" }, actors.ana),
    ).toEqual(refusals.unknownAttribute("colour"));
    // An object's own keys only: a name every plain object inherits is no attribute either.
    for (const attribute of ["constructor", "toString", "hasOwnProperty", "__proto__"])
      expect(
        refused(caseWith(), { command: "set-fact", attribute, value: null }, actors.ana).code,
      ).toBe("unknown-attribute");
  });

  it("re-evaluates only when a Record change matters", () => {
    const quiet = ok(
      caseWith(),
      { command: "reevaluate", facts: { vendor: "Acme" }, changedAttributes: ["vendor"] },
      actors.system,
    );
    expect(quiet.changed).toBe(false);
    const loud = ok(
      caseWith(),
      { command: "reevaluate", facts: { amount: 100 }, changedAttributes: ["amount"] },
      actors.system,
    );
    expect(loud.changed).toBe(true);
    expect(loud.entry.command).toBe("reevaluate");
    expect(loud.entry.detail.changed_attributes).toEqual(["amount"]);
    expect(status(loud, "legal")).toBe("withdrawn");
  });

  it("refuses, and does not offer, evidence from a Member who may not write", () => {
    const readOnly = {
      ...actors.ana,
      permissions: ["project.read", "project.assignments.complete"],
    } satisfies Actor;
    const r = refused(caseWith(), upload("documents", "quote", "e-x"), readOnly);
    expect(r.code).toBe("not-permitted");
    expect(
      evaluate(caseWith(), now, readOnly).actions.filter((a) => a.command === "add-evidence"),
    ).toEqual([]);
  });

  it("refuses a file from a Member who may not write, even one asked on the requirement", () => {
    const readOnly = {
      ...actors.ana,
      permissions: ["project.read", "project.assignments.complete"],
    } satisfies Actor;
    expect(addFileRefusal(caseWith(), "documents", readOnly, now)?.code).toBe("not-permitted");
  });

  it("refuses a file on an ended case first, as the command would, before the file is read", () => {
    const closed = ok(
      caseWith(),
      { command: "close-case", reason: "No longer needed." },
      actors.kim,
    );
    expect(
      addFileRefusal(closed.state, "documents", actors.ana, at(11), { type: "quote" }),
    ).toEqual(refusals.ended("closed", now));
  });

  it("names the Attribute a cleared fact leaves no row for, and only a cleared one", () => {
    const set = (value: Extract<CommandInput, { command: "set-fact" }>["value"]) =>
      ok(caseWith(), { command: "set-fact", attribute: "amount", value }, actors.kim).entry.detail
        .changed_attributes;
    expect(set(null)).toEqual(["amount"]);
    expect(set([])).toEqual(["amount"]);
    expect(set(["x"])).toBeUndefined();
    expect(set(20000)).toBeUndefined();
  });
});

describe("requirement changes", () => {
  it("adds a Requirement mid-Case that blocks the end until satisfied (criterion 2)", () => {
    const s = submitted();
    const spec = {
      id: "security",
      name: "Security review",
      kind: "review" as const,
      satisfiedBy: { any: true as const },
      assignment: { role: "Legal" },
    };
    expect(
      refused(
        s,
        {
          command: "add-requirement",
          requirement: { ...spec, assignment: { role: "Nobody" } },
          reason: "x",
          references,
        },
        actors.kim,
      ).message,
    ).toBe("Security review refers to Nobody, which does not exist.");
    expect(
      refused(
        s,
        {
          command: "add-requirement",
          requirement: { ...spec, dependsOn: ["security"] },
          reason: "x",
          references,
        },
        actors.kim,
      ).message,
    ).toBe("Security review waits for itself.");
    // A dependency named twice is one dependency, named once.
    const twice = preview(
      caseWith({ eligibility: { ...caseWith().eligibility, x: ["lee"] } }),
      {
        command: "add-requirement",
        requirement: { ...spec, id: "x", name: "X one", dependsOn: ["documents", "documents"] },
        reason: "x",
        references,
      },
      actors.kim,
      now,
    );
    if (!twice.ok) throw new Error(twice.refusal.message);
    const x = twice.after.requirements.find((r) => r.id === "x");
    expect(x?.blockedBy).toEqual(["documents"]);
    expect(x?.explanation).toBe("X one waits for Quote.");
    expect(
      refused(
        s,
        { command: "add-requirement", requirement: spec, reason: " ", references },
        actors.kim,
      ).code,
    ).toBe("reason-required");
    expect(
      refused(s, { command: "add-requirement", requirementId: "budget", reason: "x" }, actors.kim),
    ).toEqual(refusals.alreadyPresent("Budget review"));
    expect(
      refused(s, { command: "add-requirement", requirementId: "other", reason: "x" }, actors.kim),
    ).toEqual(refusals.notDiscretionary("other"));
    expect(
      refused(
        s,
        { command: "add-requirement", requirement: spec, reason: "x", references },
        actors.sam,
      ).code,
    ).toBe("not-permitted");
    const withEligibility = { ...s, eligibility: { ...s.eligibility, security: ["lee"] } };
    const p = preview(
      withEligibility,
      { command: "add-requirement", requirement: spec, reason: "Vendor handles data.", references },
      actors.kim,
      now,
    );
    // Verification's warnings on it follow, as a migration's Check notes do; an ok finding does not.
    const warned = [
      "This introduces Security review.",
      "Security review has no deadline, so it can wait forever.",
      "Security review could be decided by the person who submitted the case.",
    ];
    expect(p.ok && p.difference.sentences).toEqual(warned);
    const added = ok(
      withEligibility,
      { command: "add-requirement", requirement: spec, reason: "Vendor handles data.", references },
      actors.kim,
    );
    expect(added.difference.sentences).toEqual(warned);
    const narrowed = preview(
      withEligibility,
      {
        command: "add-requirement",
        requirement: {
          ...spec,
          appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 1 }] }] },
          deadlineBusinessDays: 1,
          distinctFromSubmitter: true,
          fallback: { role: "Approver" },
        },
        reason: "Vendor handles data.",
        references,
      },
      actors.kim,
      now,
    );
    expect(narrowed.ok && narrowed.difference.sentences).toEqual([
      "This introduces Security review.",
    ]);
    expect(added.entry.detail.opened).toEqual([
      { requirement_id: "security", at: now.toISOString() },
    ]);
    expect(added.entry).toMatchObject({
      command: "add_requirement",
      reason: "Vendor handles data.",
      authority: "route",
    });
    expect(added.entry.detail.changes[0]).toMatchObject({
      kind: "added",
      requirementId: "security",
      spec,
    });
    expect(added.assignments).toContainEqual({
      requirementId: "security",
      assigneeActorId: null,
      assigneeRole: "Legal",
    });
    const decided = ["budget", "legal", "approval"].reduce(
      (st, rid) =>
        ok(
          st,
          decideOn(rid, "Approve"),
          rid === "approval" ? actors.kim : rid === "legal" ? actors.lee : actors.sam,
          at(11),
        ).state,
      added.state,
    );
    const stuck = run(decided, { command: "close-case", reason: "Done." }, actors.kim, at(12));
    expect(!stuck.ok && stuck.refusal).toEqual(refusals.closeBlocked(["Security review"], []));
    const final = ok(decided, decideOn("security", "Approve"), actors.lee, at(12));
    expect(final.ended).toEqual({ state: "approved" });
  });

  it("adds a discretionary Requirement by the id its action names, then offers it no more", () => {
    const s = caseWith({
      ...submitted(),
      definition: withRequirement("legal", { discretionary: true }),
    });
    const offered = (st: CaseState) =>
      evaluate(st, now, actors.kim)
        .actions.filter((a) => a.command === "add-requirement")
        .map((a) => a.requirementId);
    expect(offered(s)).toEqual(["legal", undefined]);
    const added = ok(
      s,
      { command: "add-requirement", requirementId: "legal", reason: "Vendor handles data." },
      actors.kim,
    );
    expect(status(added, "legal")).toBe("open");
    expect(offered(added.state)).toEqual([undefined]);
  });

  it("re-adding a removed definition Requirement makes it an addition that blocks closure", () => {
    const removed = ok(
      submitted(),
      { command: "remove-requirement", requirementId: "budget", reason: "Renewal." },
      actors.kim,
    );
    const back = ok(
      removed.state,
      { command: "add-requirement", requirementId: "budget", reason: "Needed after all." },
      actors.kim,
      at(11),
    );
    expect(back.after.requirements.find((r) => r.id === "budget")?.origin).toBe("added");
    expect(
      refused(back.state, { command: "close-case", reason: "Done." }, actors.kim, at(12)).code,
    ).toBe("close-blocked");
    // A decision made before the removal does not count once it is added back.
    const decided = ok(
      ok(
        reviewed(),
        { command: "remove-requirement", requirementId: "budget", reason: "Renewal." },
        actors.kim,
      ).state,
      { command: "add-requirement", requirementId: "budget", reason: "Needed after all." },
      actors.kim,
      at(11),
    );
    expect(status(decided, "budget")).toBe("open");
  });

  it("removes a standard Requirement, superseding its Decisions, and refuses a mandatory one", () => {
    const s = caseWith({
      ...submitted(),
      decisions: [...submitted().decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
    });
    expect(
      refused(
        s,
        { command: "remove-requirement", requirementId: "legal", reason: "x" },
        actors.kim,
      ),
    ).toEqual(refusals.mandatory("Legal review", "mandatory", "removed"));
    expect(
      refused(
        s,
        { command: "remove-requirement", requirementId: "budget", reason: "" },
        actors.kim,
      ),
    ).toEqual(refusals.reasonRequired("remove", "Budget review"));
    const r = ok(
      s,
      { command: "remove-requirement", requirementId: "budget", reason: "Renewal." },
      actors.kim,
    );
    expect(status(r, "budget")).toBe("withdrawn");
    expect(r.supersededDecisionIds).toEqual([s.decisions[1]?.id]);
    expect(r.entry).toMatchObject({
      command: "remove_requirement",
      enforcement: "standard",
      reason: "Renewal.",
    });
    expect(r.difference.sentences).toEqual(["This withdraws Budget review."]);
    expect(closedReason(r.after, { requirementId: "budget", assigneeActorId: "sam" })).toBe(
      "cancelled",
    );
    expect(closedReason(r.after, { requirementId: "ghost", assigneeActorId: null })).toBe(
      "cancelled",
    );
  });

  it("removes a Requirement only once what it waits for holds, so a mandatory one is never passed by", () => {
    const remove: CommandInput = {
      command: "remove-requirement",
      requirementId: "approval",
      reason: "Skip it.",
    };
    expect(refused(caseWith(), remove, actors.kim)).toEqual(
      refusals.blocked("Approval", "removed", ["the Reviewed milestone"]),
    );
    const p = preview(caseWith(), remove, actors.kim, now);
    expect(p.ok).toBe(false);
    const r = ok(reviewed(), remove, actors.kim);
    expect(status(r, "approval")).toBe("withdrawn");
    expect(r.ended).toEqual({ state: "approved" });
  });

  it("waives, refuses a blocked or already waived Requirement, and reopens with a reset deadline", () => {
    expect(
      refused(
        caseWith(),
        { command: "waive-requirement", requirementId: "budget", reason: "x" },
        actors.kim,
      ),
    ).toEqual(refusals.waiveBlocked("Budget review", ["Quote"]));
    expect(
      refused(
        submitted(),
        { command: "waive-requirement", requirementId: "budget", reason: "x" },
        actors.sam,
      ).code,
    ).toBe("not-permitted");
    const w = ok(
      submitted(),
      { command: "waive-requirement", requirementId: "legal", reason: "Framework agreement." },
      actors.kim,
    );
    expect(status(w, "legal")).toBe("waived");
    expect(w.entry).toMatchObject({
      command: "waive_requirement",
      authority: "waive",
      enforcement: "mandatory",
    });
    expect(
      refused(
        w.state,
        { command: "waive-requirement", requirementId: "legal", reason: "x" },
        actors.kim,
        at(11),
      ),
    ).toEqual(refusals.notOpen("Legal review", "waived", "waived"));
    expect(
      refused(
        w.state,
        { command: "reopen-requirement", requirementId: "budget", reason: "x" },
        actors.kim,
        at(11),
      ),
    ).toEqual(refusals.notOpen("Budget review", "reopened", "open"));
    expect(
      refused(
        w.state,
        { command: "reassign", requirementId: "budget", actorIds: [] },
        actors.kim,
        at(11),
      ),
    ).toEqual(refusals.reassignNoOne("Budget review"));
    const reopened = ok(
      w.state,
      { command: "reopen-requirement", requirementId: "legal", reason: "Vendor changed." },
      actors.kim,
      at(11),
    );
    expect(status(reopened, "legal")).toBe("open");
    expect(reopened.entry.command).toBe("reopen_requirement");
    expect(reopened.entry.detail.opened).toEqual([
      { requirement_id: "legal", at: at(11).toISOString() },
    ]);
    expect(reopened.state.openedAt.legal).toEqual(at(11));
    expect(reopened.difference.sentences).toEqual(["This reopens Legal review."]);
  });

  it("keeps a reassignment through a Return, and clears it when the requirement is reopened", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, budget: ["sam", "kim"] },
    });
    const budget = (r: { after: { requirements: { id: string; waitingOn: string[] }[] } }) =>
      r.after.requirements.find((x) => x.id === "budget")?.waitingOn;
    const moved = ok(
      s,
      { command: "reassign", requirementId: "budget", actorIds: ["kim"] },
      actors.kim,
    );
    const back = { command: "decide", requirementId: "budget", decisionId: "d-back" } as const;
    const returned = ok(
      moved.state,
      { ...back, outcome: "Return", rationale: "Old quote" },
      actors.kim,
    );
    const resubmit = {
      command: "decide",
      requirementId: "documents",
      decisionId: "d-again",
    } as const;
    const again = ok(returned.state, { ...resubmit, outcome: "Submit" }, actors.ana);
    expect(budget(again)).toEqual(["kim"]);
    const approve = { command: "decide", requirementId: "budget", decisionId: "d-ok" } as const;
    const approved = ok(again.state, { ...approve, outcome: "Approve" }, actors.kim);
    const reopen = { command: "reopen-requirement", requirementId: "budget" } as const;
    expect(budget(ok(approved.state, { ...reopen, reason: "Check again" }, actors.kim))).toEqual([
      "sam",
      "kim",
    ]);
  });

  it("reassigns to eligible Actors only and emits the reassignment", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    expect(
      refused(s, { command: "reassign", requirementId: "budget", actorIds: ["kim"] }, actors.kim),
    ).toEqual(refusals.reassignNotEligible("Kim Chen", "Budget review"));
    // Separation of duties bars Ana from Approval, so a reassignment may not ask her.
    expect(
      refused(s, { command: "reassign", requirementId: "approval", actorIds: ["ana"] }, actors.kim),
    ).toEqual(refusals.reassignBarred("Ana Ruiz", "Approval", "Quote"));
    expect(
      refused(s, { command: "reassign", requirementId: "budget", actorIds: ["lee"] }, actors.sam),
    ).toEqual(refusals.reassignNotAllowed("Sam Lee", "Budget review"));
    const all = caseWith({
      ...s,
      definition: withRequirement("budget", {
        satisfiedBy: { all: true },
        assignment: { members: ["sam@example.org", "lee@example.org"] },
      }),
    });
    expect(
      refused(all, { command: "reassign", requirementId: "budget", actorIds: ["lee"] }, actors.kim)
        .code,
    ).toBe("reassign-all");
    const r = ok(
      s,
      { command: "reassign", requirementId: "budget", actorIds: ["lee"] },
      actors.kim,
    );
    expect(r.assignments).toContainEqual({
      requirementId: "budget",
      assigneeActorId: "lee",
      dueAt: at(73),
    });
    expect(r.reassigned).toEqual(["budget"]);
    expect(r.entry.command).toBe("reassign");
    const sam = { requirementId: "budget", assigneeActorId: "sam" };
    const lee = { requirementId: "budget", assigneeActorId: "lee" };
    expect(reassignedRequirements([sam, lee], [lee, sam])).toEqual([]);
    expect(reassignedRequirements([sam], [lee])).toEqual(["budget"]);
    expect(r.entry.detail.reassignment).toEqual({ actor_ids: ["lee"] });
    expect(r.difference.sentences).toEqual([]);
    expect(r.entry.authority).toBe("assignments.manage");
    const handed = ok(
      caseWith({ eligibility: { ...s.eligibility, documents: ["ana", "sam"] } }),
      { command: "reassign", requirementId: "documents", actorIds: ["sam"] },
      actors.ana,
    );
    expect(handed.entry.authority).toBe("assignee");
  });

  it("an assignee reassigns only a requirement they could decide", () => {
    // Approval asks Kim Chen, Ana Ruiz, and Sam Lee, and lets them hand it on; Ana Ruiz submitted.
    const s = caseWith({
      ...submitted(),
      definition: withRequirement("approval", { reassignableByAssignee: true }),
      eligibility: { ...submitted().eligibility, approval: ["kim", "ana", "sam"] },
    });
    const toSam: CommandInput = {
      command: "reassign",
      requirementId: "approval",
      actorIds: ["sam"],
    };
    expect(refused(s, toSam, actors.ana)).toEqual(
      refusals.reassignNotAllowed("Ana Ruiz", "Approval"),
    );
    const offered = (actor: Actor) =>
      evaluate(s, now, actor).actions.some(
        (x) => x.command === "reassign" && x.requirementId === "approval",
      );
    expect(offered(actors.ana)).toBe(false);
    expect(ok(s, toSam, actors.kim).entry.authority).toBe("assignments.manage");
    const bySam: CommandInput = {
      command: "reassign",
      requirementId: "approval",
      actorIds: ["kim"],
    };
    expect(offered(actors.sam)).toBe(true);
    expect(ok(s, bySam, actors.sam).entry.authority).toBe("assignee");
  });

  it("stores each person asked once, and records nothing for a reassignment already in force", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    const to = (actorIds: string[] | null): CommandInput => ({
      command: "reassign",
      requirementId: "budget",
      actorIds,
    });
    const twice = ok(s, to(["lee", "lee"]), actors.kim);
    expect(twice.state.reassignments.at(-1)?.actorIds).toEqual(["lee"]);
    expect(twice.entry.detail.reassignment).toEqual({ actor_ids: ["lee"] });
    expect(twice.after.requirements.find((r) => r.id === "budget")?.waitingOn).toEqual(["lee"]);
    // Everyone eligible, when no one was reassigned, is the set in force already.
    const pool = ok(s, to(null), actors.kim);
    expect(pool.changed).toBe(false);
    expect(pool.state.reassignments).toEqual([]);
    const sam = ok(s, to(["sam"]), actors.kim);
    expect(sam.changed).toBe(true);
    const again = ok(sam.state, to(["sam", "sam"]), actors.kim, at(11));
    expect(again.changed).toBe(false);
    expect(again.state).toEqual(sam.state);
    expect(ok(sam.state, to(["lee"]), actors.kim, at(11)).changed).toBe(true);
    const both = ok(s, to(["sam", "lee"]), actors.kim);
    expect(ok(both.state, to(["sam"]), actors.kim, at(11)).changed).toBe(true);
    expect(ok(both.state, to(null), actors.kim, at(11)).changed).toBe(true);
  });

  it("closes the Case with a reason", () => {
    expect(refused(caseWith(), { command: "close-case", reason: "" }, actors.kim)).toEqual(
      refusals.reasonRequired("close", "this case"),
    );
    const r = ok(
      caseWith(),
      { command: "close-case", reason: "Withdrawn by requester." },
      actors.kim,
    );
    expect(r.ended).toEqual({ state: "closed", reason: "Withdrawn by requester." });
    expect(r.entry.command).toBe("close_case");
    expect(r.events).toEqual([{ type: "case.ended", payload: { state: "closed" } }]);
    expect(r.after.blockers).toEqual(["This case ended on 1 May 2026 as closed."]);
    expect(r.assignments).toEqual([]);
    expect(closedReason(r.after, { requirementId: "documents", assigneeActorId: null })).toBe(
      "cancelled",
    );
  });

  it("says who added a Requirement by command, and when", () => {
    const optional = {
      ...(purchaseRequest.requirements[1] as Requirement),
      id: "optional",
      name: "Second budget review",
      discretionary: true,
    };
    const r = ok(
      caseWith({
        definition: {
          ...purchaseRequest,
          requirements: [...purchaseRequest.requirements, optional],
        },
      }),
      { command: "add-requirement", requirementId: "optional", reason: "Large order" },
      actors.kim,
    );
    expect(requirement(r.after, "optional")?.whyRequired).toBe(
      `Second budget review was added by Kim Chen on ${"1 May 2026"}: Large order.`,
    );
  });
});

describe("remind", () => {
  const asking = { actorIds: ["sam"], roles: ["Approver"] };
  const remindOf = (
    requirementId: string,
    extra: Partial<Extract<CommandInput, { command: "remind" }>> = {},
  ): CommandInput => ({
    command: "remind",
    requirementId,
    asking,
    onlyYou: false,
    unreached: [],
    lastRemindedAt: null,
    ...extra,
  });

  it("reminds whom an open requirement waits on, a pool by its role, and changes nothing else", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    const r = ok(s, remindOf("budget"), actors.kim);
    expect(r.entry.command).toBe("remind");
    // The pool is its Role, never the members it holds (Lee is one of them).
    expect(r.entry.detail.reminded).toEqual({ actor_ids: ["sam"], roles: ["Approver"] });
    expect(JSON.stringify(r.entry)).not.toContain('"lee"');
    expect(r.entry.authority).toBe("assignments.manage");
    expect(r.entry.requirementStatusesAfter).toEqual(r.entry.requirementStatusesBefore);
    expect(r.difference.sentences).toEqual(["Nothing about this case changes."]);
    // Whoever started the case may remind, under the read the operation asks of them.
    const byStarter = ok({ ...s, submitterId: "ana" }, remindOf("budget"), actors.ana);
    expect(byStarter.entry.authority).toBe("project.read");
  });

  it("tells each person and pool once, in order, and never the person reminding", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, budget: ["sam", "kim"] },
    });
    const many = { actorIds: ["sam", "kim", "sam"], roles: ["Finance", "Approver", "Finance"] };
    const r = ok(s, remindOf("budget", { asking: many }), actors.kim);
    expect(r.entry.detail.reminded).toEqual({
      actor_ids: ["sam"],
      roles: ["Approver", "Finance"],
    });
    // Asked alone, the person reminding has no one else to remind.
    const alone = remindOf("budget", { asking: { actorIds: ["kim"], roles: [] } });
    expect(refused(s, alone, actors.kim).code).toBe("remind-no-one");
  });

  it("allows a second reminder a day after the first, and not a moment before", () => {
    const s = submitted();
    const day = 24 * 3_600_000;
    const since = (ms: number) =>
      remindOf("budget", { lastRemindedAt: new Date(now.getTime() - ms) });
    expect(ok(s, since(day), actors.kim)).toBeTruthy();
    expect(refused(s, since(day - 1), actors.kim).code).toBe("remind-too-soon");
  });

  it("is refused while closed, by someone else, waiting on no one, and by one who reminded within a day", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    expect(refused(s, remindOf("budget"), actors.sam)).toEqual(
      refusals.remindNotAllowed("Sam Lee", "Budget review"),
    );
    expect(refused(s, remindOf("documents"), actors.kim).code).toBe("not-open");
    const nobody = caseWith({ ...s, eligibility: { ...s.eligibility, budget: [] } });
    expect(refused(nobody, remindOf("budget"), actors.kim)).toEqual(
      refusals.remindNoOne("Budget review"),
    );
    const none = remindOf("budget", { asking: { actorIds: [], roles: [] } });
    expect(refused(s, none, actors.kim).code).toBe("remind-no-one");
    // A person is never reminded of their own work: waiting on them alone, it says so plainly.
    const yours = remindOf("budget", { asking: { actorIds: [], roles: [] }, onlyYou: true });
    expect(refused(s, yours, actors.kim)).toEqual(refusals.remindOnlyYou("Budget review"));
    // Waiting on an Actor that reads no notice, with no one to tell in its place, it names it.
    const app = remindOf("budget", { asking: { actorIds: [], roles: [] }, unreached: ["sam"] });
    expect(refused(s, app, actors.kim)).toEqual(
      refusals.remindUnreached("Budget review", "Sam Lee"),
    );
    const soon = remindOf("budget", { lastRemindedAt: at(9) });
    expect(refused(s, soon, actors.kim)).toEqual(refusals.remindTooSoon("Budget review"));
    expect(ok(s, remindOf("budget", { lastRemindedAt: at(-20) }), actors.kim)).toBeTruthy();
  });
});

/** The purchase request without Legal review, wherever the definition names it. */
const withoutLegal: ProcessDefinition = {
  ...purchaseRequest,
  requirements: purchaseRequest.requirements.filter((r) => r.id !== "legal"),
  milestones: purchaseRequest.milestones.map((m) => ({
    ...m,
    requires: m.requires.filter((id) => id !== "legal"),
  })),
  stages: purchaseRequest.stages?.map((s) => ({
    ...s,
    requirements: s.requirements.filter((id) => id !== "legal"),
  })),
};

describe("migrate-case", () => {
  const v2: ProcessDefinition = withMilestone(
    "reviewed",
    { requires: ["documents", "budget", "legal", "security"] },
    {
      ...purchaseRequest,
      requirements: [
        ...purchaseRequest.requirements,
        {
          id: "security",
          name: "Security review",
          kind: "review",
          dependsOn: ["documents"],
          satisfiedBy: { any: true },
          assignment: { role: "Legal" },
        },
      ],
    },
  );

  it("does not affect an in-flight Case until migrated, then opens the new Requirement (criterion 5)", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, security: ["lee"] },
    });
    expect(run(s, decideOn("budget", "Approve"), actors.sam, now).ok).toBe(true);
    const p = preview(s, { command: "migrate-case", definition: v2 }, actors.kim, now);
    expect(p.ok && p.difference.sentences).toEqual(["This introduces Security review."]);
    const r = ok(s, { command: "migrate-case", definition: v2 }, actors.kim);
    expect(r.entry.detail.changes).toEqual([
      expect.objectContaining({ kind: "added", requirementId: "security", byMigration: true }),
    ]);
    expect(status(r, "security")).toBe("open");
    expect(r.entry.detail.opened).toEqual([{ requirement_id: "security", at: now.toISOString() }]);
    expect(r.entry.command).toBe("migrate_case");
    expect(r.entry.detail.migration).toMatchObject({
      added: ["security"],
      removed: [],
      migrated: [],
      notReAdded: [],
    });
    expect(r.after.requirements.find((x) => x.id === "security")?.origin).toBe("definition");
    const again = ok(r.state, { command: "migrate-case", definition: v2 }, actors.kim, at(11));
    expect(again.difference.sentences).toEqual(["Nothing about this case changes."]);
    expect(again.entry.detail.changes).toEqual([]);
  });

  it("records an entry for a version that changes only the Stages and Milestones, so the history and as-of reads show the move (PR 6 review, N3)", () => {
    const v3: ProcessDefinition = {
      ...purchaseRequest,
      milestones: [...purchaseRequest.milestones, { id: "logged", name: "Logged", requires: [] }],
      stages: [
        ...(purchaseRequest.stages ?? []),
        {
          id: "triage",
          name: "Triage",
          requirements: [],
          entersWhen: "logged",
          completesAt: "approved",
        },
      ],
    };
    const r = ok(caseWith(submitted()), { command: "migrate-case", definition: v3 }, actors.kim);
    expect(r.entry.detail.changes).toEqual([]);
    expect(r.changed).toBe(true);
    expect(r.entry.stagesAfter).toEqual(["review", "triage"]);
    expect(r.entry.milestonesAfter).toContain("logged");
    expect(r.difference.sentences).toEqual(["This reaches the Logged milestone."]);
    // The same version again changes nothing, so it records nothing.
    const again = ok(r.state, { command: "migrate-case", definition: v3 }, actors.kim, at(11));
    expect(again.changed).toBe(false);
  });

  it("keeps a requirement the case added itself, adds only what the case lacks, and re-adds one a migration removed", () => {
    const plan = (s: CaseState, definition: ProcessDefinition) => {
      const { difference: _d, ...rest } =
        ok(s, { command: "migrate-case", definition }, actors.kim, at(20)).entry.detail.migration ??
        {};
      return rest;
    };
    const none = { added: [], removed: [], migrated: [], notReAdded: [] };
    const spec = {
      id: "insurance",
      name: "Insurance check",
      kind: "acknowledgement",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
    } as const;
    const inline = ok(
      caseWith(),
      { command: "add-requirement", requirement: spec, reason: "x", references },
      actors.kim,
    ).state;
    expect(plan(inline, purchaseRequest)).toEqual(none);
    const withInsurance = {
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, spec],
    };
    expect(plan(inline, withInsurance)).toEqual(none);
    const low = caseWith({
      facts: { amount: 100 },
      openedAt: { documents: at(1), budget: at(1), approval: at(1) },
    });
    expect(plan(low, purchaseRequest)).toEqual(none);
    const unasked = {
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, { ...spec, discretionary: true }],
    };
    expect(plan(caseWith(), unasked)).toEqual(none);
    const noBudget = withMilestone(
      "reviewed",
      { requires: ["documents", "legal"] },
      {
        ...purchaseRequest,
        requirements: purchaseRequest.requirements.filter((r) => r.id !== "budget"),
      },
    );
    const migrated = ok(caseWith(), { command: "migrate-case", definition: noBudget }, actors.kim);
    expect(plan(migrated.state, purchaseRequest)).toEqual({ ...none, added: ["budget"] });
    // A version that made it discretionary withdrew it; one that requires it again adds it back.
    const optional = ok(
      caseWith(),
      { command: "migrate-case", definition: withRequirement("budget", { discretionary: true }) },
      actors.kim,
    );
    expect(optional.entry.detail.migration?.removed).toEqual(["budget"]);
    expect(plan(optional.state, purchaseRequest)).toEqual({ ...none, added: ["budget"] });
  });

  it("supersedes Decisions on a removed Requirement and names Milestones the migration reaches", () => {
    const noBudget: ProcessDefinition = withMilestone(
      "reviewed",
      { requires: ["documents", "legal"] },
      {
        ...purchaseRequest,
        requirements: purchaseRequest.requirements.filter((r) => r.id !== "budget"),
      },
    );
    const undecided = caseWith({
      ...submitted(),
      facts: { amount: 1000 },
      openedAt: { documents: at(1), budget: at(1), approval: at(1) },
    });
    const p = preview(
      undecided,
      { command: "migrate-case", definition: noBudget },
      actors.kim,
      now,
    );
    expect(p.ok && p.difference.sentences).toEqual([
      "This withdraws Budget review.",
      "This reaches the Reviewed milestone.",
    ]);
    const decided = caseWith({
      ...undecided,
      decisions: [...undecided.decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
    });
    const r = ok(decided, { command: "migrate-case", definition: noBudget }, actors.kim);
    expect(r.supersededDecisionIds).toEqual([decided.decisions[1]?.id]);
    expect(status(r, "budget")).toBe("withdrawn");
    expect(r.entry.detail.changes.find((c) => c.kind === "removed")).toMatchObject({
      requirementId: "budget",
      spec: { id: "budget", name: "Budget review" },
    });
    expect(status(r, "approval")).toBe("open");
  });

  it("withdraws a requirement the case added from its version when a newer version drops it", () => {
    const optional = {
      ...(purchaseRequest.requirements[1] as Requirement),
      id: "insurance",
      name: "Insurance check",
      discretionary: true,
    };
    const withOptional = {
      ...purchaseRequest,
      requirements: [...purchaseRequest.requirements, optional],
    };
    const added = ok(
      caseWith({ definition: withOptional }),
      { command: "add-requirement", requirementId: "insurance", reason: "Large order." },
      actors.kim,
    ).state;
    const decided = {
      ...added,
      decisions: [...added.decisions, decision(5, "insurance", "sam")],
      lastSequence: 5,
    };
    const input = { command: "migrate-case", definition: purchaseRequest } as const;
    const p = preview(decided, input, actors.kim, now);
    expect(p.ok && p.difference.sentences).toEqual(["This withdraws Insurance check."]);
    const r = ok(decided, input, actors.kim);
    expect(r.entry.detail.migration?.removed).toEqual(["insurance"]);
    expect(r.supersededDecisionIds).toEqual([decided.decisions.at(-1)?.id]);
    expect(status(r, "insurance")).toBe("withdrawn");
    expect(r.entry.detail.changes.find((c) => c.kind === "removed")).toMatchObject({
      requirementId: "insurance",
      spec: { id: "insurance", name: "Insurance check" },
    });
  });

  it("records nothing for a version that adds, removes, and tightens nothing, and previews no change", () => {
    const s = caseWith();
    const input = { command: "migrate-case", definition: purchaseRequest } as const;
    const r = ok(s, input, actors.kim);
    expect(r.changed).toBe(false);
    const p = preview(s, input, actors.kim, now);
    expect(p.ok && p.difference.sentences).toEqual(["Nothing about this case changes."]);
  });

  it("marks a tightened rule as needing reconfirmation and does not re-add a command-removed Requirement", () => {
    const s = caseWith({
      ...submitted(),
      decisions: [...submitted().decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
    });
    const tighter = withRequirement("budget", { satisfiedBy: { atLeast: 2 } });
    const r = ok(s, { command: "migrate-case", definition: tighter }, actors.kim);
    expect(r.entry.detail.changes).toEqual([
      expect.objectContaining({ kind: "migrated", requirementIds: ["budget"] }),
    ]);
    expect(status(r, "budget")).toBe("needs_reconfirmation");
    expect(
      r.after.requirements.find((x) => x.id === "budget")?.needsReconfirmation[0]?.trigger,
    ).toBe("The process changed after Sam Lee decided Budget review on 1 May 2026.");
    expect(r.difference.sentences).toEqual([
      "This requires Budget review to reconfirm.",
      "Quote remains valid.",
    ]);
    const reordered = ok(
      s,
      {
        command: "migrate-case",
        definition: withRequirement("legal", {
          appliesWhen: { all: [{ attribute: "amount", is: [{ value: 25000, op: ">=" }] }] },
        }),
      },
      actors.kim,
    );
    expect(reordered.entry.detail.changes).toEqual([]);
    const removed = ok(
      s,
      { command: "remove-requirement", requirementId: "budget", reason: "Renewal." },
      actors.kim,
    );
    const back = ok(
      removed.state,
      { command: "migrate-case", definition: withRequirement("budget", { name: "Budget check" }) },
      actors.kim,
      at(11),
    );
    expect(back.entry.detail.migration?.notReAdded).toEqual(["budget"]);
    expect(status(back, "budget")).toBe("withdrawn");
  });

  it("a migration's preview lists the checks added, removed, and changed", () => {
    const s = caseWith({
      ...submitted(),
      eligibility: { ...submitted().eligibility, security: ["lee"] },
    });
    const definition = withChecks({ requirements: { documents: [check("q", "Quote check")] } }, v2);
    const p = preview(s, { command: "migrate-case", definition }, actors.kim, now);
    expect(p.ok && p.difference.sentences).toEqual([
      "This introduces Security review.",
      "This adds the check Quote check.",
    ]);
  });

  it("a migration that changes only checks records nothing on the case", () => {
    const definition = withChecks({
      forms: [{ form: "purchase-request", checks: [check("q", "Quote check")] }],
    });
    const r = ok(caseWith(), { command: "migrate-case", definition }, actors.kim);
    expect(r.changed).toBe(false);
    expect(r.entry.detail.changes).toEqual([]);
    expect(r.state.definition).toBe(definition);
    expect(r.difference.sentences).toEqual([
      "Nothing about this case changes.",
      "This adds the check Quote check.",
    ]);
  });

  it("re-adds a Requirement a migration removed, never one a command removed", () => {
    const migrate = (s: CaseState, definition = purchaseRequest) =>
      ok(s, { command: "migrate-case", definition }, actors.kim);
    const dropped = migrate(caseWith(), withoutLegal);
    // A version that only removes still changes the case.
    expect(dropped.changed).toBe(true);
    expect(migrate(dropped.state).entry.detail.migration?.added).toEqual(["legal"]);
    const removed = ok(
      submitted(),
      { command: "remove-requirement", requirementId: "budget", reason: "Not needed." },
      actors.kim,
    );
    expect(migrate(removed.state).entry.detail.migration?.notReAdded).toEqual(["budget"]);
  });

  it("changes the case by a version that only tightens a Requirement", () => {
    const r = ok(
      caseWith(),
      {
        command: "migrate-case",
        definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      },
      actors.kim,
    );
    expect(r.entry.detail.migration?.migrated).toEqual(["budget"]);
    expect(r.changed).toBe(true);
  });

  it("a migration that drops the milestone an open condition blocks is refused", () => {
    const { set } = conditioned();
    const renamed: ProcessDefinition = {
      ...conditional(),
      milestones: conditional().milestones.map((m) =>
        m.id === "approved" ? { ...m, id: "done" } : m,
      ),
      stages: conditional().stages?.map((s) =>
        s.completesAt === "approved" ? { ...s, completesAt: "done" } : s,
      ),
    };
    expect(
      refused(set.state, { command: "migrate-case", definition: renamed }, actors.kim),
    ).toEqual({
      code: "condition-blocks-missing",
      message:
        "The Approved milestone is gone from the new version, and the condition Provide the insurance certificate still blocks it.",
    });
  });
});

describe("tightened", () => {
  it("tells a stricter rule from a looser or reordered one", () => {
    const budget = purchaseRequest.requirements[1] as Requirement;
    const withDocs = (documents: NonNullable<Requirement["requires"]>["documents"]) => ({
      ...budget,
      requires: { documents },
    });
    const test = { attribute: "amount", is: [{ op: ">=" as const, value: 1 }] };
    const other = { attribute: "vendor", is: ["acme"] };
    const cases: [Requirement, Requirement, boolean][] = [
      [budget, { ...budget, satisfiedBy: { all: true } }, true],
      [{ ...budget, satisfiedBy: { atLeast: 2 } }, { ...budget, satisfiedBy: { all: true } }, true],
      [budget, withDocs([{ type: "quote" }]), true],
      [
        withDocs([{ type: "quote", role: "Signed" }]),
        withDocs([{ type: "quote", role: "Signed", min: 2 }]),
        true,
      ],
      [budget, { ...budget, requires: { evidence: { min: 1 } } }, true],
      [budget, { ...budget, requires: { forms: ["vendor-questionnaire"] } }, true],
      [
        { ...budget, requires: { forms: ["a"] } },
        { ...budget, requires: { forms: ["a", "b"] } },
        true,
      ],
      [
        { ...budget, requires: { forms: ["a", "b"] } },
        { ...budget, requires: { forms: ["b"] } },
        false,
      ],
      [{ ...budget, satisfiedBy: { all: true } }, budget, false],
      [
        { ...budget, appliesWhen: { all: [test, other] } },
        { ...budget, appliesWhen: { all: [other, test] } },
        false,
      ],
    ];
    const spec = (r: Requirement) => normalizeRequirement(r, purchaseRequest);
    expect(cases.map(([prior, next]) => tightened(spec(prior), spec(next)))).toEqual(
      cases.map((c) => c[2]),
    );
  });

  it("marks a requirement whose rule table changes what it decides", () => {
    const legalOf = (definition: ProcessDefinition) => {
      const r = normalize(definition).requirements.get("legal");
      if (!r) throw new Error("legal is missing");
      return r;
    };
    const before = legalOf(withTable());
    const other = { ...vendorRisk, id: "other", name: "Other risk" };
    const changed = (d: ProcessDefinition) => tightened(before, legalOf(d));
    expect(changed(withTable({ hit: "unique" }))).toBe(true);
    expect(changed(withTable())).toBe(false);
    // What decides the result does: the inputs it reads, a rule's test or result, the otherwise.
    expect(changed(withTable({ inputs: [{ attribute: "vendor" }, { attribute: "amount" }] }))).toBe(
      true,
    );
    const [first, ...rest] = vendorRisk.rules;
    if (!first) throw new Error("the table has no rules");
    expect(changed(withTable({ rules: [{ ...first, result: "low" }, ...rest] }))).toBe(true);
    expect(
      changed(withTable({ rules: [{ ...first, when: [[{ op: ">=", value: 1 }], "-"] }, ...rest] })),
    ).toBe(true);
    expect(changed(withTable({ output: { name: "Risk", otherwise: "high" } }))).toBe(true);
    // Only what decides the result counts: a name, a reason, a policy, or the tables' order does not.
    const reworded = vendorRisk.rules.map((r) => ({ ...r, reason: "Reworded." }));
    for (const patch of [
      { name: "Renamed risk", output: { name: "Level", otherwise: "standard" } },
      { rules: reworded, cites: ["procurement-policy"] },
    ])
      expect(changed(withTable(patch))).toBe(false);
    const both = (tables: RuleTable[]) => ({ ...withTable(), tables });
    expect(changed(both([other, vendorRisk]))).toBe(false);
    expect(changed(both([vendorRisk, { ...other, hit: "unique" }]))).toBe(false);
    const unique = legalOf(withTable({ hit: "unique" }));
    expect(
      tightened(unique, legalOf({ ...withTable(), tables: [{ ...vendorRisk, hit: undefined }] })),
    ).toBe(false);
    expect(changed(withTable({}, largeOrNew))).toBe(true);
    const composed = legalOf(withTable({}, largeOrNew));
    expect(tightened(composed, legalOf(withTable({}, { not: largeOrNew })))).toBe(true);
  });
});

describe("reevaluate", () => {
  it("counts a re-evaluation as a change when it only affects a Decision", () => {
    const state = submittedWith({
      decisions: [
        decision(4, "documents", "ana", { outcome: "Submit" }),
        decision(5, "legal", "lee"),
      ],
      lastSequence: 5,
    });
    // Legal review still applies at 40,000, has no deadline, and reads Amount.
    const r = ok(
      state,
      { command: "reevaluate", facts: { amount: 40000 }, changedAttributes: ["amount"] },
      actors.system,
    );
    expect(r.changed).toBe(true);
    expect(requirement(r.after, "legal")?.status).toBe("needs_reconfirmation");
  });
});

describe("close-case", () => {
  it("records a closed case's end once", () => {
    const r = ok(caseWith(), { command: "close-case", reason: "Withdrawn." }, actors.kim);
    expect(r.entry.detail.changes.filter((c) => c.kind === "ended")).toHaveLength(1);
  });
});

describe("historyCommand", () => {
  it("spells each command as the history stores it, one of the schema's commands", () => {
    const commands: (Command | "start-case")[] = [
      "start-case",
      "decide",
      "reconfirm",
      "add-evidence",
      "set-fact",
      "reevaluate",
      "add-requirement",
      "remove-requirement",
      "waive-requirement",
      "override-veto",
      "reassign",
      "reopen-requirement",
      "close-case",
      "migrate-case",
      "remind",
    ];
    const spelled = commands.map(historyCommand);
    expect(spelled.filter((c) => !historyCommands.includes(c))).toEqual([]);
    expect(spelled.slice(0, 4)).toEqual(["start_case", "decide", "reconfirm", "add_evidence"]);
  });
});

describe("a judgement by a non-person", () => {
  it("is refused as not a person before anything else, on a decision and a reconfirmation", () => {
    // Approval still waits for the Reviewed milestone; a non-person hears first that it is not one.
    expect(refused(caseWith(), decideOn("approval", "Approve"), actors.system)).toEqual(
      refusals.notHuman("System", "decide Approval"),
    );
    const legal = decision(3, "legal", "lee");
    const affected = caseWith({
      decisions: [decision(2, "documents", "ana"), legal],
      factChanges: [{ attribute: "amount", sequence: 4, at: at(4) }],
      lastSequence: 4,
    });
    const again = {
      command: "reconfirm",
      decisionId: id("d"),
      reconfirmsDecisionId: legal.id,
    } satisfies CommandInput;
    expect(refused(affected, again, actors.system).code).toBe("not-a-person");
    // A submission is no judgement: the non-person is refused for what it lacks.
    expect(refused(caseWith(), decideOn("documents", "Submit"), actors.system).code).toBe(
      "not-permitted",
    );
  });
});

describe("a decision by an App (ADR 0014, section 1)", () => {
  const app: Actor = {
    id: "app",
    kind: "app",
    permissions: ["project.assignments.complete", "project.write"],
  };
  const named = (requirementId: string) =>
    withRequirement(requirementId, { assignment: { app: "expense-sync" } });
  const asked = (definition: ProcessDefinition, base = caseWith()) =>
    caseWith({
      ...base,
      definition,
      evidence: [quote, justification],
      lastSequence: Math.max(base.lastSequence, 3),
      eligibility: { ...base.eligibility, documents: ["app"], budget: ["sam", "app"] },
      names: { ...base.names, actors: { ...base.names.actors, app: "Expense sync" } },
    });

  it("submits a submission the process names it on, on eligibility, recorded as its own act", () => {
    const r = ok(asked(named("documents")), decideOn("documents", "Submit"), app);
    expect(r.decision).toMatchObject({ deciderId: "app", authority: "eligibility" });
    expect(status(r, "documents")).toBe("satisfied");
  });

  it("is refused a submission the process does not name it on, and told it can add evidence", () => {
    expect(refused(asked(purchaseRequest), decideOn("documents", "Submit"), app)).toEqual(
      refusals.appNotNamed("Expense sync", "Quote"),
    );
  });

  it("is refused a review or approval as not a person, whatever names it", () => {
    const s = asked(named("budget"), submitted());
    expect(refused(s, decideOn("budget", "Approve"), app)).toEqual(
      refusals.notHuman("Expense sync", "decide Budget review"),
    );
  });

  it("records its uninstalling on a re-evaluation, though nothing else changed", () => {
    const s = asked(named("documents"));
    const gone = { ...s, eligibility: { ...s.eligibility, documents: [] } };
    const r = ok(
      gone,
      {
        command: "reevaluate",
        facts: s.facts,
        changedAttributes: [],
        uninstalled: { actorId: "app", name: "Expense sync" },
      },
      { id: "system", kind: "system", permissions: [] },
    );
    expect(r.changed).toBe(true);
    expect(r.entry.detail.uninstalled).toEqual({ actor_id: "app", app: "Expense sync" });
    expect(r.assignments.filter((a) => a.assigneeActorId === "app")).toEqual([]);
  });

  it("adds evidence toward a requirement it is not asked on, for a person to decide", () => {
    const r = ok(
      asked(purchaseRequest, submitted()),
      {
        command: "add-evidence",
        evidenceId: id("e"),
        kind: "document",
        requirementId: "budget",
        documentId: "doc-ledger",
        documentVersionId: "v1",
        documentCurrentVersionId: "v1",
        documentTypeSlug: "quote",
      },
      app,
    );
    expect(r.entry).toMatchObject({ command: "add_evidence", evidenceIds: [r.evidence?.id] });
  });
});

describe("a decision by the Check Actor", () => {
  const decider = check("q", "Quote check", { setting: "decide", threshold: 0.9 });
  const on = (id: string, ...checks: Check[]) => withChecks({ requirements: { [id]: checks } });
  const asked = (definition: ProcessDefinition, base = caseWith()) =>
    caseWith({
      ...base,
      definition,
      evidence: [quote, justification],
      lastSequence: Math.max(base.lastSequence, 3),
      eligibility: { ...base.eligibility, documents: ["ana", "check"], budget: ["sam", "check"] },
      names: { ...base.names, actors: { ...base.names.actors, check: "Automated check" } },
    });

  const rested = [{ name: "Quote check", confidence: 0.934 }];
  const byCheck = (outcome = "Submit", extra = {}) =>
    decideOn("documents", outcome, { checks: rested, evidenceIds: [quote.id], ...extra });

  it("satisfies a submission whose definition carries a decide check, on the check's authority and in its words", () => {
    const r = ok(asked(on("documents", decider)), byCheck(), checkActor);
    const rationale = "Quote: Submit, by the check Quote check at confidence 93%.";
    expect(r.decision).toMatchObject({
      deciderId: "check",
      effect: "satisfies",
      authority: "check",
      rationale,
    });
    expect(r.entry).toMatchObject({ authority: "check", detail: { checks: rested } });
    expect(status(r, "documents")).toBe("satisfied");
    // A person's decision rests on eligibility, with no checks and their own reason.
    const person = ok(asked(on("documents", decider)), decideOn("documents", "Submit"), actors.ana);
    expect(person.decision).toMatchObject({ authority: "eligibility" });
    expect(person.decision?.rationale).toBeUndefined();
    expect(person.entry.detail.checks).toBeUndefined();
    // Checks a person sends are not theirs to rest on: the reason stays their own.
    const sent = decideOn("documents", "Submit", { checks: rested, rationale: "Read it myself." });
    const own = ok(asked(on("documents", decider)), sent, actors.ana);
    expect(own.decision).toMatchObject({ authority: "eligibility", rationale: "Read it myself." });
    expect(own.entry.detail.checks).toBeUndefined();
  });

  it("is refused any outcome but the first that satisfies, and a decision resting on no check", () => {
    const definition = withRequirement("documents", {
      checks: [decider],
      outcomes: [
        { name: "Submit", effect: "satisfies" },
        { name: "Submit again", effect: "satisfies" },
      ],
    });
    expect(refused(asked(definition), byCheck("Submit again"), checkActor)).toEqual(
      refusals.permission("Automated check", "choose Submit again on Quote"),
    );
    for (const checks of [undefined, []])
      expect(refused(asked(definition), byCheck("Submit", { checks }), checkActor)).toEqual(
        refusals.permission("Automated check", "choose Submit on Quote"),
      );
    expect(ok(asked(definition), byCheck(), checkActor).decision?.outcome).toBe("Submit");
  });

  it("is refused a reconfirmation and is never offered one", () => {
    const decided = decision(4, "documents", "check", {
      evidenceIds: [quote.id],
      authority: "check",
    });
    const newer = document(5, "documents", "doc-quote", "v2", { documentTypeSlug: "quote" });
    const s = {
      ...asked(on("documents", decider), caseWith({ decisions: [decided], lastSequence: 5 })),
      evidence: [quote, justification, newer],
    };
    const again = {
      command: "reconfirm",
      decisionId: id("d"),
      reconfirmsDecisionId: decided.id,
    } satisfies CommandInput;
    expect(refused(s, again, checkActor)).toEqual(
      refusals.permission("Automated check", "reconfirm Quote"),
    );
    const reconfirms = (actor: Actor) =>
      evaluate(s, now, actor).actions.filter((a) => a.command === "reconfirm");
    expect(reconfirms(checkActor)).toEqual([]);
    // A person asked may reconfirm it.
    expect(reconfirms(actors.ana)).toHaveLength(1);
  });

  it("is refused a submission or acknowledgement with no decide check", () => {
    const holds = [check("a", "Advise check"), check("r", "Require check", { setting: "require" })];
    const acknowledgement = withRequirement("documents", {
      kind: "acknowledgement",
      checks: holds,
    });
    for (const definition of [on("documents", ...holds), acknowledgement, purchaseRequest]) {
      const outcome = definition === acknowledgement ? "Acknowledge" : "Submit";
      expect(refused(asked(definition), decideOn("documents", outcome), checkActor)).toEqual(
        refusals.noDecidingCheck("Automated check", "Quote"),
      );
    }
  });

  it("A6: is refused a review or approval as not a person, even with a decide check", () => {
    const s = asked(on("budget", decider), submitted());
    expect(refused(s, decideOn("budget", "Approve"), checkActor)).toEqual(
      refusals.notHuman("Automated check", "decide Budget review"),
    );
  });

  it("is offered decide in the actions list only where it may decide", () => {
    const decides = (definition: ProcessDefinition) =>
      evaluate(asked(definition), now, checkActor).actions.filter((a) => a.command === "decide");
    expect(decides(on("documents", decider))).toEqual([
      {
        command: "decide",
        requirementId: "documents",
        outcomes: ["Submit"],
        authority: "check",
      },
    ]);
    expect(decides(on("documents", { ...decider, setting: "require" }))).toEqual([]);
  });
});

describe("evidence, facts, and decisions", () => {
  it("refuses someone without the permission, and evidence toward a requirement that does not apply", () => {
    const s = caseWith({ evidence: [quote], decisions: [decision(3, "documents", "ana")] });
    const reader: Actor = { id: "sam", kind: "member", permissions: ["project.read"] };
    const file = (requirementId: string, version = "v9"): CommandInput => ({
      command: "add-evidence",
      evidenceId: id("e"),
      kind: "document",
      requirementId,
      documentId: "doc-quote",
      documentVersionId: version,
      documentTypeSlug: "quote",
    });
    expect(
      (
        [
          file("documents"),
          { command: "set-fact", attribute: "amount", value: 1 },
          decideOn("budget", "Approve"),
        ] satisfies CommandInput[]
      ).map((input) => refused(s, input, reader)),
    ).toEqual([
      refusals.permission("Sam Lee", "add evidence"),
      refusals.permission("Sam Lee", "change this case"),
      refusals.permission("Sam Lee", "decide Budget review"),
    ]);
    const { legal: _legal, ...openedAt } = caseWith().openedAt;
    const low = caseWith({ facts: { amount: 100 }, openedAt });
    expect(refused(low, file("legal"), actors.lee)).toEqual(
      refusals.evidenceTargetClosed("Legal review", "not_applicable"),
    );
    expect(
      refused(s, decideOn("budget", "Approve", { evidenceIds: ["nope"] }), actors.sam),
    ).toEqual(refusals.evidenceUnknown("Budget review"));
    expect(
      refused(
        s,
        { command: "reassign", requirementId: "documents", actorIds: ["ana"] },
        actors.kim,
      ),
    ).toEqual(refusals.notOpen("Quote", "reassigned", "satisfied"));
    // A new version replaces the current one, toward the same requirement.
    const v2 = document(3, "documents", "doc-quote", "v2");
    const added = ok(caseWith({ evidence: [quote, v2] }), file("documents"), actors.ana);
    expect(added.supersedesEvidenceId).toBe(v2.id);
    expect(added.entry.requirementId).toBe("documents");
    expect(added.state.evidence).toHaveLength(3);
  });

  it("lets an external participant decide, records a return's reason without the evidence it lacks, and logs a re-evaluated fact", () => {
    const s = caseWith({ evidence: [quote], decisions: [decision(3, "documents", "ana")] });
    const external: Actor = { ...actors.sam, kind: "external_participant" };
    expect(ok(s, decideOn("budget", "Approve"), external).decision?.deciderId).toBe("sam");
    const withDocs = caseWith({
      ...s,
      definition: withRequirement("budget", { requires: { documents: [{ type: "budget" }] } }),
    });
    expect(
      ok(withDocs, decideOn("budget", "Return", { rationale: "Old quote." }), actors.sam).decision,
    ).toMatchObject({ outcome: "Return", rationale: "Old quote.", evidenceIds: [] });
    const loud = ok(
      caseWith(),
      { command: "reevaluate", facts: { amount: 100 }, changedAttributes: ["amount"] },
      actors.system,
    );
    expect(loud.state.factChanges).toEqual([{ attribute: "amount", sequence: 2, at: now }]);
  });
});

describe("routing a case", () => {
  it("refuses someone without the permission, a blank reason, and a requirement not on the case, and records the change", () => {
    const s = caseWith({ evidence: [quote], decisions: [decision(3, "documents", "ana")] });
    const spec = {
      id: "insurance",
      name: "Insurance check",
      kind: "acknowledgement",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
    } as const;
    const commands: [CommandInput, string, string, string | null][] = [
      [{ command: "close-case", reason: "x" }, "close this case", "this case", null],
      [
        { command: "add-requirement", requirement: spec, reason: "x", references },
        "add Insurance check",
        "Insurance check",
        null,
      ],
      [
        { command: "remove-requirement", requirementId: "budget", reason: "x" },
        "remove a step",
        "Budget review",
        "removed",
      ],
      [
        { command: "waive-requirement", requirementId: "budget", reason: "x" },
        "waive a step",
        "Budget review",
        "waived",
      ],
      [
        { command: "reopen-requirement", requirementId: "documents", reason: "x" },
        "reopen a step",
        "Quote",
        "reopened",
      ],
    ];
    for (const [input, act, subject, kind] of commands) {
      expect(refused(s, input, actors.ana)).toEqual(refusals.permission("Ana Ruiz", act));
      const verb = act.split(" ")[0] ?? act;
      expect(refused(s, { ...input, reason: "  " } as CommandInput, actors.kim)).toEqual(
        refusals.reasonRequired(verb, subject),
      );
      if (kind) {
        expect(
          refused(s, { ...input, requirementId: "ghost" } as CommandInput, actors.kim).code,
        ).toBe("unknown-requirement");
        const r = ok(s, input, actors.kim);
        expect(r.state.changes.map((c) => c.kind)).toEqual([kind]);
        expect(r.entry.authority).toBe(kind === "waived" ? "waive" : "route");
      }
    }
    expect(
      refused(s, { command: "migrate-case", definition: purchaseRequest }, actors.ana),
    ).toEqual(refusals.permission("Ana Ruiz", "migrate this case"));
    expect(refused(s, { command: "add-requirement", reason: "x" }, actors.kim).code).toBe(
      "requirement-unnamed",
    );
    expect(
      refused(s, { command: "reassign", requirementId: "ghost", actorIds: ["sam"] }, actors.kim)
        .code,
    ).toBe("unknown-requirement");
    expect(ok(s, { command: "close-case", reason: "x" }, actors.kim).entry).toMatchObject({
      command: "close_case",
      authority: "route",
    });
  });
});

describe("difference", () => {
  it("withdraws a requirement the new version leaves out, and says nothing of one that already needed reconfirming", () => {
    const without: ProcessDefinition = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.filter((r) => r.id !== "budget"),
      milestones: purchaseRequest.milestones.map((m) => ({
        ...m,
        requires: m.requires.filter((x) => x !== "budget"),
      })),
    };
    const d = difference(
      evaluate(caseWith(), now),
      evaluate(caseWith({ definition: without }), now),
    );
    expect(d).toMatchObject({
      withdrawn: ["budget"],
      sentences: ["This withdraws Budget review."],
    });
    const replaced = caseWith({
      evidence: [quote, document(4, "documents", "doc-quote", "v2", { documentTypeSlug: "quote" })],
      decisions: [
        decision(2, "documents", "ana"),
        decision(3, "budget", "sam", { evidenceIds: [quote.id] }),
      ],
    });
    expect(
      ok(replaced, { command: "set-fact", attribute: "amount", value: 40000 }, actors.ana)
        .difference,
    ).toMatchObject({ introduced: [], withdrawn: [], needsReconfirmation: [], sentences: [] });
    const same = evaluate(replaced, now);
    expect(difference(same, same).sentences).toEqual(["Nothing about this case changes."]);
  });
});

describe("start-case", () => {
  const input = (facts: Record<string, number>, suffix: string) => ({
    definition: purchaseRequest,
    facts,
    intake: {
      formId: "purchase-request",
      formResponseId: `fr-${suffix}`,
      evidenceId: `ev-${suffix}`,
    },
    policies: caseWith().policies,
    eligibility: caseWith().eligibility,
    plannable: {},
    escalationEligibility: {},
    names: caseWith().names,
  });

  it("opens the initial set, binds the intake response, and projects Assignments", () => {
    const s = startCase(input({ amount: 30000 }, "1"), actors.ana, now);
    expect((s.entry.detail.opened ?? []).map((o) => o.requirement_id)).toEqual([
      "documents",
      "budget",
      "legal",
      "approval",
    ]);
    expect(s.before.requirements).toEqual([]);
    expect(s.after.requirements.map((r) => r.status)).toEqual([
      "open",
      "blocked",
      "blocked",
      "blocked",
    ]);
    expect(s.evidence).toMatchObject({
      kind: "form_response",
      formResponseId: "fr-1",
      sequence: 1,
    });
    expect(s.assignments).toEqual([
      { requirementId: "documents", assigneeActorId: null, assigneeRole: "Requester" },
    ]);
    expect(s.entry).toMatchObject({
      command: "start_case",
      authority: "project.write",
      milestonesAfter: [],
      stagesAfter: ["review"],
    });
    expect(s.entry.detail.opened).toHaveLength(4);
    // The deadlines it set, which process health reads, and the wake-up calls they need.
    const due = new Date(now.getTime() + 72 * 3_600_000);
    expect(s.entry.detail.deadlines).toEqual([
      { requirement_id: "budget", due_at: due.toISOString() },
      { requirement_id: "legal", due_at: "2026-05-07T00:00:00.000Z", due_on: "2026-05-06" },
      { requirement_id: "approval", due_at: "2026-05-12T00:00:00.000Z", due_on: "2026-05-11" },
    ]);
    expect(s.timers).toEqual([
      { requirementId: "budget", kind: "due", at: due },
      { requirementId: "legal", kind: "due", at: new Date("2026-05-07T00:00:00.000Z") },
      { requirementId: "approval", kind: "due", at: new Date("2026-05-12T00:00:00.000Z") },
    ]);
    expect(s.entry).toMatchObject({
      evidenceId: s.evidence?.id,
      evidenceIds: [s.evidence?.id],
      policyVersionIds: [],
      detail: { changes: [] },
    });
    expect(s.state).toMatchObject({
      factChanges: [],
      evidence: [s.evidence],
      decisions: [],
      changes: [],
      reassignments: [],
    });
    expect(s.reassigned).toEqual([]);
    expect(s.events).toEqual([
      { type: "case.stage_changed", payload: { stage_id: "review", status: "active" } },
    ]);
    expect(s.ended).toBeUndefined();
    const low = startCase(input({ amount: 100 }, "2"), actors.ana, now);
    expect(low.after.requirements.find((r) => r.id === "legal")?.status).toBe("not_applicable");
    expect((low.entry.detail.opened ?? []).map((o) => o.requirement_id)).not.toContain("legal");
  });

  it("takes the Member an App filed for as the submitter separation of duties bars, and records them as acted for", () => {
    // Budget review open at the start, its Finance pool holding Sam and Lee.
    const open: ProcessDefinition = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.map((r) =>
        r.id === "budget" ? { ...r, dependsOn: [] } : r,
      ),
    };
    const base = {
      ...input({ amount: 30000 }, "4"),
      definition: open,
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
    };
    const budget = (r: ReturnType<typeof startCase>) =>
      r.after.requirements.find((x) => x.id === "budget");
    const filed = startCase({ ...base, requestedFor: "sam" }, actors.kim, now);
    expect(filed.state.submitterId).toBe("sam");
    expect(filed.entry.onBehalfOf).toBe("sam");
    expect(budget(filed)?.waitingOn).toEqual(["lee"]);
    // Started for no one, whoever started it submits it and acts for no one else.
    const own = startCase(base, actors.kim, now);
    expect(own.state.submitterId).toBe("kim");
    expect(own.entry.onBehalfOf).toBeUndefined();
    expect(budget(own)?.waitingOn).toEqual(["sam", "lee"]);
  });

  it("records the end when nothing at all applies", () => {
    const everythingConditional: ProcessDefinition = {
      ...purchaseRequest,
      requirements: purchaseRequest.requirements.map((r) => ({
        ...r,
        appliesWhen: { all: [{ attribute: "amount", is: [{ op: ">=", value: 25000 }] }] },
      })),
    };
    const s = startCase(
      { ...input({ amount: 10 }, "3"), definition: everythingConditional },
      actors.ana,
      now,
    );
    expect(s.ended).toEqual({ state: "approved" });
    expect(s.after.ended?.state).toBe("approved");
    expect(s.entry.detail.changes.map((c) => c.kind)).toEqual(["ended"]);
  });
});

describe("reconfirm after a Return", () => {
  it("clears downstream reviews once resubmitted", () => {
    const base = reviewed();
    const returned = ok(
      base,
      decideOn("approval", "Return", { rationale: "Old quote." }),
      actors.kim,
    );
    const resubmitted = ok(returned.state, decideOn("documents", "Submit"), actors.ana, at(11));
    expect(status(resubmitted, "budget")).toBe("needs_reconfirmation");
    const budgetId = base.decisions[1]?.id as string;
    const legalId = base.decisions[2]?.id as string;
    const one = ok(
      resubmitted.state,
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: budgetId },
      actors.sam,
      at(12),
    );
    const two = ok(
      one.state,
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: legalId },
      actors.lee,
      at(13),
    );
    expect(status(two, "approval")).toBe("open");
    expect(two.events).toContainEqual({
      type: "case.milestone_reached",
      payload: { milestone_id: "reviewed" },
    });
  });
});

const reopen = (changedAttributes: string[] = [], reason = "New facts came to light.") =>
  ({ command: "reopen-case", reason, changedAttributes }) as const;
const approvedCase = () => ok(reviewed(), decideOn("approval", "Approve"), actors.kim).state;

describe("reopen-case", () => {
  it("a reopened case whose final milestone is still reached stays active until a requirement added to it is satisfied", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      discretionary: true,
      satisfiedBy: { any: true },
      assignment: { role: "Security" },
    };
    const ended = {
      ...approvedCase(),
      definition: { ...purchaseRequest, requirements: [...purchaseRequest.requirements, security] },
      eligibility: { ...caseWith().eligibility, security: ["lee"] },
    };
    const r = ok(ended, reopen(), actors.kim, at(11));
    expect(r.ended).toBeUndefined();
    expect(r.after.ended).toBeUndefined();
    expect(r.after.milestones.find((m) => m.id === "approved")?.reached).toBe(true);
    expect(r.entry).toMatchObject({
      command: "reopen_case",
      authority: "route",
      reason: "New facts came to light.",
    });
    expect(r.entry.detail.changes.map((c) => c.kind)).toEqual(["case_reopened"]);
    expect(r.difference.sentences).toEqual(["This reopens the case."]);
    expect(r.events).toContainEqual({ type: "case.reopened", payload: {} });
    // A command that leaves the final Milestone reached does not end it again.
    const noted = ok(
      r.state,
      { command: "add-evidence", evidenceId: id("e"), kind: "document", documentId: "x" },
      actors.ana,
      at(12),
    );
    expect(noted.ended).toBeUndefined();
    const added = ok(
      noted.state,
      { command: "add-requirement", requirementId: "security", reason: "Vendor handles data." },
      actors.kim,
      at(13),
    );
    expect(added.after.milestones.find((m) => m.id === "approved")?.reached).toBe(false);
    const done = ok(added.state, decideOn("security", "Approve"), actors.lee, at(14));
    expect(done.ended).toEqual({ state: "approved" });
    const reopened = ok(
      noted.state,
      { command: "reopen-requirement", requirementId: "approval", reason: "Look again." },
      actors.kim,
      at(13),
    );
    expect(reopened.ended).toBeUndefined();
    expect(ok(reopened.state, decideOn("approval", "Approve"), actors.kim, at(14)).ended).toEqual({
      state: "approved",
    });
  });

  it("a reopened case ends approved once the decision a changed fact affects is reconfirmed", () => {
    const ended = { ...approvedCase(), facts: { amount: 40000 } };
    const legal = ended.decisions.find((d) => d.requirementId === "legal");
    const r = ok(ended, reopen(["amount"]), actors.kim, at(11));
    expect(r.ended).toBeUndefined();
    const reconfirmed = ok(
      r.state,
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: legal?.id ?? "" },
      actors.lee,
      at(12),
    );
    expect(reconfirmed.ended).toEqual({ state: "approved" });
  });

  it("a rejected case reopened waits on its approver", () => {
    const rejected = ok(
      reviewed(),
      decideOn("approval", "Reject", { rationale: "Too much." }),
      actors.kim,
    ).state;
    const r = ok(rejected, reopen(), actors.kim, at(11));
    const approval = r.after.requirements.find((x) => x.id === "approval");
    expect(approval).toMatchObject({ status: "open", waitingOn: ["kim"], satisfiedBy: [] });
    expect(r.state.decisions.filter((d) => d.effect === "rejects")).toHaveLength(1);
    const approved = ok(r.state, decideOn("approval", "Approve"), actors.kim, at(12));
    expect([status(approved, "approval"), approved.ended]).toEqual([
      "satisfied",
      { state: "approved" },
    ]);
  });

  it("a fact changed while the case was ended puts a decision reading it into reconfirmation on reopen", () => {
    const closed = ok(reviewed(), { command: "close-case", reason: "Paused." }, actors.kim).state;
    const ended = { ...closed, facts: { amount: 40000 } };
    const unchanged = ok(ended, reopen(), actors.kim, at(11));
    expect(status(unchanged, "legal")).toBe("satisfied");
    const r = ok(ended, reopen(["amount"]), actors.kim, at(11));
    expect(status(r, "legal")).toBe("needs_reconfirmation");
    expect(r.entry.detail.changed_attributes).toEqual(["amount"]);
    expect(r.difference.sentences).toEqual([
      "This reopens the case and requires Legal review to reconfirm.",
      "Quote and Budget review remain valid.",
      "The Reviewed milestone would no longer be reached.",
    ]);
  });

  it("an as-of read before the reopening shows the case ended", () => {
    const ended = approvedCase();
    const r = ok(ended, reopen(), actors.kim, at(11));
    const asOf = {
      ...r.state,
      changes: r.state.changes.filter((c) => c.sequence < r.state.lastSequence),
    };
    expect(evaluate(asOf, at(11)).ended).toMatchObject({ state: "approved" });
    expect(evaluate(r.state, at(11)).ended).toBeUndefined();
    const again = ok(r.state, { command: "close-case", reason: "Done." }, actors.kim, at(12));
    expect(evaluate(again.state, at(12)).ended).toMatchObject({ state: "closed" });
  });

  it("refuses an active case, a missing reason, and a holder without route", () => {
    expect(refused(reviewed(), reopen(), actors.kim)).toEqual(refusals.notEnded());
    expect(refused(approvedCase(), reopen([], " "), actors.kim)).toEqual(
      refusals.reasonRequired("reopen", "this case"),
    );
    expect(refused(approvedCase(), reopen(), actors.ana)).toEqual(
      refusals.permission("Ana Ruiz", "reopen this case"),
    );
  });
});

describe("requires.forms and plannableBy", () => {
  it("a requirement with requires.forms is not satisfied without the form response", () => {
    const s = {
      ...submitted(),
      definition: withRequirement("documents", {
        requires: {
          documents: [{ type: "quote" }, { type: "justification" }],
          forms: ["vendor-questionnaire"],
        },
      }),
      decisions: [],
    };
    expect(evaluate(s, now).requirements[0]?.evidence.missing).toEqual([
      "The Vendor questionnaire response is missing.",
    ]);
    expect(refused(s, decideOn("documents", "Submit"), actors.ana)).toEqual(
      refusals.evidenceMissing(
        "Quote",
        "Submit",
        ["The Vendor questionnaire response is missing."],
        ["the Vendor questionnaire response"],
      ),
    );
    const answered = ok(
      s,
      {
        command: "add-evidence",
        evidenceId: id("e"),
        kind: "form_response",
        requirementId: "documents",
        formId: "f-vq",
        formSlug: "vendor-questionnaire",
        formResponseId: "fr-vq",
      },
      actors.ana,
    );
    expect(
      status(ok(answered.state, decideOn("documents", "Submit"), actors.ana), "documents"),
    ).toBe("satisfied");
  });

  it("a plannableBy role may add the requirement and others may not", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      discretionary: true,
      plannableBy: ["Requester"],
      satisfiedBy: { any: true },
      assignment: { role: "Security" },
    };
    const s = caseWith({
      ...submitted(),
      definition: { ...purchaseRequest, requirements: [...purchaseRequest.requirements, security] },
      plannable: { security: ["ana"] },
    });
    const add: CommandInput = {
      command: "add-requirement",
      requirementId: "security",
      reason: "Vendor handles data.",
    };
    expect(evaluate(s, now, actors.ana).actions).toContainEqual({
      command: "add-requirement",
      requirementId: "security",
      name: "Security review",
      authority: "route",
    });
    expect(ok(s, add, actors.ana).entry).toMatchObject({ authority: "route" });
    expect(refused(s, add, actors.sam)).toEqual(
      refusals.permission("Sam Lee", "add Security review"),
    );
    expect(evaluate(s, now, actors.sam).actions.map((a) => a.command)).not.toContain(
      "add-requirement",
    );
    const inline: CommandInput = {
      command: "add-requirement",
      requirement: { ...security, id: "privacy", name: "Privacy review" },
      reason: "Personal data.",
      references,
    };
    expect(refused(s, inline, actors.ana)).toEqual(
      refusals.permission("Ana Ruiz", "add Privacy review"),
    );
    const others: [CommandInput, string][] = [
      [{ command: "close-case", reason: "x" }, "close this case"],
      [{ command: "remove-requirement", requirementId: "budget", reason: "x" }, "remove a step"],
      [{ command: "reopen-requirement", requirementId: "budget", reason: "x" }, "reopen a step"],
      [{ command: "migrate-case", definition: s.definition }, "migrate this case"],
    ];
    for (const [input, act] of others)
      expect(refused(s, input, actors.ana)).toEqual(refusals.permission("Ana Ruiz", act));
    const closed = ok(s, { command: "close-case", reason: "x" }, actors.kim).state;
    expect(refused(closed, reopen(), actors.ana)).toEqual(
      refusals.permission("Ana Ruiz", "reopen this case"),
    );
  });
});

describe("vetoes and their override", () => {
  const outcomes: Requirement["outcomes"] = [
    { name: "Approve", effect: "satisfies" },
    { name: "Veto", effect: "vetoes" },
  ];
  /** Legal review takes a veto, under `rule`, from Lee Park, Sam Lee, and Ana Ruiz. */
  const vetoable = (rule: Requirement["satisfiedBy"] = { any: true }, base = purchaseRequest) =>
    caseWith({
      ...submitted(),
      decisions: [...submitted().decisions, decision(5, "budget", "sam")],
      lastSequence: 5,
      definition: withRequirement("legal", { satisfiedBy: rule, outcomes }, base),
      eligibility: { ...caseWith().eligibility, legal: ["lee", "sam", "ana"] },
    });
  const veto = decideOn("legal", "Veto", { rationale: "The indemnity is missing." });
  const ada: Actor = {
    ...actors.kim,
    permissions: [...actors.kim.permissions, "project.override"],
  };
  const overrideLegal = {
    command: "override-veto",
    requirementId: "legal",
    reason: "Covered by the master agreement.",
  } as const;

  it("a veto blocks the milestone however many approved", () => {
    const direct = withMilestone("approved", { requires: ["legal"] });
    const approvedTwice = caseWith({
      ...vetoable({ atLeast: 2 }, direct),
      decisions: [
        ...submitted().decisions,
        decision(5, "budget", "sam"),
        decision(6, "legal", "sam"),
        decision(7, "legal", "ana"),
        decision(8, "legal", "lee", { outcome: "Veto", effect: "vetoes", rationale: "No." }),
        // A later satisfying decision by the vetoer does not lift it.
        decision(9, "legal", "lee"),
      ],
      lastSequence: 9,
    });
    const e = evaluate(approvedTwice, now, ada, "kim");
    expect(e.requirements.find((r) => r.id === "legal")).toMatchObject({
      status: "vetoed",
      explanation: "Vetoed by Lee Park on 1 May 2026: No.",
      waitingOn: [],
      overdue: false,
    });
    // The Milestone's explanation and the blockers say it in one wording.
    expect(e.milestones.find((m) => m.id === "approved")).toMatchObject({
      reached: false,
      explanation: "The Approved milestone waits for Legal review, which Lee Park vetoed.",
    });
    expect(e.blockers[0]).toBe(
      "The Approved milestone waits for Legal review, which Lee Park vetoed.",
    );
    expect(e.actions).toContainEqual({
      command: "override-veto",
      requirementId: "legal",
      authority: "override",
    });
    // Recorded by a command: the requirement satisfied by one approval is vetoed, and nothing more is decided on it.
    const approved = ok(vetoable(), decideOn("legal", "Approve"), actors.sam);
    expect(refused(approved.state, decideOn("legal", "Veto"), actors.lee, at(11)).code).toBe(
      "rationale-required",
    );
    const vetoed = ok(approved.state, veto, actors.lee, at(11));
    expect(status(vetoed, "legal")).toBe("vetoed");
    expect(vetoed.difference.sentences).toEqual([
      "The Reviewed milestone would no longer be reached.",
    ]);
    expect(
      consequence(vetoed.before, vetoed.after, {
        caseName: "Case 4",
        requirementId: "legal",
        outcome: "Veto",
      }),
    ).toBe(
      "blocks Legal review until the veto is overridden or the step reopened. The Reviewed milestone would no longer be reached.",
    );
    expect(refused(vetoed.state, decideOn("legal", "Approve"), actors.ana, at(12))).toEqual(
      refusals.notOpen("Legal review", "decided", "vetoed"),
    );
    // The vetoer's assignment closes completed, as any decider's does.
    expect(closedReason(vetoed.after, { requirementId: "legal", assigneeActorId: "lee" })).toBe(
      "completed",
    );
    expect(closedReason(vetoed.after, { requirementId: "legal", assigneeActorId: "ana" })).toBe(
      "no_longer_needed",
    );
    expect(closedReason(vetoed.after, { requirementId: "approval", assigneeActorId: null })).toBe(
      "no_longer_needed",
    );
    // A veto with no reason is explained without one.
    const silent = caseWith({
      ...vetoable(),
      decisions: [
        ...vetoable().decisions,
        decision(6, "legal", "lee", { outcome: "Veto", effect: "vetoes" }),
      ],
      lastSequence: 6,
    });
    expect(evaluate(silent, now).requirements.find((r) => r.id === "legal")?.explanation).toBe(
      "Vetoed by Lee Park on 1 May 2026.",
    );
  });

  it("a veto under all is refused to everyone else, and after its override the vetoer may approve", () => {
    const vetoed = ok(vetoable({ all: true }), veto, actors.lee);
    expect(refused(vetoed.state, decideOn("legal", "Approve"), actors.sam, at(11)).code).toBe(
      "not-open",
    );
    const overridden = ok(vetoed.state, overrideLegal, ada, at(11));
    expect(overridden.after.requirements.find((r) => r.id === "legal")).toMatchObject({
      status: "open",
      remaining: { sentence: "0 of 3 reviews; 3 pending" },
    });
    expect(
      status(ok(overridden.state, decideOn("legal", "Approve"), actors.lee, at(12)), "legal"),
    ).toBe("open");
  });

  it("a return does not lift a veto: one naming a vetoed requirement is refused", () => {
    const returning = withRequirement(
      "budget",
      {
        outcomes: [
          { name: "Approve", effect: "satisfies" },
          { name: "Return", effect: "returns", returns: ["legal"] },
        ],
      },
      vetoable().definition,
    );
    const s = caseWith({ ...vetoable(), decisions: submitted().decisions, definition: returning });
    const sendBack = decideOn("budget", "Return", { rationale: "Recheck the vendor." });
    expect(refused(ok(s, veto, actors.lee).state, sendBack, actors.sam, at(11))).toEqual(
      refusals.vetoed("Legal review"),
    );
    // A Return Decision stays counted on its own Requirement, so a reopen of it supersedes it.
    const returned = ok(s, sendBack, actors.sam);
    const resubmitted = ok(returned.state, decideOn("legal", "Approve"), actors.lee, at(11));
    const approved = ok(resubmitted.state, decideOn("budget", "Approve"), actors.sam, at(12));
    const reopened = ok(
      approved.state,
      { command: "reopen-requirement", requirementId: "budget", reason: "Start again." },
      actors.kim,
      at(13),
    );
    expect(reopened.supersededDecisionIds).toContain(returned.decision?.id);
  });

  it("separation of duties bars a vetoer while the veto stands, and not once it is overridden", () => {
    const definition = withRequirement(
      "approval",
      { distinctFrom: ["legal"] },
      withRequirement(
        "budget",
        {
          outcomes: [
            { name: "Approve", effect: "satisfies" },
            { name: "Return", effect: "returns", returns: ["legal"] },
          ],
        },
        vetoable().definition,
      ),
    );
    const s = caseWith({
      ...vetoable(),
      decisions: submitted().decisions,
      definition,
      eligibility: { ...vetoable().eligibility, approval: ["kim", "lee", "sam"] },
    });
    const barred = (state: CaseState) =>
      evaluate(state, now)
        .requirements.find((r) => r.id === "approval")
        ?.barred.map((b) => b.actorId);
    // Through a Return: Budget review sends Legal review back, and Lee Park's later veto bars them.
    const returned = ok(
      s,
      decideOn("budget", "Return", { rationale: "Recheck the vendor." }),
      actors.sam,
    );
    const vetoed = ok(returned.state, veto, actors.lee, at(11));
    expect(barred(vetoed.state)).toEqual(["lee"]);
    expect(barred(ok(vetoed.state, overrideLegal, ada, at(12)).state)).toEqual([]);
  });

  it("override restores satisfaction from the other decisions", () => {
    const approvedThenVetoed = (rule: Requirement["satisfiedBy"]) =>
      ok(
        ok(vetoable(rule), decideOn("legal", "Approve"), actors.sam).state,
        veto,
        actors.lee,
        at(11),
      );
    const any = approvedThenVetoed({ any: true });
    const overridden = ok(any.state, overrideLegal, ada, at(12));
    expect(status(overridden, "legal")).toBe("satisfied");
    expect(overridden.entry).toMatchObject({
      command: "override_veto",
      requirementId: "legal",
      authority: "override",
      reason: "Covered by the master agreement.",
      enforcement: "mandatory",
    });
    expect(overridden.entry.detail.changes).toMatchObject([
      { kind: "overridden", requirementId: "legal", decisionId: any.decision?.id },
    ]);
    expect(overridden.supersededDecisionIds).toEqual([any.decision?.id]);
    expect(overridden.difference.sentences).toEqual(["This reaches the Reviewed milestone."]);
    const preview_ = preview(any.state, overrideLegal, ada, at(12));
    expect(preview_.ok && preview_.difference.sentences).toEqual([
      "This reaches the Reviewed milestone.",
    ]);
    // Under atLeast 2 the one approval left does not meet the rule: the requirement is open again.
    const two = ok(approvedThenVetoed({ atLeast: 2 }).state, overrideLegal, ada, at(12));
    expect(status(two, "legal")).toBe("open");
    const act = { caseName: "Case 4", requirementId: "legal" };
    expect(consequence(two.before, two.after, act)).toMatch(/^returns Legal review to open\. /);
    expect(consequence(overridden.before, overridden.after, act)).toBe(
      "satisfies Legal review, opens Approval, and reaches the Reviewed milestone. Waiting on Kim Chen for Approval.",
    );
    expect(refused(two.state, overrideLegal, ada, at(13))).toEqual(
      refusals.notVetoed("Legal review"),
    );
    // A vetoed requirement that no longer applies has no veto to override either.
    const lower = { command: "set-fact", attribute: "amount", value: 1000 } as const;
    const withdrawn = ok(any.state, lower, actors.kim, at(12));
    expect(status(withdrawn, "legal")).toBe("withdrawn");
    expect(refused(withdrawn.state, overrideLegal, ada, at(13)).code).toBe("not-vetoed");
    // Reopening supersedes a veto too.
    const reopened = ok(
      any.state,
      { command: "reopen-requirement", requirementId: "legal", reason: "Start again." },
      actors.kim,
      at(12),
    );
    expect(status(reopened, "legal")).toBe("open");
    expect(reopened.supersededDecisionIds).toContain(any.decision?.id);
  });

  it("holds a veto through another requirement's reopen, and a removal and re-adding lifts it", () => {
    const vetoed = ok(vetoable(), veto, actors.lee);
    const other = ok(
      vetoed.state,
      { command: "reopen-requirement", requirementId: "budget", reason: "Again." },
      actors.kim,
      at(11),
    );
    expect(status(other, "legal")).toBe("vetoed");
    const readded = caseWith({
      ...vetoed.state,
      definition: withRequirement("budget", { outcomes }),
      decisions: [
        ...submitted().decisions,
        decision(5, "budget", "sam", { outcome: "Veto", effect: "vetoes" }),
      ],
      changes: [
        change(6, { kind: "removed", requirementId: "budget", reason: "Not needed." }),
        change(7, { kind: "added", requirementId: "budget", reason: "Needed after all." }),
      ],
      lastSequence: 7,
    });
    const e = evaluate(readded, now, ada, "kim");
    expect(e.requirements.find((r) => r.id === "budget")?.status).toBe("open");
    expect(e.actions).not.toContainEqual(expect.objectContaining({ command: "override-veto" }));
  });

  it("keeps the person who submitted the case from overriding a veto they may not decide", () => {
    const s = caseWith({ ...ok(vetoable(), veto, actors.lee).state, submitterId: "kim" });
    expect(refused(s, overrideLegal, ada, at(11))).toEqual(
      refusals.submitterBarred("Kim Chen", "Legal review", "they", "override the veto on"),
    );
    const owner: Actor = { ...ada, permissions: [...ada.permissions, "org.manage"] };
    expect(ok(s, overrideLegal, owner, at(11)).entry.detail.separation_bypassed).toEqual({
      requirement_id: null,
    });
  });

  it("the engine refuses override-veto by the system", () => {
    const vetoed = ok(vetoable(), veto, actors.lee);
    const all = [...ada.permissions];
    expect(
      refused(vetoed.state, overrideLegal, { ...actors.system, permissions: all }, at(11)),
    ).toEqual(refusals.notHuman("System", "override the veto on Legal review"));
    const token: Actor = { id: "token", kind: "api_token", permissions: all };
    expect(refused(vetoed.state, overrideLegal, token, at(11)).code).toBe("not-a-person");
    expect(
      evaluate(vetoed.state, at(11), { ...actors.system, permissions: all }).actions,
    ).not.toContainEqual(expect.objectContaining({ command: "override-veto" }));
    expect(refused(vetoed.state, overrideLegal, actors.kim, at(11))).toEqual(
      refusals.permission("Kim Chen", "override a veto"),
    );
    expect(refused(vetoed.state, { ...overrideLegal, reason: " " }, ada, at(11))).toEqual(
      refusals.reasonRequired("override the veto on", "Legal review"),
    );
  });

  it("waive and remove refuse a vetoed requirement", () => {
    const s = caseWith({
      ...submitted(),
      definition: withRequirement("budget", { outcomes }),
    });
    const vetoed = ok(s, decideOn("budget", "Veto", { rationale: "Over budget." }), actors.sam);
    for (const command of ["waive-requirement", "remove-requirement"] as const) {
      expect(
        refused(
          vetoed.state,
          { command, requirementId: "budget", reason: "x" },
          actors.kim,
          at(11),
        ),
      ).toEqual(refusals.vetoed("Budget review"));
    }
    const offered = evaluate(vetoed.state, at(11), actors.kim).actions;
    expect(offered.filter((a) => a.requirementId === "budget").map((a) => a.command)).toEqual([
      "reopen-requirement",
    ]);
  });

  it("strict cannot be waived or removed", () => {
    const s = caseWith({
      ...submitted(),
      definition: withRequirement("budget", { enforcement: "strict" }),
    });
    expect(
      refused(
        s,
        { command: "waive-requirement", requirementId: "budget", reason: "x" },
        actors.kim,
      ),
    ).toEqual(refusals.mandatory("Budget review", "strict", "waived"));
    expect(
      refused(
        s,
        { command: "remove-requirement", requirementId: "budget", reason: "x" },
        actors.kim,
      ),
    ).toEqual(refusals.mandatory("Budget review", "strict", "removed"));
    const offered = evaluate(s, now, actors.kim).actions.filter(
      (a) => a.requirementId === "budget",
    );
    expect(offered.map((a) => a.command)).toEqual(["reassign", "remind"]);
    // Named as standard, a requirement says nothing of its enforcement.
    const standard = withRequirement("budget", { enforcement: "standard" });
    expect(definitionSentences(standard, references).requirements.budget).not.toMatch(
      /standard|strict|mandatory/,
    );
  });
});

describe("claim", () => {
  /** Budget review asks a Finance pool of Sam Lee and Lee Park. */
  const pooled = (rule: Requirement["satisfiedBy"] = { any: true }) =>
    caseWith({
      ...submitted(),
      definition: withRequirement("budget", { satisfiedBy: rule }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee"] },
    });
  const take = { command: "reassign", requirementId: "budget", claim: "take" } as const;
  const release = { command: "reassign", requirementId: "budget", claim: "release" } as const;
  const claims = (state: CaseState, actor: Actor) =>
    evaluate(state, now, actor).actions.filter(
      (a) => a.command === "claim-assignment" && a.requirementId === "budget",
    );

  it("claim reassigns an any pool to the caller under eligibility and the history says they assigned themselves", () => {
    expect(claims(pooled(), actors.sam)).toEqual([
      { command: "claim-assignment", requirementId: "budget", authority: "eligibility" },
    ]);
    const taken = ok(pooled(), take, actors.sam);
    expect(taken.entry).toMatchObject({
      command: "reassign",
      requirementId: "budget",
      authority: "eligibility",
      detail: { reassignment: { actor_ids: ["sam"] } },
    });
    expect(taken.assignments.filter((a) => a.requirementId === "budget")).toEqual([
      { requirementId: "budget", assigneeActorId: "sam", dueAt: expect.any(Date) },
    ]);
    expect(taken.reassigned).toEqual(["budget"]);
    expect(claims(taken.state, actors.sam)).toEqual([
      {
        command: "claim-assignment",
        requirementId: "budget",
        authority: "eligibility",
        release: true,
      },
    ]);
    expect(claims(taken.state, actors.lee)).toEqual([]);
    expect(refused(taken.state, take, actors.lee, at(11))).toEqual(
      refusals.alreadyAssigned("Budget review", ["Sam Lee"]),
    );
    expect(refused(taken.state, release, actors.lee, at(11))).toEqual(
      refusals.notClaimed("Lee Park", "Budget review"),
    );
    expect(refused(pooled(), take, actors.ana)).toEqual(
      refusals.notEligible("Ana Ruiz", "be assigned Budget review"),
    );
    expect(
      evaluate(taken.state, now, actors.sam, "sam").requirements.find((r) => r.id === "budget")
        ?.whyYouMayAct,
    ).toBe("You assigned yourself this step.");
  });

  it("a pool reassigned to someone no longer eligible may be taken again", () => {
    const stale = caseWith({
      ...pooled(),
      reassignments: [reassignment(5, "budget", ["sam"])],
      eligibility: { ...pooled().eligibility, budget: ["lee", "ana"] },
      lastSequence: 5,
    });
    expect(ok(stale, take, actors.lee, at(11)).entry).toMatchObject({ authority: "eligibility" });
  });

  it("a pool reassigned to someone no longer eligible, with one person left, asks that person and offers no claim (only-you)", () => {
    const stale = caseWith({
      ...pooled(),
      reassignments: [reassignment(5, "budget", ["sam"])],
      eligibility: { ...pooled().eligibility, budget: ["lee"] },
      lastSequence: 5,
    });
    // The policy is asked again once the one reassigned leaves the pool, so Lee waits already.
    expect(
      evaluate(stale, now, actors.lee).requirements.find((r) => r.id === "budget")?.waitingOn,
    ).toEqual(["lee"]);
    expect(refused(stale, take, actors.lee, at(11)).code).toBe("only-you");
  });

  it("offers no claim to the one person a pool holds, who is asked already (only-you)", () => {
    const alone = caseWith({
      ...pooled(),
      eligibility: { ...pooled().eligibility, budget: ["sam"] },
    });
    expect(refused(alone, take, actors.sam)).toEqual(refusals.onlyYou("Sam Lee", "Budget review"));
    expect(refused(alone, take, actors.sam).code).toBe("only-you");
    expect(
      evaluate(alone, now, actors.sam).actions.filter((a) => a.command === "claim-assignment"),
    ).toEqual([]);
    // With a second person in the pool, the claim is offered again.
    const two = caseWith({
      ...pooled(),
      eligibility: { ...pooled().eligibility, budget: ["sam", "lee"] },
    });
    expect(ok(two, take, actors.sam).entry).toMatchObject({ authority: "eligibility" });
  });

  it("refuses a claim by one who cannot complete assignments, on a blocked or settled requirement, or outside the pool", () => {
    const viewer: Actor = { id: "sam", kind: "member", permissions: ["project.read"] };
    expect(refused(pooled(), take, viewer)).toEqual(
      refusals.permission("Sam Lee", "be assigned Budget review"),
    );
    expect(refused(caseWith({ ...pooled(), decisions: [] }), take, actors.sam)).toEqual(
      refusals.blocked("Budget review", "assigned", ["Quote"]),
    );
    const decided = caseWith({
      ...pooled(),
      decisions: [...submitted().decisions, decision(5, "budget", "lee")],
      lastSequence: 5,
    });
    expect(refused(decided, take, actors.sam)).toEqual(
      refusals.notOpen("Budget review", "assigned", "satisfied"),
    );
    const unasked = caseWith({ ...pooled(), eligibility: { documents: ["ana"] } });
    expect(refused(unasked, take, actors.sam).code).toBe("not-eligible");
  });

  it("says in My work whose pool the caller may take", () => {
    const claimable = (state: CaseState, actor: Actor) =>
      [...asks(state, now, actor)].filter(([, a]) => a.claimable).map(([id]) => id);
    expect(claimable(pooled(), actors.sam)).toEqual(["budget"]);
    expect(claimable(ok(pooled(), take, actors.sam).state, actors.sam)).toEqual([]);
    expect(claimable(pooled(), actors.ana)).toEqual([]);
  });

  it("says who took a pool while it is still to be worked, and no one once it is released or decided", () => {
    const claimant = (state: CaseState) => ({
      evaluated: evaluate(state, now, actors.lee).requirements.find((r) => r.id === "budget")
        ?.claimedBy,
      asked: asks(state, now, actors.lee).get("budget")?.claimedBy,
    });
    expect(claimant(pooled())).toEqual({ evaluated: undefined, asked: null });
    const taken = ok(pooled(), take, actors.sam);
    expect(claimant(taken.state)).toEqual({ evaluated: "sam", asked: "sam" });
    expect(claimant(ok(taken.state, release, actors.sam, at(11)).state)).toEqual({
      evaluated: undefined,
      asked: null,
    });
    // A manager's reassignment names someone, but no one took it.
    const routed = ok(
      pooled(),
      { command: "reassign", requirementId: "budget", actorIds: ["sam"] },
      actors.kim,
    );
    expect(claimant(routed.state)).toEqual({ evaluated: undefined, asked: null });
    const decided = ok(taken.state, decideOn("budget", "Approve"), actors.sam, at(11));
    expect(claimant(decided.state)).toEqual({ evaluated: undefined, asked: null });
  });

  it("claim under atLeast and under all is refused", () => {
    for (const rule of [{ atLeast: 2 }, { all: true }] as const) {
      expect(refused(pooled(rule), take, actors.sam)).toEqual(
        refusals.claimShared("Budget review"),
      );
      expect(claims(pooled(rule), actors.sam)).toEqual([]);
    }
  });

  it("the claimer releases a claim the requirement does not let assignees reassign", () => {
    const taken = ok(pooled(), take, actors.sam);
    expect(
      refused(
        taken.state,
        { command: "reassign", requirementId: "budget", actorIds: null },
        actors.sam,
        at(11),
      ).code,
    ).toBe("reassign-not-allowed");
    const released = ok(taken.state, release, actors.sam, at(11));
    expect(released.entry).toMatchObject({
      authority: "eligibility",
      detail: { reassignment: { actor_ids: null } },
    });
    expect(released.assignments.filter((a) => a.requirementId === "budget")).toMatchObject([
      { requirementId: "budget", assigneeActorId: null, assigneeRole: "Finance" },
    ]);
    // A manager's reassignment is not the assignee's to give back.
    const routed = ok(
      pooled(),
      { command: "reassign", requirementId: "budget", actorIds: ["sam"] },
      actors.kim,
    );
    expect(refused(routed.state, release, actors.sam, at(11))).toEqual(
      refusals.notClaimed("Sam Lee", "Budget review"),
    );
    expect(claims(routed.state, actors.sam)).toEqual([]);
    const decided = ok(taken.state, decideOn("budget", "Approve"), actors.sam, at(11));
    expect(refused(decided.state, release, actors.sam, at(12))).toEqual(
      refusals.notOpen("Budget review", "unassigned", "satisfied"),
    );
  });

  it("refuses a members policy, which names its people", () => {
    const named = withRequirement("budget", { assignment: { members: ["sam@x", "lee@x"] } });
    expect(refused(caseWith({ ...pooled(), definition: named }), take, actors.sam).code).toBe(
      "already-assigned",
    );
  });

  it("refuses a caller a separation-of-duties rule bars", () => {
    const s = caseWith({
      ...pooled(),
      definition: withRequirement("budget", { distinctFrom: ["documents"] }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "ana"] },
    });
    expect(refused(s, take, actors.ana).code).toBe("reassign-barred");
  });

  it("steps aside: it asks the others it asked, not the caller, and none can give it back (wave 7, outside O25)", () => {
    const aside = { command: "reassign", requirementId: "budget", claim: "aside" } as const;
    const stepped = ok(pooled(), aside, actors.sam);
    expect(stepped.entry).toMatchObject({
      command: "reassign",
      authority: "eligibility",
      detail: { reassignment: { actor_ids: ["lee"] } },
    });
    expect(stepped.assignments.filter((a) => a.requirementId === "budget")).toEqual([
      { requirementId: "budget", assigneeActorId: "lee", dueAt: expect.any(Date) },
    ]);
    const budget = evaluate(stepped.state, now, actors.lee).requirements.find(
      (r) => r.id === "budget",
    );
    expect(budget?.waitingOn).toEqual(["lee"]);
    // Not a claim, so Lee Park cannot give it back to the pool, Sam Lee among it.
    expect(refused(stepped.state, release, actors.lee, at(11)).code).toBe("not-claimed");
    // The last one asked cannot step aside, and one not asked has nothing to step aside from.
    expect(refused(stepped.state, aside, actors.lee, at(11))).toEqual(
      refusals.asideTooFew("Lee Park", "Budget review"),
    );
    expect(refused(stepped.state, aside, actors.sam, at(11))).toEqual(
      refusals.asideNotAsked("Sam Lee", "Budget review"),
    );
  });

  it("refuses to step aside where too few would be left for the rule (review B1)", () => {
    const aside = { command: "reassign", requirementId: "budget", claim: "aside" } as const;
    const tooFew = refusals.asideTooFew("Sam Lee", "Budget review");
    // Under "all", everyone asked must decide, so no one may step aside.
    expect(refused(pooled({ all: true }), aside, actors.sam)).toEqual(tooFew);
    // Under "at least 2" with two asked, one stepping aside leaves one of two needed.
    expect(refused(pooled({ atLeast: 2 }), aside, actors.sam)).toEqual(tooFew);
    // With three asked, one may step aside, leaving the two it needs; then no one more may.
    const three = caseWith({
      ...pooled({ atLeast: 2 }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "lee", "ana"] },
    });
    const once = ok(three, aside, actors.sam);
    expect(once.entry.detail.reassignment?.actor_ids?.slice().sort()).toEqual(["ana", "lee"]);
    expect(refused(once.state, aside, actors.lee, at(11))).toEqual(
      refusals.asideTooFew("Lee Park", "Budget review"),
    );
    // One who decided already does not count among those left.
    const decided = ok(three, decideOn("budget", "Approve"), actors.ana, at(11));
    expect(
      ok(decided.state, aside, actors.sam, at(12)).entry.detail.reassignment?.actor_ids,
    ).toEqual(["lee"]);
  });

  it("refuses to step aside when the one left is barred by separation of duties (review B1)", () => {
    const aside = { command: "reassign", requirementId: "budget", claim: "aside" } as const;
    const s = caseWith({
      ...pooled(),
      definition: withRequirement("budget", { distinctFrom: ["documents"] }),
      eligibility: { ...caseWith().eligibility, budget: ["sam", "ana"] },
    });
    expect(refused(s, aside, actors.sam)).toEqual(refusals.asideTooFew("Sam Lee", "Budget review"));
  });
});

describe("delegation", () => {
  // It holds through 9 May 2026, ending at the next midnight.
  const until = new Date("2026-05-10T00:00:00Z");
  /** Sam Lee, asked on Budget review, delegates reviews to Lee Park, who is not. */
  const delegated = (patch: Partial<Delegation> = {}, base = submitted()) =>
    caseWith({
      ...base,
      delegations: [
        { from: "sam", to: "lee", kinds: ["review"], startsAt: at(0), endsAt: until, ...patch },
      ],
    });
  const forSam = decideOn("budget", "Approve", { onBehalfOf: "sam" });
  const budget = (e: { requirements: { id: string }[] }) =>
    e.requirements.find((r) => r.id === "budget") as ReturnType<
      typeof evaluate
    >["requirements"][number];

  it("a delegate's decision counts as the delegator's", () => {
    const s = delegated();
    const offered = evaluate(s, now, actors.lee, "lee");
    expect(offered.actions.filter((x) => x.requirementId === "budget")).toEqual([
      {
        command: "decide",
        requirementId: "budget",
        outcomes: ["Approve", "Return"],
        authority: "delegation",
        onBehalfOf: "sam",
      },
    ]);
    expect(budget(offered).whyYouMayAct).toBe("Sam Lee delegated reviews to you until 9 May 2026.");
    // Lee Park is not asked on Budget review in their own right.
    expect(refused(s, decideOn("budget", "Approve"), actors.lee).code).toBe("not-eligible");
    const r = ok(s, forSam, actors.lee);
    expect(r.decision).toMatchObject({ actorId: "lee", deciderId: "sam", authority: "delegation" });
    expect(r.entry).toMatchObject({ authority: "delegation", onBehalfOf: "sam" });
    expect(status(r, "budget")).toBe("satisfied");
    expect(budget(r.after).satisfiedBy).toMatchObject([{ actorId: "lee", deciderId: "sam" }]);
    // The delegator keeps their own authority, and deciding for oneself is deciding.
    expect(
      evaluate(s, now, actors.sam).actions.some(
        (x) => x.command === "decide" && x.requirementId === "budget" && !x.onBehalfOf,
      ),
    ).toBe(true);
    const own = ok(s, decideOn("budget", "Approve", { onBehalfOf: "sam" }), actors.sam);
    expect(own.decision).toMatchObject({ deciderId: "sam", authority: "eligibility" });
    expect(own.entry.onBehalfOf).toBeUndefined();
  });

  it("a person holds one place on a requirement, for themselves or for another", () => {
    // Budget review asks Kim Chen, Sam Lee, and Lee Park; Sam Lee and Kim Chen delegate to Lee Park.
    const three = (satisfiedBy: Requirement["satisfiedBy"]) =>
      caseWith({
        ...submitted(),
        definition: withRequirement("budget", {
          satisfiedBy,
          assignment: { members: ["kim@example.org", "sam@example.org", "lee@example.org"] },
        }),
        eligibility: { ...submitted().eligibility, budget: ["kim", "sam", "lee"] },
        delegations: [
          { from: "sam", to: "lee", kinds: ["review"], startsAt: at(0), endsAt: until },
          { from: "kim", to: "lee", kinds: ["review"], startsAt: at(0), endsAt: until },
        ],
      });
    const forKim = decideOn("budget", "Approve", { onBehalfOf: "kim" });
    const leeTwice = refusals.alreadyDecided("Lee Park", "Budget review");
    // atLeast 2: Lee Park decides, then may not decide again for Sam Lee, nor is it offered.
    const own = ok(three({ atLeast: 2 }), decideOn("budget", "Approve"), actors.lee);
    expect(status(own, "budget")).toBe("open");
    expect(refused(own.state, forSam, actors.lee, at(11))).toEqual(leeTwice);
    expect(
      evaluate(own.state, at(11), actors.lee).actions.filter((x) => x.requirementId === "budget"),
    ).toEqual([]);
    // atLeast 2: Lee Park decides for Sam Lee, then may not for Kim Chen.
    const forOne = ok(three({ atLeast: 2 }), forSam, actors.lee);
    expect(refused(forOne.state, forKim, actors.lee, at(11))).toEqual(leeTwice);
    // all: Lee Park decides, then may not for Sam Lee.
    const all = ok(three({ all: true }), decideOn("budget", "Approve"), actors.lee);
    expect(refused(all.state, forSam, actors.lee, at(11))).toEqual(leeTwice);
    // Sam Lee decided himself, so no one may decide for him again.
    const sam = ok(three({ atLeast: 2 }), decideOn("budget", "Approve"), actors.sam);
    expect(refused(sam.state, forSam, actors.lee, at(11))).toEqual(
      refusals.alreadyDecided("Sam Lee", "Budget review"),
    );
    // Recorded twice by one person, the Decisions count once.
    const twice = caseWith({
      ...three({ atLeast: 2 }),
      decisions: [
        ...submitted().decisions,
        decision(5, "budget", "lee"),
        decision(6, "budget", "sam", { actorId: "lee", authority: "delegation" }),
      ],
      lastSequence: 6,
    });
    expect(budget(evaluate(twice, now)).status).toBe("open");
  });

  it("a delegate who decided for another is asked no more", () => {
    // Budget review needs two decisions and asks Kim Chen, Sam Lee, and Lee Park.
    const s = caseWith({
      ...delegated(),
      definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      eligibility: { ...submitted().eligibility, budget: ["kim", "sam", "lee"] },
    });
    const r = ok(s, forSam, actors.lee);
    const read = evaluate(r.state, at(11), actors.lee, "lee");
    expect(budget(read).waitingOn).toEqual(["kim"]);
    expect(read.waitingOnYou).toEqual(["legal"]);
    expect(read.headline).toBe(
      "Waiting on you for Legal review and on Kim Chen for Budget review.",
    );
    expect(asks(r.state, at(11), actors.lee).get("budget")?.ask).toBeNull();
    // The pool leaves out both people holding the place, so neither inbox shows it.
    expect(r.assignments.find((a) => a.requirementId === "budget")).toMatchObject({
      assigneeRole: "Finance",
      barredActorIds: ["lee", "sam"],
    });
  });

  it("reconfirms on the delegator's behalf", () => {
    const made = decision(5, "budget", "sam", {
      actorId: "lee",
      authority: "delegation",
      evidenceIds: [quote.id],
    });
    const s = delegated(
      {},
      caseWith({
        ...submitted(),
        evidence: [quote, justification, document(6, "documents", "doc-quote", "v2")],
        decisions: [...submitted().decisions, made],
        lastSequence: 6,
      }),
    );
    expect(evaluate(s, now, actors.lee).actions.find((x) => x.command === "reconfirm")).toEqual({
      command: "reconfirm",
      requirementId: "budget",
      decisionId: made.id,
      authority: "delegation",
      onBehalfOf: "sam",
    });
    const again = ok(
      s,
      {
        command: "reconfirm",
        decisionId: id("d"),
        reconfirmsDecisionId: made.id,
        onBehalfOf: "sam",
      },
      actors.lee,
    );
    expect(again.decision).toMatchObject({ deciderId: "sam", authority: "delegation" });
    expect(again.entry).toMatchObject({ authority: "delegation", onBehalfOf: "sam" });
    expect(status(again, "budget")).toBe("satisfied");
  });

  it("separation of duties bars a delegate who submitted", () => {
    // Kim Chen, asked on Approval, delegates approvals to Ana Ruiz, who submitted.
    const toAna = delegated({ from: "kim", to: "ana", kinds: ["approval"] }, reviewed());
    const forKim = decideOn("approval", "Approve", { onBehalfOf: "kim" });
    expect(refused(toAna, forKim, actors.ana)).toEqual(
      refusals.separationOfDuties("Ana Ruiz", "Quote", "Approval"),
    );
    expect(evaluate(toAna, now, actors.ana).actions.some((x) => x.onBehalfOf)).toBe(false);
    // Either Actor barred bars it: Ana Ruiz delegates approvals to Kim Chen.
    const toKim = delegated({ from: "ana", to: "kim", kinds: ["approval"] }, reviewed());
    expect(
      refused(toKim, decideOn("approval", "Approve", { onBehalfOf: "ana" }), actors.kim),
    ).toEqual(refusals.separationOfDuties("Ana Ruiz", "Quote", "Approval"));
    // A delegate who submitted on another's behalf is barred, and so is the Actor acted for.
    const open = caseWith({ evidence: [quote, justification], lastSequence: 3 });
    const submits = delegated({ from: "ana", to: "kim", kinds: ["submission"] }, open);
    const onBehalf = ok(
      submits,
      decideOn("documents", "Submit", { onBehalfOf: "ana" }),
      actors.kim,
    );
    expect(onBehalf.decision).toMatchObject({ actorId: "kim", deciderId: "ana" });
    expect(refused(onBehalf.state, decideOn("approval", "Approve"), actors.kim, at(11))).toEqual(
      refusals.separationOfDuties("Kim Chen", "Quote", "Approval"),
    );
    expect(refused(onBehalf.state, decideOn("approval", "Approve"), actors.ana, at(11)).code).toBe(
      "separation-of-duties",
    );
  });

  it("an expired or revoked delegation is refused", () => {
    const refusal = refusals.noDelegation("Lee Park", "Sam Lee", "Budget review");
    const cases = [
      delegated({ endsAt: at(10) }),
      delegated({ revokedAt: at(9) }),
      delegated({ startsAt: at(11) }),
      delegated({ kinds: ["approval"] }),
      delegated({ to: "ana" }),
    ];
    for (const s of cases) {
      expect(refused(s, forSam, actors.lee)).toEqual(refusal);
      expect(evaluate(s, now, actors.lee).actions.some((x) => x.onBehalfOf)).toBe(false);
    }
    // A revocation recorded later does not hold yet.
    ok(delegated({ revokedAt: at(11) }), forSam, actors.lee);
  });

  it("a delegation holds from its start until its end, for the delegator it names", () => {
    const held = (patch: Partial<Delegation>) =>
      ({ ...delegated().delegations?.[0], ...patch }) as Delegation;
    expect(delegationStanding(held({ startsAt: now }), now)).toBe("in_force");
    expect(delegationStanding(held({ revokedAt: now }), now)).toBe("revoked");
    expect(delegationStanding(held({ endsAt: now }), now)).toBe("ended");
    // A delegation from someone else does not cover the delegator named.
    const fromKim = caseWith({
      ...reviewed(),
      eligibility: { ...caseWith().eligibility, approval: ["kim", "ana", "sam"] },
      delegations: [held({ from: "kim", kinds: ["approval"] })],
    });
    expect(
      refused(fromKim, decideOn("approval", "Approve", { onBehalfOf: "sam" }), actors.lee).code,
    ).toBe("no-delegation");
  });

  it("a delegate reads the delegation they may act under, or their own reason when asked", () => {
    // Ana Ruiz, who submitted, and Kim Chen both delegate approvals to Lee Park: only Kim Chen's holds.
    const both = caseWith({
      ...reviewed(),
      delegations: [
        { from: "ana", to: "lee", kinds: ["approval"], startsAt: at(0), endsAt: until },
        { from: "kim", to: "lee", kinds: ["approval"], startsAt: at(0), endsAt: until },
      ],
    });
    const approval = evaluate(both, now, actors.lee, "lee").requirements.find(
      (r) => r.id === "approval",
    );
    expect(approval?.whyYouMayAct).toBe("Kim Chen delegated approvals to you until 9 May 2026.");
    const asked = delegated(
      {},
      caseWith({
        ...submitted(),
        eligibility: { ...caseWith().eligibility, legal: ["lee", "sam"] },
      }),
    );
    expect(
      evaluate(asked, now, actors.lee, "lee").requirements.find((r) => r.id === "legal")
        ?.whyYouMayAct,
    ).toBe("You hold the Legal role.");
  });

  it("an as-of read after the revocation shows the decision made under it", () => {
    const decided = ok(delegated(), forSam, actors.lee);
    const revoked = {
      ...decided.state,
      delegations: [{ ...decided.state.delegations?.[0], revokedAt: at(11) } as Delegation],
    };
    const later = evaluate(revoked, at(12), actors.lee, "lee");
    expect(budget(later).status).toBe("satisfied");
    expect(budget(later).satisfiedBy).toMatchObject([{ actorId: "lee", deciderId: "sam" }]);
    expect(budget(later).explanation).toBe("You chose Approve for Sam Lee on 1 May 2026.");
    expect(later.actions.some((x) => x.onBehalfOf)).toBe(false);
    // As of before the decision, the delegation held and Lee Park could decide.
    const before = evaluate(
      { ...revoked, decisions: revoked.decisions.slice(0, -1) },
      now,
      actors.lee,
    );
    expect(before.actions.some((x) => x.onBehalfOf === "sam")).toBe(true);
  });
});

describe("a command's contract", () => {
  it("lists the permission the engine rests each gated command on", () => {
    const declared = new Map<string, readonly string[]>(
      commandContracts.map((c) => [c.name, c.permissions]),
    );
    for (const [command, [permission] = []] of Object.entries(commandPermissions))
      expect(declared.get(command), command).toContain(permission);
  });

  it("lists requirement-removed on reconfirm: a decision on an addition the new version drops", () => {
    const security: Requirement = {
      id: "security",
      name: "Security review",
      kind: "review",
      discretionary: true,
      satisfiedBy: { any: true },
      assignment: { role: "Security" },
    };
    const s = caseWith({
      ...submitted(),
      definition: { ...purchaseRequest, requirements: [...purchaseRequest.requirements, security] },
      eligibility: { ...caseWith().eligibility, security: ["lee"] },
    });
    const added = ok(
      s,
      { command: "add-requirement", requirementId: "security", reason: "Vendor handles data." },
      actors.kim,
    );
    const decided = ok(added.state, decideOn("security", "Approve"), actors.lee, at(11));
    const migrated = ok(
      decided.state,
      { command: "migrate-case", definition: purchaseRequest },
      actors.kim,
      at(12),
    );
    const again: CommandInput = {
      command: "reconfirm",
      decisionId: id("d"),
      reconfirmsDecisionId: decided.decision?.id as string,
    };
    expect(refused(migrated.state, again, actors.lee, at(13)).code).toBe("requirement-removed");
  });

  it("records the authority a fact change, a re-evaluation, and a migration rest on", () => {
    const set = ok(caseWith(), { command: "set-fact", attribute: "amount", value: 10 }, actors.kim);
    const recheck = ok(
      caseWith(),
      { command: "reevaluate", facts: { amount: 10 }, changedAttributes: ["amount"] },
      actors.system,
    );
    const migrated = ok(
      caseWith(),
      {
        command: "migrate-case",
        definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      },
      actors.kim,
    );
    expect([set, recheck, migrated].map((r) => r.entry.authority)).toEqual([
      "project.write",
      "system",
      "route",
    ]);
  });
});

describe("a task an operation completes (wave 7)", () => {
  const task = {
    id: "access-code-needed-dana",
    name: "Set Dana Reyes's access code",
    kind: "acknowledgement" as const,
    satisfiedBy: { any: true as const },
    assignment: { members: ["ana@example.org"] },
    nudge: true,
    completedBy: { setAccessCode: "dana" },
  };
  const system: Actor = {
    id: "system",
    kind: "system",
    permissions: ["project.read", "project.route", "project.assignments.complete"],
  };
  const s = caseWith({ eligibility: { ...caseWith().eligibility, [task.id]: ["ana"] } });
  const raise: CommandInput = {
    command: "add-requirement",
    requirement: task,
    reason: "Dana Reyes's email waits for an access code.",
    references,
  };

  it("is OfRecord's to raise, offers no Outcome, and refuses every decision", () => {
    expect(refused(s, raise, actors.kim).code).toBe("not-permitted");
    const raised = ok(s, raise, system);
    const shown = requirement(evaluate(raised.state, now, actors.ana, "ana"), task.id);
    // No ask on this case is held for Dana's code, so the task no longer applies (subrecipient.test.ts
    // has it open while one is).
    expect(shown).toMatchObject({
      outcomes: [],
      completedBy: { setAccessCode: "dana" },
      status: "withdrawn",
    });
    expect(
      refused(
        raised.state,
        { command: "decide", requirementId: task.id, decisionId: id("d"), outcome: "Acknowledge" },
        actors.ana,
      ),
    ).toEqual(refusals.completedByOperation(task.name));
  });
});

describe("what refuses a command before its own check", () => {
  const reason = "No longer needed.";
  /** The commands that name a step, each by its own input. */
  const onStep = (requirementId: string): CommandInput[] => [
    { command: "reassign", requirementId, claim: "take" },
    { command: "override-veto", requirementId, reason },
    { command: "reassign", requirementId, actorIds: ["sam"] },
    {
      command: "remind",
      requirementId,
      asking: { actorIds: ["sam"], roles: [] },
      onlyYou: false,
      unreached: [],
      lastRemindedAt: null,
    },
    { command: "remove-requirement", requirementId, reason },
    { command: "reopen-requirement", requirementId, reason },
    { command: "waive-requirement", requirementId, reason },
  ];
  const overrider: Actor = {
    ...actors.kim,
    permissions: [...actors.kim.permissions, "project.override"],
  };
  /** A claim is the claimant's own, an override the overrider's, the rest the route manager's. */
  const by = (input: CommandInput) =>
    "claim" in input ? actors.lee : input.command === "override-veto" ? overrider : actors.kim;

  it("refuses every command but reopen-case once the case has ended", () => {
    const closed = ok(submitted(), { command: "close-case", reason }, actors.kim).state;
    const inputs: CommandInput[] = [
      ...onStep("budget"),
      {
        command: "add-evidence",
        evidenceId: id("e"),
        kind: "document",
        requirementId: "documents",
        documentId: "doc-quote",
        documentVersionId: "v2",
        documentCurrentVersionId: "v2",
        documentTypeSlug: "quote",
      },
      { command: "add-requirement", reason },
      { command: "close-case", reason },
      { command: "reconfirm", decisionId: id("d"), reconfirmsDecisionId: id("d") },
    ];
    for (const input of inputs)
      expect(refused(closed, input, by(input), at(11)), input.command).toEqual(
        refusals.ended("closed", now),
      );
  });

  it("refuses a command on a step removed from the case, and on one it never had", () => {
    const removed = ok(
      submitted(),
      { command: "remove-requirement", requirementId: "budget", reason },
      actors.kim,
    ).state;
    for (const input of onStep("budget"))
      expect(refused(removed, input, by(input), at(11)), input.command).toEqual(
        refusals.removedRequirement("Budget review", now),
      );
    for (const input of onStep("ghost").filter(
      (i) => ["reassign", "override-veto", "remind"].includes(i.command) && !("actorIds" in i),
    ))
      expect(refused(submitted(), input, by(input)), input.command).toEqual(
        refusals.unknownRequirement(),
      );
  });
});

describe("reconfirm, refused by who reconfirms", () => {
  /** Sam's Budget review decision, affected by a newer quote. */
  const affected = (patch: Partial<CaseState> = {}) => {
    const sam = decision(5, "budget", "sam", { evidenceIds: [quote.id] });
    const state = caseWith({
      ...submitted(),
      evidence: [quote, justification, document(6, "documents", "doc-quote", "v2")],
      decisions: [...submitted().decisions, sam],
      lastSequence: 6,
      ...patch,
    });
    return { state, sam };
  };
  const reconfirmFor = (decisionId: string, onBehalfOf?: string): CommandInput => ({
    command: "reconfirm",
    decisionId: id("d"),
    reconfirmsDecisionId: decisionId,
    ...(onBehalfOf ? { onBehalfOf } : {}),
  });
  const delegation = (patch: Partial<Delegation>): Delegation => ({
    from: "sam",
    to: "lee",
    kinds: ["review"],
    startsAt: at(0),
    endsAt: new Date("2026-05-10T00:00:00Z"),
    ...patch,
  });

  it("refuses a reconfirmation for another under no delegation in force", () => {
    const { state, sam } = affected({ delegations: [delegation({ endsAt: at(5) })] });
    expect(refused(state, reconfirmFor(sam.id, "sam"), actors.lee)).toEqual(
      refusals.noDelegation("Lee Park", "Sam Lee", "Budget review"),
    );
  });

  it("refuses a delegate the step keeps apart from the submitter", () => {
    const { state, sam } = affected({
      submitterId: "ana",
      delegations: [delegation({ to: "ana" })],
    });
    expect(refused(state, reconfirmFor(sam.id, "sam"), actors.ana)).toEqual(
      refusals.submitterBarred("Ana Ruiz", "Budget review"),
    );
  });

  it("refuses a reconfirmation on a step the case no longer has", () => {
    // Removed by command, Legal review keeps no spec, and a version without it leaves it unknown.
    const optional = caseWith({
      ...reviewed(),
      definition: withRequirement("legal", { enforcement: "standard" }),
    });
    const removed = ok(
      optional,
      { command: "remove-requirement", requirementId: "legal", reason: "Not needed." },
      actors.kim,
    );
    const migrated = ok(
      removed.state,
      { command: "migrate-case", definition: withoutLegal },
      actors.kim,
      at(11),
    );
    const lee = optional.decisions.find((d) => d.requirementId === "legal");
    expect(refused(migrated.state, reconfirmFor(lee?.id ?? ""), actors.lee, at(12))).toEqual(
      refusals.unknownRequirement(),
    );
  });

  it("refuses one who already holds a place on the step", () => {
    const { state, sam } = affected({
      definition: withRequirement("budget", { satisfiedBy: { atLeast: 2 } }),
      eligibility: { ...submitted().eligibility, budget: ["sam", "lee"] },
      delegations: [delegation({})],
    });
    const own = ok(state, decideOn("budget", "Approve"), actors.lee);
    expect(refused(own.state, reconfirmFor(sam.id, "sam"), actors.lee, at(11))).toEqual(
      refusals.alreadyDecided("Lee Park", "Budget review"),
    );
  });
});

/**
 * Last, after every fixture above has run (a file's tests run in order): the pairs drawn here are
 * exactly `engineProvenRefusals`, which the service's registry coverage counts as answered (quality
 * T:T1-d1, part 2). A pair listed and no longer drawn fails here, and a pair newly drawn is added
 * there.
 */
it("draws from each command exactly the refusals the engine is said to prove", () => {
  expect([...drawn].sort()).toEqual([...engineProvenRefusals].sort());
});
