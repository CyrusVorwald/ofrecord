import {
  type Actor,
  type CaseState,
  type CommandInput,
  definitionSentences,
  evaluate,
  type Fact,
  fileTarget,
  historySentence,
  noticeLead,
  run,
} from "@ofrecord/engine";
import { decide, okAt, upload } from "@ofrecord/engine/fixtures/state";
import { definitionNames, expectWritten } from "@ofrecord/engine/fixtures/writing";
import { describe, expect, it } from "vitest";
import {
  fact,
  people,
  singleAuditFollowUp,
  subawardMonitoring,
  subrecipientCase,
  subrecipientReferences,
} from "../testing/subrecipient.ts";

/**
 * The subrecipient monitoring templates on the engine, with no database
 * (docs/subrecipient-monitoring-plan.md, T3 and the acceptance rows A3, A6 to A10), and the
 * sentences it writes of them by the engine's writing rules; with a database, in
 * subrecipient.test.ts.
 */

const when = (day: string) => new Date(`${day}T10:00:00Z`);
const ok = okAt(when("2026-10-01"));
type Ran = ReturnType<typeof ok>;
const refusal = (state: CaseState, input: CommandInput, actor: Actor) => {
  const r = run(state, input, actor, when("2026-10-01"));
  return r.ok ? null : r.refusal.message;
};
/** Each command in turn, by whom, from `state`, on `day`. */
const chain = (state: CaseState, steps: [CommandInput, Actor][], day = "2026-10-01"): Ran => {
  let r: Ran | undefined;
  for (const [input, actor] of steps) r = ok(r?.state ?? state, input, actor, when(day));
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
const { rowan, ada, dana, avery } = people;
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
/** Reports `of` sent by Dana Reyes and accepted by the grants manager. */
const reported = (of: string): [CommandInput, Actor][] => [
  [upload(`${of}-reports`, "financial-report"), dana],
  [upload(`${of}-reports`, "performance-report"), dana],
  [decide(`${of}-reports`, "Submit"), dana],
  [decide(`${of}-review`, "Accept"), rowan],
];
/** Monitored and closed out, from an awarded subaward at low, once the final reports open. */
const closedOut = (state: CaseState) =>
  chain(
    state,
    [
      ...["q1", "q2", "q3", "q4", "final"].flatMap(reported),
      [decide("records-considered", "Acknowledge"), ada],
      [decide("closeout", "Approve"), ada],
    ],
    "2027-07-01",
  );
const requirementOf = (state: CaseState, id: string, day: string) =>
  evaluate(state, when(day), rowan, "rowan").requirements.find((r) => r.id === id);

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
    const waiver: Actor = { ...rowan, permissions: [...rowan.permissions, "project.waive"] };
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

  it("asks the subrecipient's people for each quarter's reports, then the grants manager for the review", () => {
    const start = awarded().state;
    expect(requirementOf(start, "q1-reports", "2026-10-01")).toMatchObject({
      status: "open",
      waitingOn: ["dana"],
      dueSentence:
        "It is due on 30 October 2026, 3 months and 29 days after Budget period start (1 July 2026).",
    });
    expect(requirementOf(start, "q1-review", "2026-10-01")?.status).toBe("blocked");
    // Each later quarter's reports are asked when the quarter ends, since they cover an ended quarter.
    expect(requirementOf(start, "q2-reports", "2026-10-01")).toMatchObject({
      status: "blocked",
      explanation: "Quarter 2 reports waits for 1 January 2027.",
    });
    expect(requirementOf(start, "q2-reports", "2027-01-01")?.status).toBe("open");
    expect(requirementOf(start, "final-reports", "2027-06-30")?.explanation).toBe(
      "Final reports waits for the Monitored milestone and 1 July 2027.",
    );
    const sent = chain(start, reported("q1").slice(0, 3));
    expect(requirementOf(sent.state, "q1-review", "2026-10-01")?.waitingOn).toEqual(["rowan"]);
    // Dana Reyes may not review her own reports.
    expect(refusal(sent.state, decide("q1-review", "Accept"), dana)).toBe(
      "Dana Reyes of Ferncliff Housing Alliance may not decide Quarter 1 review because they are not among the people asked.",
    );
  });

  it("a Return reopens the reports and asks the subrecipient's people again", () => {
    const sent = chain(awarded().state, reported("q1").slice(0, 3));
    const returned = ok(
      sent.state,
      decide("q1-review", "Return", { rationale: "The performance report covers July only." }),
      rowan,
    );
    expect([statusOf(returned, "q1-reports"), statusOf(returned, "q1-review")]).toEqual([
      "open",
      "blocked",
    ]);
    expect(requirementOf(returned.state, "q1-reports", "2026-10-02")?.waitingOn).toEqual(["dana"]);
  });

  describe("a Return's document ask stays missing until a new file answers it (A)", () => {
    const sent = () => chain(awarded().state, reported("q1").slice(0, 3));
    const asking = (asks: Extract<CommandInput, { command: "decide" }>["asks"]) =>
      ok(
        sent().state,
        decide("q1-review", "Return", {
          rationale: "The performance report covers July only.",
          ...(asks ? { asks } : {}),
        }),
        rowan,
      );
    const performance = [{ document: "performance-report" }];
    /** The rejected performance report's Document, which a new file becomes a Version of. */
    const docOf = (state: CaseState) =>
      state.evidence.find((e) => e.documentTypeSlug === "performance-report")?.documentId;

    it("refuses a Submit with no new file, which the old one cannot answer", () => {
      const returned = asking(performance);
      const q1 = requirementOf(returned.state, "q1-reports", "2026-10-02");
      expect(q1?.evidence.missing).toEqual([
        "A new performance report is missing, since the last one was sent back.",
      ]);
      expect(q1?.evidence.accepts).toEqual([
        expect.objectContaining({ slug: "performance-report", missing: true, returned: true }),
        expect.objectContaining({ slug: "financial-report", missing: false, returned: false }),
      ]);
      expect(refusal(returned.state, decide("q1-reports", "Submit"), dana)).toBe(
        "Quarter 1 reports is not ready for Submit. A new performance report is missing, since the last one was sent back.",
      );
    });

    it("takes the Submit once a new Version of the file is added after the Return", () => {
      const returned = asking(performance);
      const version = {
        ...upload("q1-reports", "performance-report"),
        documentId: docOf(returned.state) as string,
      };
      const resent = chain(returned.state, [
        [version, dana],
        [decide("q1-reports", "Submit"), dana],
      ]);
      expect(statusOf(resent, "q1-reports")).toBe("satisfied");
    });

    it("blocks nothing for a Return with no document ask, and only the type asked for", () => {
      const plain = asking(undefined);
      expect(refusal(plain.state, decide("q1-reports", "Submit"), dana)).toBeNull();
      const other = asking([{ other: true }]);
      expect(requirementOf(other.state, "q1-reports", "2026-10-02")?.evidence.missing).toEqual([]);
      // The financial report was not asked for again: only the asked type is missing.
      const returned = asking(performance);
      expect(
        requirementOf(returned.state, "q1-reports", "2026-10-02")?.evidence.accepts.filter(
          (t) => t.missing,
        ),
      ).toEqual([expect.objectContaining({ slug: "performance-report" })]);
    });
  });

  describe("only a file not toward the reports at the Return answers its ask (S1, S5)", () => {
    const missing = "A new performance report is missing, since the last one was sent back.";
    /** A Version of the performance report's one Document, its bytes named by `sha`. */
    const version = (
      id: string,
      sha: string,
      current = id,
    ): Extract<CommandInput, { command: "add-evidence" }> => ({
      ...upload("q1-reports", "performance-report", `e-${id}`),
      documentId: "doc-perf",
      documentVersionId: id,
      documentCurrentVersionId: current,
      fileSha256: sha,
    });
    const missingOf = (state: CaseState) =>
      requirementOf(state, "q1-reports", "2026-10-02")?.evidence.missing;
    /** Q1 sent with the performance report's V2 and returned for it. */
    const returned = (patch: Partial<CaseState> = {}) =>
      chain({ ...awarded().state, ...patch }, [
        [upload("q1-reports", "financial-report"), dana],
        [version("v2", "sha-v2"), dana],
        [decide("q1-reports", "Submit"), dana],
        [
          decide("q1-review", "Return", {
            rationale: "July only.",
            asks: [{ document: "performance-report" }],
          }),
          rowan,
        ],
      ]).state;

    it("is not answered by an older Version bound and then the returned one bound again", () => {
      const state = returned();
      // V1 is a file never toward the reports: binding it answers the ask, as a new file does.
      const older = chain(state, [[version("v1", "sha-v1", "v2"), dana]]).state;
      expect(missingOf(older)).toEqual([]);
      // Binding the returned V2 again over it leaves the ask unanswered, and Submit refused.
      const back = chain(older, [[{ ...version("v2", "sha-v2"), evidenceId: "e-v2-again" }, dana]]);
      expect(missingOf(back.state)).toEqual([missing]);
      expect(refusal(back.state, decide("q1-reports", "Submit"), dana)).toBe(
        `Quarter 1 reports is not ready for Submit. ${missing}`,
      );
    });

    it("is not answered by the same bytes uploaded again as a new Version", () => {
      const same = chain(returned(), [[version("v3", "sha-v2"), dana]]).state;
      expect(missingOf(same)).toEqual([missing]);
      const fresh = chain(returned(), [[version("v3", "sha-v3"), dana]]).state;
      expect(missingOf(fresh)).toEqual([]);
    });

    it("leaves an entry in another role alone", () => {
      const roled = subawardMonitoring.requirements.map((r) =>
        r.id === "q1-reports"
          ? {
              ...r,
              requires: {
                documents: [
                  { type: "financial-report" },
                  { type: "performance-report", role: "Signed" },
                ],
              },
            }
          : r,
      );
      const state = chain(
        awarded(subrecipientCase({ ...subawardMonitoring, requirements: roled }, low)).state,
        [
          [upload("q1-reports", "financial-report"), dana],
          [{ ...upload("q1-reports", "performance-report"), role: "Signed" }, dana],
          [decide("q1-reports", "Submit"), dana],
          [
            decide("q1-review", "Return", {
              rationale: "July only.",
              asks: [{ document: "performance-report" }],
            }),
            rowan,
          ],
        ],
      ).state;
      expect(missingOf(state)).toEqual([]);
    });

    it("is ruled by the last Return", () => {
      const first = returned();
      const answered = chain(first, [
        [version("v3", "sha-v3"), dana],
        [decide("q1-reports", "Submit"), dana],
        [
          decide("q1-review", "Return", {
            rationale: "The financial report too.",
            asks: [{ document: "financial-report" }],
          }),
          rowan,
        ],
      ]).state;
      // The second Return asks for the financial report alone.
      expect(missingOf(answered)).toEqual([
        "A new financial report is missing, since the last one was sent back.",
      ]);
    });
  });

  describe("an ask held for its access code waits on whoever sets it (O15)", () => {
    const asking = subawardMonitoring.requirements.map((r) =>
      r.id === "q1-reports" ? { ...r, requireAccessCode: true } : r,
    );
    const held = (patch: Partial<CaseState> = {}) =>
      awarded(
        subrecipientCase({ ...subawardMonitoring, requirements: asking }, low, {
          submitterId: "avery",
          ...patch,
        }),
      ).state;
    const read = (state: CaseState, reader: string) =>
      evaluate({ ...state, withoutCode: ["dana"] }, when("2026-10-02"), rowan, reader);

    it("names no one before a task asks someone, since only the service knows who may set it", () => {
      const e = read(held(), "avery");
      expect(e.headline).toBe(
        "Waiting on someone to set the access code Dana Reyes of Ferncliff Housing Alliance needs for Quarter 1 reports.",
      );
      expect(e.requirements.find((r) => r.id === "q1-reports")?.explanation).toContain(
        "Waiting on someone to set the access code Dana Reyes of Ferncliff Housing Alliance needs.",
      );
      // Once her code is set she is asked, as before.
      expect(evaluate(held(), when("2026-10-02"), rowan, "avery").headline).toContain(
        "Waiting on Dana Reyes",
      );
    });

    const task = {
      id: "access-code-needed-dana",
      name: "Set Dana Reyes's access code",
      kind: "acknowledgement" as const,
      satisfiedBy: { any: true as const },
      assignment: { members: ["rowan@example.org"] },
      nudge: true,
      completedBy: { setAccessCode: "dana" },
      outcomes: [{ name: "Code set", effect: "satisfies" as const }],
    };
    const system: Actor = {
      id: "system",
      kind: "system",
      permissions: [
        "project.read",
        "project.route",
        "project.waive",
        "project.assignments.complete",
      ],
    };
    /** The task raised by the System on `base`, asking Rowan Reviewer. */
    const raise = (base: CaseState) =>
      ok(
        { ...base, eligibility: { ...base.eligibility, [task.id]: ["rowan"] } },
        {
          command: "add-requirement",
          requirement: task,
          reason: "Held.",
          references: { ...subrecipientReferences, members: ["rowan@example.org"] },
        },
        system,
      ).state;
    const taskOf = (state: CaseState) => requirementOf(state, task.id, "2026-10-02");

    it("names the task's people and says the task through the ask it holds", () => {
      const raised = raise(held());
      expect(read(raised, "rowan").headline).toBe(
        "Waiting on you to set the access code Dana Reyes of Ferncliff Housing Alliance needs for Quarter 1 reports.",
      );
      // No one decides it, whatever the pools say (S3).
      expect(
        read(raised, "rowan").requirements.find((r) => r.id === task.id)?.whoDecides ?? null,
      ).toBeNull();
      expect(read(raised, "ada").headline).toBe(
        "Waiting on Rowan Reviewer to set the access code Dana Reyes of Ferncliff Housing Alliance needs for Quarter 1 reports.",
      );
    });

    it("is waived, removed or decided by no one but the System, which records it done (S2, N4)", () => {
      const raised = raise(held());
      const member = {
        ...rowan,
        permissions: [...rowan.permissions, "project.waive" as const, "project.route" as const],
      };
      const done = `${task.name} is done by setting the access code.`;
      for (const input of [
        { command: "waive-requirement", requirementId: task.id, reason: "Set it by phone." },
        { command: "remove-requirement", requirementId: task.id, reason: "Not needed." },
        decide(task.id, "Code set"),
      ] as CommandInput[])
        expect(refusal(raised, input, member)).toBe(done);
      const completed = ok(
        raised,
        decide(task.id, "Code set", { rationale: "The access code was set, so the email went." }),
        system,
      ).state;
      expect(taskOf(completed)?.status).toBe("satisfied");
    });

    it("no longer applies once no ask is held for the code: answered, waived, or not asking for one (S2)", () => {
      const raised = raise(held());
      expect(taskOf(raised)?.status).toBe("open");
      const sent = chain(raised, reported("q1").slice(0, 3));
      expect(taskOf(sent.state)?.status).toBe("withdrawn");
      const waived = ok(
        raised,
        { command: "waive-requirement", requirementId: "q1-reports", reason: "Sent by post." },
        { ...ada, permissions: [...ada.permissions, "project.waive"] },
      ).state;
      expect(taskOf(waived)?.status).toBe("withdrawn");
      const unasked = raise(
        awarded(subrecipientCase(subawardMonitoring, low, { submitterId: "avery" })).state,
      );
      expect(taskOf(unasked)?.status).toBe("withdrawn");
    });
  });

  it("a Party with no one invited waits on no one and says so, and the escalation asks the grants manager", () => {
    const nobody = awarded(subaward({ party: "marrow" })).state;
    const before = evaluate(nobody, when("2026-10-02"), rowan, "rowan");
    expect(before.headline).toBe("No one at Marrow Hill Senior Services is invited.");
    expect(before.requirements.find((r) => r.id === "q1-reports")).toMatchObject({
      waitingOn: [],
      noOneInvited: {
        partyRecordId: "marrow",
        sentence: "No one at Marrow Hill Senior Services is invited.",
      },
    });
    // Due on 30 October 2026, escalated 14 days after: the grants manager is asked, and the case still says why.
    expect(requirementOf(nobody, "q1-reports", "2026-11-13")?.waitingOn).toEqual([]);
    const escalated = requirementOf(nobody, "q1-reports", "2026-11-15");
    expect(escalated?.waitingOn).toEqual(["rowan"]);
    expect(escalated?.explanation).toContain(
      "Waiting on you. No one at Marrow Hill Senior Services is invited.",
    );
    expect(escalated?.noOneInvited?.partyRecordId).toBe("marrow");
  });

  it("a grants manager imposes a specific condition, which stays open until verified, and the subrecipient cannot", () => {
    const add: CommandInput = {
      command: "add-requirement",
      requirementId: "specific-conditions",
      reason: "Late reports.",
    };
    const start = awarded().state;
    expect(refusal(start, add, dana)).toBe(
      "Dana Reyes of Ferncliff Housing Alliance does not have permission to add Specific conditions.",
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
    // The condition asks the subrecipient's people, as its reports do.
    expect(requirementOf(imposed.state, provide, "2026-10-02")?.waitingOn).toEqual(["dana"]);
    const done = closedOut(imposed.state);
    expect(milestone(done, "closed-out")?.blockedBy).toEqual([verify]);
    expect(done.ended).toBeUndefined();
    const verified = chain(done.state, [
      [upload(provide, "financial-report"), dana],
      [decide(provide, "Submit"), dana],
      [decide(verify, "Accept"), rowan],
    ]);
    expect(verified.ended).toMatchObject({ state: "approved" });
  });

  it("withhold payments blocks closed out until the finance director verifies the corrective action, and terminate still closes out", () => {
    const review = (outcome: string, more: Parameters<typeof decide>[2] = {}) =>
      chain(awarded().state, [
        [{ command: "add-requirement", requirementId: "enforcement", reason: "Match." }, ada],
        [decide("enforcement", outcome, more), ada],
      ]);
    const held = review("Withhold payments", { conditionText: "Restore the match documentation" });
    const provide = "enforcement-condition-1-provide";
    const verify = "enforcement-condition-1-verify";
    const done = closedOut(held.state);
    expect(milestone(done, "closed-out")?.blockedBy).toEqual([verify]);
    // The subrecipient's person provides it from their page with a file of any type the subaward asks for.
    expect(fileTarget(done.state, provide, "financial-report", dana)).toEqual({});
    expect(fileTarget(done.state, provide, "single-audit-reporting-package", dana)).toMatchObject({
      code: "type-not-needed",
    });
    const seen = evaluate(done.state, when("2026-10-01"), dana, "dana");
    expect(seen.actions.filter((a) => a.command === "add-evidence")).toEqual([
      { command: "add-evidence", requirementId: provide },
    ]);
    expect(
      seen.requirements
        .find((r) => r.id === provide)
        ?.evidence.accepts.map((t) => [t.name, t.missing]),
    ).toEqual(
      [
        "Desk review checklist",
        "Financial report",
        "Notice of specific conditions",
        "Notice to the Federal agency",
        "Performance report",
        "Risk assessment memo",
        "SAM.gov exclusion record",
        "Site visit report",
        "Subaward agreement",
      ].map((name) => [name, true]),
    );
    const provided = chain(done.state, [
      [upload(provide, "financial-report"), dana],
      [decide(provide, "Submit"), dana],
    ]);
    // Only the finance director verifies it.
    expect(refusal(provided.state, decide(verify, "Accept"), rowan)).toBe(
      "Rowan Reviewer may not decide Confirm the condition was met: Restore the match documentation because they are not among the people asked.",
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
      "It was due on 1 April 2027, 9 months after Budget period start (1 July 2026).",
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
        requirement_id: "audit-review",
        due_at: "2026-08-21T00:00:00.000Z",
        due_on: "2026-08-20",
        was: { due_at: "2026-08-16T00:00:00.000Z", due_on: "2026-08-15" },
      },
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
      [upload(provide, "single-audit-reporting-package"), dana],
      [decide(provide, "Submit"), dana],
      [decide(verify, "Accept"), rowan],
    ]);
    expect(verified.ended).toMatchObject({ state: "approved" });
  });

  it("a year that needs no single audit is resolved once its exemption is confirmed", () => {
    const year = auditYear({ federal_expenditures: 400000 });
    // No rule matched, so every input of the table says why it applies.
    expect(evaluate(year, when("2026-01-02")).requirements[1]?.whyRequired).toBe(
      "Audit exemption confirmed applies when Audit required is no and Entity type is not set to for-profit, under 2 CFR 200.501, 2 CFR 200.332(g), and Subrecipient monitoring procedures. Entity type is nonprofit, Federal expenditures is 400,000, and Fiscal year end is 31 December 2025. No rule of Audit required matched, so it is no.",
    );
    expect(ok(year, decide("exemption", "Accept"), rowan).ended).toMatchObject({
      state: "approved",
    });
  });
});

describe("how the engine writes the subrecipient templates", () => {
  it("writes the sentences of the subrecipient monitoring templates by the rules", () => {
    const refs = subrecipientReferences;
    const day = (d: string) => new Date(`${d}T10:00:00Z`);
    const { rowan, ada } = people;
    const step = (state: CaseState, input: Parameters<typeof run>[1], who: Actor, d: string) => {
      const r = run(state, input, who, day(d));
      if (!r.ok) throw new Error(r.refusal.message);
      return r;
    };
    const of = (s: CaseState, id: string, d: string) =>
      evaluate(s, day(d)).requirements.find((r) => r.id === id);
    // A nonprofit's fiscal year to 31 December 2025, its audit accepted 15 May 2026, later corrected to 20 May.
    let audit = subrecipientCase(singleAuditFollowUp, {
      entity_type: "nonprofit",
      fiscal_year_end: "2025-12-31",
      federal_expenditures: 2900000,
      audit_accepted: null,
      findings_on_subaward: null,
    });
    const steps: [Parameters<typeof run>[1], Actor][] = [
      [upload("audit-obtained", "single-audit-reporting-package"), rowan],
      [decide("audit-obtained", "Accept"), rowan],
      [fact("findings_on_subaward", "yes"), rowan],
      [decide("audit-review", "Accept"), rowan],
    ];
    const opened = step(audit, ...(steps[0] as [Parameters<typeof run>[1], Actor]), "2026-01-02");
    const pending = of(opened.state, "audit-obtained", "2026-01-02")?.dueSentence;
    for (const [input, who] of steps) audit = step(audit, input, who, "2026-05-01").state;
    const unset = of(audit, "management-decision", "2026-05-02")?.dueSentence;
    audit = step(audit, fact("audit_accepted", "2026-05-15"), rowan, "2026-05-16").state;
    const moved = step(audit, fact("audit_accepted", "2026-05-20"), rowan, "2026-05-21");
    const due = [
      of(moved.state, "management-decision", "2026-06-01")?.dueSentence,
      of(moved.state, "management-decision", "2026-11-25")?.dueSentence,
    ];
    const sustained = step(
      step(
        moved.state,
        upload("management-decision", "management-decision-letter"),
        ada,
        "2026-11-02",
      ).state,
      decide("management-decision", "Sustain with corrective action", {
        conditionText: "Carry out the corrective action for finding 2026-002",
      }),
      ada,
      "2026-11-03",
    );
    const rechecked = historySentence(
      {
        command: moved.entry.command,
        process_version_id: "pv1",
        requirement_id: null,
        decision_id: null,
        attribute_value_id: null,
        actor_id: "rowan",
        authority: moved.entry.authority,
        on_behalf_of_actor_id: null,
        channel: "web",
        reason: null,
        milestones_before: [],
        milestones_after: [],
        open_requirements_after: [],
        milestone_names_after: [],
        evidence_ids: [],
        detail: moved.entry.detail,
      },
      {
        ...sustained.state.names,
        requirements: {
          "audit-review": "Audit review",
          "management-decision": "Management decision",
        },
        milestones: {},
        outcomes: {},
        evidence: {},
        values: {},
        processVersions: {},
      },
    );
    // A subaward whose repeat finding makes it high, awarded, with payments withheld on 2 February 2027.
    let subaward = subrecipientCase(subawardMonitoring, {
      level_set: null,
      latest_audit: "clean",
      repeat_finding: "yes",
      fraud_indicators: "no",
      open_corrective_action: "no",
      prior_experience: "same",
      new_personnel_or_systems: "no",
      federal_monitoring: "none known",
      budget_period_start: "2026-07-01",
    });
    const site = of(subaward, "site-visit", "2026-07-02")?.whyRequired;
    const strict = run(
      subaward,
      { command: "waive-requirement", requirementId: "exclusion", reason: "Known." },
      { ...rowan, permissions: [...rowan.permissions, "project.waive"] },
      day("2026-07-02"),
    );
    subaward = step(
      subaward,
      { command: "add-requirement", requirementId: "enforcement", reason: "Match." },
      ada,
      "2027-02-01",
    ).state;
    const withheld = step(
      subaward,
      decide("enforcement", "Withhold payments", {
        conditionText: "Restore the match documentation",
      }),
      ada,
      "2027-02-02",
    );
    const definitions = [singleAuditFollowUp, subawardMonitoring].flatMap((d) => {
      const s = definitionSentences(d, refs);
      return [s.requirements, s.stages, s.milestones, s.tables ?? {}].flatMap(Object.values);
    });
    const sentences = [
      definitionSentences(singleAuditFollowUp, refs).requirements["management-decision"] as string,
      definitionSentences(singleAuditFollowUp, refs).requirements["audit-obtained"] as string,
      pending as string,
      unset as string,
      ...(due as string[]),
      rechecked,
      sustained.after.conditions?.[0]?.sentence as string,
      withheld.after.conditions?.[0]?.sentence as string,
      site as string,
      strict.ok ? "" : strict.refusal.message,
      ...noticeLead("assigned", {
        requirement: "Single audit obtained",
        caseNumber: 4,
        escalated: true,
      }),
    ];
    expect(sentences).toEqual([
      "Management decision: an approval by anyone with the Finance director role, after Audit review, when Audit required is yes and Findings on our subaward is not set to no, asking for the management decision letter, under 2 CFR 200.521 and 2 CFR 200.332(e), by someone other than whoever submitted the case, due 6 months after Audit accepted, mandatory.",
      "Single audit obtained: a review by anyone with the Grants manager role, when Audit required is yes, asking for the single audit reporting package, under 2 CFR 200.512(a), 2 CFR 200.512(b), 2 CFR 200.332(g), and Subrecipient monitoring procedures, by someone other than whoever submitted the case, due 9 months after Fiscal year end, from month end to month end, or the next business day, escalated to anyone with the Finance director role 30 days after it is overdue, mandatory.",
      "It is due on 30 September 2026, 9 months after Fiscal year end (31 December 2025), or the next business day.",
      "It has no deadline until Audit accepted is set.",
      "It is due on 20 November 2026, 6 months after Audit accepted (20 May 2026).",
      "It was due on 20 November 2026, 6 months after Audit accepted (20 May 2026).",
      "Rowan Reviewer changed the case details. Audit review is now due on 20 August 2026, not 15 August 2026. Management decision is now due on 20 November 2026, not 15 November 2026.",
      "Ada Approver set a condition on Management decision on 3 November 2026: Carry out the corrective action for finding 2026-002. It blocks the end of the case until it is met.",
      "Ada Approver set a condition on Enforcement review on 2 February 2027: Restore the match documentation. It blocks the end of the case until it is met.",
      "Site visit applies when Monitoring level is high, under 2 CFR 200.332(f), Subrecipient monitoring procedures, and 2 CFR 200.332(c). Repeat finding is yes. Monitoring level is high: rule 5 matched. A repeat finding shows corrective action did not hold.",
      "Exclusion check is strict and cannot be waived.",
      "Single audit obtained is overdue and was escalated to you.",
    ]);
    expectWritten(
      [...sentences, ...definitions],
      [
        ...definitionNames(singleAuditFollowUp),
        ...definitionNames(subawardMonitoring),
        ...refs.attributes.map((a) => a.name),
        ...refs.policies.map((p) => p.name),
        ...refs.documentTypes.map((t) => t.name),
        "Monitoring level",
        "Audit required",
        "Ada Approver",
        "Carry out the corrective action for finding 2026-002",
        "Restore the match documentation",
      ],
    );
  });
});
