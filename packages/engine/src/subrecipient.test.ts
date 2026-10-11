import { describe, expect, it } from "vitest";
import { type CommandInput, run } from "./commands/run.ts";
import { evaluate } from "./evaluate/index.ts";
import {
  decide,
  fact,
  people,
  singleAuditFollowUp,
  subawardMonitoring,
  subrecipientCase,
  upload,
} from "./fixtures/subrecipient.ts";
import type { Actor, CaseState, Fact } from "./state.ts";

/**
 * The subrecipient monitoring templates on the engine (docs/subrecipient-monitoring-plan.md, T3 and
 * the acceptance rows A3, A6 to A10). Their sentences are in writing.test.ts.
 */

const when = (day: string) => new Date(`${day}T10:00:00Z`);
type Ran = Extract<ReturnType<typeof run>, { ok: true }>;
function ok(state: CaseState, input: CommandInput, actor: Actor, at = when("2026-10-01")): Ran {
  const r = run(state, input, actor, at);
  if (!r.ok) throw new Error(`refused: ${r.refusal.message}`);
  return r;
}
const refusal = (state: CaseState, input: CommandInput, actor: Actor) => {
  const r = run(state, input, actor, when("2026-10-01"));
  return r.ok ? null : r.refusal.message;
};
/** Each command in turn, by whom, from `state`. */
const chain = (state: CaseState, steps: [CommandInput, Actor][]): Ran => {
  let r: Ran | undefined;
  for (const [input, actor] of steps) r = ok(r?.state ?? state, input, actor);
  return r as Ran;
};
const statusOf = (r: Ran, id: string) => r.after.requirements.find((x) => x.id === id)?.status;
const milestone = (r: Ran, id: string) => r.after.milestones.find((m) => m.id === id);

/** A subaward whose risk factors give low, with a budget period from 1 July 2026. */
const low: Record<string, Fact> = {
  level_set: null,
  latest_audit: "clean",
  repeat_finding: "no",
  fraud_indicators: "no",
  open_corrective_action: "no",
  prior_experience: "same",
  new_personnel_or_systems: "no",
  federal_monitoring: "none known",
  budget_period_start: "2026-07-01",
  period_of_performance_end: "2027-06-30",
};
const subaward = (facts: Record<string, Fact> = {}) =>
  subrecipientCase(subawardMonitoring, { ...low, ...facts });
const { rowan, ada, riley, avery } = people;
/** Awarded: the five before award decided. */
const awarded = (state = subaward()) =>
  chain(state, [
    [decide("determination", "Subaward"), rowan],
    [upload("exclusion", "sam-exclusion-record"), rowan],
    [decide("exclusion", "Not excluded"), rowan],
    [upload("risk", "risk-assessment-memo"), rowan],
    [decide("risk", "Accept"), rowan],
    [upload("agreement", "subaward-agreement"), rowan],
    [decide("agreement", "Submit"), rowan],
    [decide("agreement-approval", "Approve"), ada],
  ]);
/** Monitored and closed out, from an awarded subaward at low. */
const closedOut = (state: CaseState) =>
  chain(state, [
    ...[1, 2, 3, 4].flatMap((q): [CommandInput, Actor][] => [
      [upload(`q${q}-reports`, "financial-report"), rowan],
      [upload(`q${q}-reports`, "performance-report"), rowan],
      [decide(`q${q}-reports`, "Accept"), rowan],
    ]),
    [decide("final-reports", "Accept"), rowan],
    [decide("records-considered", "Acknowledge"), ada],
    [decide("closeout", "Approve"), ada],
  ]);

describe("subaward monitoring", () => {
  it("a material weakness makes site visit apply, naming rule 4", () => {
    const visit = (facts: Record<string, Fact>) =>
      evaluate(subaward(facts), when("2026-07-02")).requirements.find((r) => r.id === "site-visit");
    expect(visit({})?.status).toBe("not_applicable");
    expect(visit({ latest_audit: "material weakness" })?.whyRequired).toBe(
      "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Latest audit is material weakness. Monitoring level is high: rule 4 matched. A material weakness or an overdue single audit calls for close monitoring.",
    );
    // Not applying, it names every factor, not the one that set another level.
    expect(visit({ prior_experience: "none" })?.whyRequired).toBe(
      "Site visit does not apply because Level set by reviewer is not set, Latest audit is clean, Repeat finding is no, Fraud indicators is no, Open corrective action is no, Prior experience is none, New personnel or systems is no, and Federal monitoring is none known. It applies only when Monitoring level is high. Monitoring level is moderate: rule 9 matched. No experience with the same or similar subawards calls for a desk review.",
    );
    // The reviewer's level comes first, so it overrides a factor that would raise it.
    expect(visit({ latest_audit: "material weakness", level_set: "low" })?.status).toBe(
      "not_applicable",
    );
  });

  it("an excluded party ends the case as rejected and exclusion cannot be waived", () => {
    const waiver = { ...rowan, permissions: [...rowan.permissions, "project.waive"] };
    const waive: CommandInput = {
      command: "waive-requirement",
      requirementId: "exclusion",
      reason: "Known to us.",
    };
    const determined = ok(subaward(), decide("determination", "Subaward"), rowan);
    expect(refusal(determined.state, waive, waiver)).toBe(
      "Exclusion check is strict and cannot be waived.",
    );
    const excluded = chain(determined.state, [
      [upload("exclusion", "sam-exclusion-record"), rowan],
      [decide("exclusion", "Excluded", { rationale: "Debarred in SAM.gov." }), rowan],
    ]);
    expect(excluded.ended).toMatchObject({ state: "rejected" });
  });

  it("a grants manager imposes a specific condition, which stays open until verified, and a requester cannot", () => {
    const add: CommandInput = {
      command: "add-requirement",
      requirementId: "specific-conditions",
      reason: "Late reports.",
    };
    const start = awarded().state;
    expect(refusal(start, add, riley)).toBe(
      "Riley Requester does not have permission to add Specific conditions.",
    );
    const imposed = chain(start, [
      [add, rowan],
      [upload("specific-conditions", "notice-of-specific-conditions"), rowan],
      [upload("specific-conditions", "notice-to-federal-agency"), rowan],
      [decide("specific-conditions", "Impose", { conditionText: "Send monthly reports" }), rowan],
    ]);
    const provide = "specific-conditions-condition-1-provide";
    const verify = "specific-conditions-condition-1-verify";
    expect([statusOf(imposed, provide), statusOf(imposed, verify)]).toEqual(["open", "blocked"]);
    const done = closedOut(imposed.state);
    expect(milestone(done, "closed-out")?.blockedBy).toEqual([verify]);
    expect(done.ended).toBeUndefined();
    const verified = chain(done.state, [
      [upload(provide, "financial-report"), riley],
      [decide(provide, "Submit"), riley],
      [decide(verify, "Accept"), rowan],
    ]);
    expect(verified.ended).toMatchObject({ state: "approved" });
  });

  it("withhold payments blocks closed out until the finance director verifies the corrective action, and terminate still closes out", () => {
    const review = (outcome: string, more: object = {}) =>
      chain(awarded().state, [
        [{ command: "add-requirement", requirementId: "enforcement", reason: "Match." }, ada],
        [decide("enforcement", outcome, more), ada],
      ]);
    const held = review("Withhold payments", { conditionText: "Restore the match documentation" });
    const provide = "enforcement-condition-1-provide";
    const verify = "enforcement-condition-1-verify";
    const done = closedOut(held.state);
    expect(milestone(done, "closed-out")?.blockedBy).toEqual([verify]);
    const provided = chain(done.state, [
      [upload(provide, "financial-report"), riley],
      [decide(provide, "Submit"), riley],
    ]);
    // Only the finance director verifies it.
    expect(refusal(provided.state, decide(verify, "Accept"), rowan)).toBe(
      "Rowan Reviewer may not decide Restore the match documentation (verification) because they are not among the people asked.",
    );
    expect(ok(provided.state, decide(verify, "Accept"), ada).ended).toMatchObject({
      state: "approved",
    });
    // Termination satisfies the review and leaves closeout to run.
    const terminated = review("Terminate", { rationale: "Repeated noncompliance." });
    expect(statusOf(terminated, "enforcement")).toBe("satisfied");
    expect(closedOut(terminated.state).ended).toMatchObject({ state: "approved" });
  });

  it("the site visit is asked of the program officer and escalates 14 days after it is overdue", () => {
    const high = awarded(subaward({ repeat_finding: "yes" })).state;
    const visit = (day: string) =>
      evaluate(high, when(day), avery, "ada").requirements.find((r) => r.id === "site-visit");
    expect(visit("2027-04-02")?.dueSentence).toBe(
      "It was due on 1 April 2027, 9 months after Budget period start.",
    );
    expect(visit("2027-04-15")?.waitingOn).toEqual(["avery"]);
    expect(visit("2027-04-16")?.waitingOn).toEqual(["avery", "ada"]);
  });
});

/** An audit year: a nonprofit's fiscal year to 31 December 2025, with 2,900,000 expended. */
const year: Record<string, Fact> = {
  entity_type: "nonprofit",
  fiscal_year_end: "2025-12-31",
  federal_expenditures: 2900000,
  assistance_listings: "93.568",
  audit_accepted: null,
  findings_on_subaward: null,
};
const auditYear = (facts: Record<string, Fact> = {}) =>
  subrecipientCase(singleAuditFollowUp, { ...year, ...facts });
/** What applies to a year with a single audit while Findings on our subaward is not set. */
const audited = ["audit-obtained", "audit-review", "management-decision", "records-adjusted"];
const applying = (facts: Record<string, Fact>) =>
  evaluate(auditYear(facts), when("2026-01-02"))
    .requirements.filter((r) => r.status !== "not_applicable")
    .map((r) => r.id);

describe("single audit follow-up", () => {
  it("a for-profit is asked for no single audit, and a fiscal year ending before 30 September 2025 uses 750,000", () => {
    expect(applying({})).toEqual(audited);
    expect(applying({ entity_type: "for-profit" })).toEqual(["for-profit-terms"]);
    expect(applying({ federal_expenditures: 900000 })).toEqual(["exemption"]);
    expect(applying({ federal_expenditures: 900000, fiscal_year_end: "2025-06-30" })).toEqual(
      audited,
    );
    expect(applying({ federal_expenditures: 700000, fiscal_year_end: "2025-06-30" })).toEqual([
      "exemption",
    ]);
    expect(applying({ federal_expenditures: 900000, fiscal_year_end: "2025-09-29" })).toEqual(
      audited,
    );
    expect(applying({ federal_expenditures: 900000, fiscal_year_end: "2025-09-30" })).toEqual([
      "exemption",
    ]);
    // Until the expenditures are known, the single audit is asked for and its clock runs.
    expect(applying({ federal_expenditures: null })).toEqual(audited);
  });

  /** Audit review decided with findings on the subaward, and Audit accepted on 15 May 2026. */
  const reviewed = () =>
    chain(auditYear(), [
      [upload("audit-obtained", "single-audit-reporting-package"), rowan],
      [decide("audit-obtained", "Accept"), rowan],
      [fact("audit_accepted", "2026-05-15"), rowan],
      [fact("findings_on_subaward", "yes"), rowan],
      [decide("audit-review", "Accept"), rowan],
    ]);

  it("a year whose findings are not yet judged is reviewed, not resolved, until Findings on our subaward is no", () => {
    const decided = chain(auditYear(), [
      [upload("audit-obtained", "single-audit-reporting-package"), rowan],
      [decide("audit-obtained", "Accept"), rowan],
      [decide("audit-review", "Accept"), rowan],
    ]);
    expect([milestone(decided, "reviewed")?.reached, decided.ended]).toEqual([true, undefined]);
    expect(ok(decided.state, fact("findings_on_subaward", "no"), rowan).ended).toMatchObject({
      state: "approved",
    });
  });

  it("a fact deadline on Audit accepted moves when it is corrected", () => {
    const due = (r: Ran) => r.after.requirements.find((x) => x.id === "management-decision");
    const before = reviewed();
    expect(due(before)?.dueOn).toBe("2026-11-15");
    const corrected = ok(before.state, fact("audit_accepted", "2026-05-20"), rowan);
    expect(due(corrected)?.dueOn).toBe("2026-11-20");
    expect(corrected.entry.detail.deadlines).toEqual([
      {
        requirement_id: "management-decision",
        due_at: "2026-11-21T00:00:00.000Z",
        due_on: "2026-11-20",
        was: { due_at: "2026-11-16T00:00:00.000Z", due_on: "2026-11-15" },
      },
    ]);
  });

  it("sustain with corrective action blocks resolved until verified", () => {
    const sustained = chain(reviewed().state, [
      [upload("management-decision", "management-decision-letter"), ada],
      [
        decide("management-decision", "Sustain with corrective action", {
          conditionText: "Carry out the corrective action for finding 2026-002",
        }),
        ada,
      ],
      [decide("records-adjusted", "Acknowledge"), ada],
    ]);
    const provide = "management-decision-condition-1-provide";
    const verify = "management-decision-condition-1-verify";
    expect(milestone(sustained, "resolved")?.blockedBy).toEqual([verify]);
    expect(sustained.ended).toBeUndefined();
    const verified = chain(sustained.state, [
      [upload(provide, "single-audit-reporting-package"), riley],
      [decide(provide, "Submit"), riley],
      [decide(verify, "Accept"), rowan],
    ]);
    expect(verified.ended).toMatchObject({ state: "approved" });
  });

  it("a year that needs no single audit is resolved once its exemption is confirmed", () => {
    const year = auditYear({ federal_expenditures: 400000 });
    // No rule matched, so every input of the table says why it applies.
    expect(evaluate(year, when("2026-01-02")).requirements[1]?.whyRequired).toBe(
      "Audit exemption confirmed applies when Audit required is no and Entity type is not for-profit, under 2 CFR 200.501, 2 CFR 200.332(g), and Subrecipient monitoring procedures. Entity type is nonprofit, Federal expenditures is 400,000, and Fiscal year end is 31 December 2025. No rule of Audit required matched, so it is no.",
    );
    expect(ok(year, decide("exemption", "Accept"), rowan).ended).toMatchObject({
      state: "approved",
    });
  });
});
