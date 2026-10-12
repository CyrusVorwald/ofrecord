import type { ConditionSpec, Outcome, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import type { CommandInput } from "../commands/run.ts";
import type { Actor, CaseState, Fact, Names, PolicyVersion, References } from "../state.ts";

/**
 * The service's Subaward monitoring and Single audit follow-up definitions without their Checks
 * (docs/subrecipient-monitoring-plan.md), with what a Project that enabled both resolves; a service
 * test holds them equal to the templates. The people are the demo's: Rowan Reviewer the grants
 * manager, Ada Approver the finance director, Avery Admin the program officer, and Dana Reyes,
 * invited for Ferncliff Housing Alliance, the subrecipient each Case names unless it says otherwise.
 */
/** Corrective action the subrecipient's people provide and `verifier` confirms, holding the end of the case. */
const corrective = (text: string, verifier: string): ConditionSpec => ({
  text,
  owner: { partyAttribute: "party" },
  requires: { evidence: { min: 1 } },
  verifier: { role: verifier },
  blocks: { closure: true },
});
const monitored: Outcome[] = [
  { name: "Accept", effect: "satisfies" },
  {
    name: "Accept with corrective action",
    effect: "satisfies_with_condition",
    condition: corrective(
      "Name the corrective action, the time allowed, and what will show it is done.",
      "Grants manager",
    ),
  },
];
const review = (
  of: string,
  name: string,
  cites: string[],
  deadlineFrom: Requirement["deadlineFrom"],
): Requirement => ({
  id: `${of}-review`,
  name,
  kind: "review",
  dependsOn: [`${of}-reports`],
  satisfiedBy: { any: true },
  assignment: { role: "Grants manager" },
  distinctFromSubmitter: true,
  cites,
  deadlineFrom,
  outcomes: [
    { name: "Accept", effect: "satisfies" },
    { name: "Return", effect: "returns", returns: [`${of}-reports`] },
  ],
});
const quarter = (n: number): Requirement[] => [
  {
    id: `q${n}-reports`,
    name: `Quarter ${n} reports`,
    kind: "submission",
    description: "Add the quarter's financial report and performance report, then submit.",
    satisfiedBy: { any: true },
    assignment: { partyAttribute: "party" },
    requires: { documents: [{ type: "financial-report" }, { type: "performance-report" }] },
    cites: ["cfr-200-328", "cfr-200-329", "subrecipient-monitoring-procedures"],
    deadlineFrom: { fact: "budget_period_start", months: 3 * n, days: 29 },
    escalation: { afterHours: 336, to: { role: "Grants manager" } },
    outcomes: [{ name: "Submit", effect: "satisfies" }],
  },
  review(`q${n}`, `Quarter ${n} review`, ["cfr-200-332-e", "subrecipient-monitoring-procedures"], {
    fact: "budget_period_start",
    months: 3 * n,
    days: 59,
  }),
];
const quarterIds = [1, 2, 3, 4].flatMap((n) => [`q${n}-reports`, `q${n}-review`]);

export const subawardMonitoring: ProcessDefinition = {
  schemaVersion: 2,
  name: "Subaward monitoring",
  intake: "subaward",
  requirements: [
    {
      id: "determination",
      name: "Subrecipient determination",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 5,
      cites: ["cfr-200-331"],
      outcomes: [
        { name: "Subaward", effect: "satisfies" },
        { name: "Contract, not a subaward", effect: "rejects" },
      ],
    },
    {
      id: "exclusion",
      name: "Exclusion check",
      kind: "review",
      dependsOn: ["determination"],
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 10,
      requires: { documents: [{ type: "sam-exclusion-record" }] },
      cites: ["cfr-200-332-a", "cfr-200-214", "cfr-180-300"],
      enforcement: "strict",
      outcomes: [
        { name: "Not excluded", effect: "satisfies" },
        { name: "Excluded", effect: "rejects" },
      ],
    },
    {
      id: "risk",
      name: "Risk assessment",
      kind: "review",
      dependsOn: ["exclusion"],
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 15,
      requires: { documents: [{ type: "risk-assessment-memo" }] },
      cites: ["cfr-200-332-c", "subrecipient-monitoring-procedures"],
      enforcement: "mandatory",
      outcomes: [{ name: "Accept", effect: "satisfies" }],
    },
    {
      id: "agreement",
      name: "Subaward agreement",
      kind: "submission",
      dependsOn: ["risk"],
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      requires: { documents: [{ type: "subaward-agreement" }] },
      cites: ["cfr-200-332-b"],
      outcomes: [{ name: "Submit", effect: "satisfies" }],
    },
    {
      id: "agreement-approval",
      name: "Agreement approval",
      kind: "approval",
      dependsOn: ["agreement"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance director" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 20,
      distinctFrom: ["agreement"],
      cites: ["cfr-200-332-b", "cfr-200-332-d"],
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["agreement"] },
        { name: "Reject", effect: "rejects" },
      ],
    },
    ...[1, 2, 3, 4].flatMap(quarter),
    {
      id: "desk-review",
      name: "Desk review",
      kind: "review",
      appliesWhen: { table: "monitoring-level", is: ["moderate", "high"] },
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      requires: { documents: [{ type: "desk-review-checklist" }] },
      cites: ["cfr-200-332-e", "cfr-200-332-f", "subrecipient-monitoring-procedures"],
      deadlineFrom: { fact: "budget_period_start", months: 6 },
      outcomes: monitored,
    },
    {
      id: "site-visit",
      name: "Site visit",
      kind: "review",
      appliesWhen: { table: "monitoring-level", is: ["high"] },
      satisfiedBy: { any: true },
      assignment: { role: "Program officer" },
      distinctFromSubmitter: true,
      requires: { documents: [{ type: "site-visit-report" }] },
      cites: ["cfr-200-332-f", "subrecipient-monitoring-procedures"],
      deadlineFrom: { fact: "budget_period_start", months: 9 },
      escalation: { afterHours: 336, to: { role: "Finance director" } },
      outcomes: monitored,
    },
    {
      id: "final-reports",
      name: "Final reports",
      kind: "submission",
      description: "Add the final financial report and performance report, then submit.",
      satisfiedBy: { any: true },
      assignment: { partyAttribute: "party" },
      requires: { documents: [{ type: "financial-report" }, { type: "performance-report" }] },
      cites: ["cfr-200-344", "cfr-200-328", "cfr-200-329", "subrecipient-monitoring-procedures"],
      deadlineFrom: { fact: "period_of_performance_end", days: 90 },
      escalation: { afterHours: 336, to: { role: "Grants manager" } },
      outcomes: [{ name: "Submit", effect: "satisfies" }],
    },
    review(
      "final",
      "Final review",
      ["cfr-200-344", "cfr-200-332-e", "subrecipient-monitoring-procedures"],
      { fact: "period_of_performance_end", days: 120 },
    ),
    {
      id: "records-considered",
      name: "Records adjustment considered",
      kind: "acknowledgement",
      satisfiedBy: { any: true },
      assignment: { role: "Finance director" },
      cites: ["cfr-200-332-h"],
    },
    {
      id: "closeout",
      name: "Closeout",
      kind: "approval",
      dependsOn: ["final-review", "records-considered"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance director" },
      distinctFromSubmitter: true,
      deadlineFrom: { fact: "period_of_performance_end", months: 12, nextBusinessDay: true },
      cites: ["cfr-200-344"],
      outcomes: [
        { name: "Approve", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["final-review"] },
      ],
    },
    {
      id: "specific-conditions",
      name: "Specific conditions",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 10,
      requires: {
        documents: [
          { type: "notice-of-specific-conditions" },
          { type: "notice-to-federal-agency" },
        ],
      },
      cites: ["cfr-200-208", "cfr-200-332-d"],
      discretionary: true,
      plannableBy: ["Grants manager"],
      outcomes: [
        {
          name: "Impose",
          effect: "satisfies_with_condition",
          condition: corrective(
            "Name the condition, the action that removes it, and the time allowed.",
            "Grants manager",
          ),
        },
      ],
    },
    {
      id: "enforcement",
      name: "Enforcement review",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Finance director" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 10,
      cites: ["cfr-200-339", "cfr-200-332-i", "subrecipient-monitoring-procedures"],
      discretionary: true,
      plannableBy: ["Finance director"],
      outcomes: [
        { name: "No further action", effect: "satisfies" },
        {
          name: "Withhold payments",
          effect: "satisfies_with_condition",
          condition: corrective(
            "Name the corrective action that releases payments.",
            "Finance director",
          ),
        },
        { name: "Terminate", effect: "satisfies" },
      ],
    },
  ],
  stages: [
    {
      id: "before-award",
      name: "Before award",
      requirements: ["determination", "exclusion", "risk", "agreement", "agreement-approval"],
      completesAt: "awarded",
    },
    {
      id: "monitoring",
      name: "Monitoring",
      requirements: [...quarterIds, "desk-review", "site-visit"],
      entersWhen: "awarded",
      completesAt: "monitored",
    },
    {
      id: "closeout",
      name: "Closeout",
      requirements: ["final-reports", "final-review", "records-considered", "closeout"],
      entersWhen: "monitored",
      completesAt: "closed-out",
    },
  ],
  milestones: [
    {
      id: "awarded",
      name: "Awarded",
      requires: ["determination", "exclusion", "risk", "agreement", "agreement-approval"],
    },
    {
      id: "monitored",
      name: "Monitored",
      requires: [...quarterIds, "desk-review", "site-visit"],
    },
    {
      id: "closed-out",
      name: "Closed out",
      requires: ["final-reports", "final-review", "records-considered", "closeout"],
      final: "approved",
    },
  ],
  tables: [
    {
      id: "monitoring-level",
      name: "Monitoring level",
      inputs: [
        { attribute: "level_set" },
        { attribute: "latest_audit" },
        { attribute: "repeat_finding" },
        { attribute: "fraud_indicators" },
        { attribute: "open_corrective_action" },
        { attribute: "prior_experience" },
        { attribute: "new_personnel_or_systems" },
        { attribute: "federal_monitoring" },
      ],
      output: { name: "Monitoring level", values: ["high", "moderate", "low"], otherwise: "low" },
      hit: "first",
      rules: [
        {
          when: [["high"], "-", "-", "-", "-", "-", "-", "-"],
          result: "high",
          reason: "A level set by hand overrides the factors.",
        },
        {
          when: [["moderate"], "-", "-", "-", "-", "-", "-", "-"],
          result: "moderate",
          reason: "A level set by hand overrides the factors.",
        },
        {
          when: [["low"], "-", "-", "-", "-", "-", "-", "-"],
          result: "low",
          reason: "A level set by hand overrides the factors.",
        },
        {
          when: ["-", ["material weakness", "overdue"], "-", "-", "-", "-", "-", "-"],
          result: "high",
          reason: "A material weakness or an overdue single audit calls for close monitoring.",
        },
        {
          when: ["-", "-", ["yes"], "-", "-", "-", "-", "-"],
          result: "high",
          reason: "A repeat finding shows corrective action did not hold.",
        },
        {
          when: ["-", "-", "-", ["yes"], "-", "-", "-", "-"],
          result: "high",
          reason: "Signs of fraud call for close monitoring.",
        },
        {
          when: ["-", ["significant deficiency"], "-", "-", "-", "-", "-", "-"],
          result: "moderate",
          reason: "A significant deficiency calls for a desk review.",
        },
        {
          when: ["-", "-", "-", "-", ["yes"], "-", "-", "-"],
          result: "moderate",
          reason: "A finding still being corrected calls for a desk review.",
        },
        {
          when: ["-", "-", "-", "-", "-", ["none"], "-", "-"],
          result: "moderate",
          reason: "No experience with the same or similar subawards calls for a desk review.",
        },
        {
          when: ["-", "-", "-", "-", "-", "-", ["yes"], "-"],
          result: "moderate",
          reason: "New personnel or new systems call for a desk review.",
        },
        {
          when: ["-", "-", "-", "-", "-", "-", "-", ["issues found"]],
          result: "moderate",
          reason: "Issues found by Federal monitoring call for a desk review.",
        },
      ],
      cites: ["cfr-200-332-c", "subrecipient-monitoring-procedures"],
    },
  ],
};

export const singleAuditFollowUp: ProcessDefinition = {
  schemaVersion: 2,
  name: "Single audit follow-up",
  intake: "audit-year",
  requirements: [
    {
      id: "audit-obtained",
      name: "Single audit obtained",
      kind: "review",
      description:
        "Take it from the FAC and set Audit accepted. A tribe that opted out of posting sends it directly. It is due sooner when the auditor reported early: 30 days after the report.",
      appliesWhen: { table: "audit-required", is: ["yes"] },
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      requires: { documents: [{ type: "single-audit-reporting-package" }] },
      cites: [
        "cfr-200-512-a",
        "cfr-200-512-b",
        "cfr-200-332-g",
        "subrecipient-monitoring-procedures",
      ],
      enforcement: "mandatory",
      deadlineFrom: { fact: "fiscal_year_end", months: 9, monthEnd: true, nextBusinessDay: true },
      escalation: { afterHours: 720, to: { role: "Finance director" } },
      outcomes: [{ name: "Accept", effect: "satisfies" }],
    },
    {
      id: "exemption",
      name: "Audit exemption confirmed",
      kind: "review",
      appliesWhen: {
        all: [
          { table: "audit-required", is: ["no"] },
          { attribute: "entity_type", is: { not: ["for-profit"] } },
        ],
      },
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 20,
      cites: ["cfr-200-501", "cfr-200-332-g"],
      outcomes: [{ name: "Accept", effect: "satisfies" }],
    },
    {
      id: "for-profit-terms",
      name: "Compliance terms for a for-profit",
      kind: "review",
      appliesWhen: { all: [{ attribute: "entity_type", is: ["for-profit"] }] },
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineBusinessDays: 20,
      requires: { documents: [{ type: "subaward-agreement" }] },
      cites: ["cfr-200-501-i", "cfr-200-332-g"],
      outcomes: [{ name: "Accept", effect: "satisfies" }],
    },
    {
      id: "audit-review",
      name: "Audit review",
      kind: "review",
      description:
        "Set Findings on our subaward and Repeat finding on the record before you decide. Copy Latest audit, Repeat finding, and Open corrective action onto the subrecipient's open subawards.",
      appliesWhen: { table: "audit-required", is: ["yes"] },
      dependsOn: ["audit-obtained"],
      satisfiedBy: { any: true },
      assignment: { role: "Grants manager" },
      distinctFromSubmitter: true,
      deadlineFrom: { fact: "audit_accepted", months: 3 },
      cites: ["cfr-200-332-e", "cfr-200-332-g"],
      outcomes: [
        { name: "Accept", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["audit-obtained"] },
      ],
    },
    {
      id: "management-decision",
      name: "Management decision",
      kind: "approval",
      appliesWhen: {
        all: [
          { table: "audit-required", is: ["yes"] },
          { attribute: "findings_on_subaward", is: { not: ["no"] } },
        ],
      },
      dependsOn: ["audit-review"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance director" },
      distinctFromSubmitter: true,
      requires: { documents: [{ type: "management-decision-letter" }] },
      cites: ["cfr-200-521", "cfr-200-332-e"],
      enforcement: "mandatory",
      deadlineFrom: { fact: "audit_accepted", months: 6 },
      outcomes: [
        {
          name: "Sustain with corrective action",
          effect: "satisfies_with_condition",
          condition: corrective(
            "Name the corrective action, its timetable, and the auditor's reference numbers for each finding.",
            "Grants manager",
          ),
        },
        { name: "Not sustained", effect: "satisfies" },
        { name: "Return", effect: "returns", returns: ["audit-review"] },
      ],
    },
    {
      id: "records-adjusted",
      name: "Records adjustment considered",
      kind: "acknowledgement",
      appliesWhen: {
        all: [
          { table: "audit-required", is: ["yes"] },
          { attribute: "findings_on_subaward", is: { not: ["no"] } },
        ],
      },
      dependsOn: ["management-decision"],
      satisfiedBy: { any: true },
      assignment: { role: "Finance director" },
      cites: ["cfr-200-332-h"],
    },
  ],
  stages: [
    {
      id: "audit",
      name: "Audit",
      requirements: ["audit-obtained", "exemption", "for-profit-terms", "audit-review"],
      completesAt: "reviewed",
    },
    {
      id: "resolution",
      name: "Resolution",
      requirements: ["management-decision", "records-adjusted"],
      entersWhen: "reviewed",
      completesAt: "resolved",
    },
  ],
  milestones: [
    {
      id: "reviewed",
      name: "Reviewed",
      requires: ["audit-obtained", "exemption", "for-profit-terms", "audit-review"],
    },
    {
      id: "resolved",
      name: "Resolved",
      requires: [
        "audit-obtained",
        "exemption",
        "for-profit-terms",
        "audit-review",
        "management-decision",
        "records-adjusted",
      ],
      final: "approved",
    },
  ],
  tables: [
    {
      id: "audit-required",
      name: "Audit required",
      inputs: [
        { attribute: "entity_type" },
        { attribute: "federal_expenditures" },
        { attribute: "fiscal_year_end" },
      ],
      output: { name: "Audit required", values: ["yes", "no"], otherwise: "no" },
      hit: "first",
      rules: [
        {
          when: [["for-profit"], "-", "-"],
          result: "no",
          reason: "Subpart F does not apply to a for-profit subrecipient.",
        },
        {
          when: ["-", [null], "-"],
          result: "yes",
          reason: "Until its Federal expenditures are known, a single audit is expected.",
        },
        {
          when: ["-", [{ op: ">=", value: 750000 }], [{ op: "<", value: { date: "2025-09-30" } }]],
          result: "yes",
          reason:
            "A fiscal year ending before 30 September 2025 with 750,000 or more expended needs a single audit.",
        },
        {
          when: [
            "-",
            [{ op: ">=", value: 1000000 }],
            [{ op: ">=", value: { date: "2025-09-30" } }],
          ],
          result: "yes",
          reason:
            "A fiscal year ending on or after 30 September 2025 with 1,000,000 or more expended needs a single audit.",
        },
      ],
      cites: ["cfr-200-501", "subrecipient-monitoring-procedures"],
    },
  ],
};

export const subrecipientReferences: References = {
  roles: ["Grants manager", "Program officer", "Finance director"],
  forms: ["subaward", "audit-year"],
  policies: [
    { slug: "cfr-180-300", name: "2 CFR 180.300" },
    { slug: "cfr-200-208", name: "2 CFR 200.208" },
    { slug: "cfr-200-214", name: "2 CFR 200.214" },
    { slug: "cfr-200-328", name: "2 CFR 200.328" },
    { slug: "cfr-200-329", name: "2 CFR 200.329" },
    { slug: "cfr-200-331", name: "2 CFR 200.331" },
    { slug: "cfr-200-332-a", name: "2 CFR 200.332(a)" },
    { slug: "cfr-200-332-b", name: "2 CFR 200.332(b)" },
    { slug: "cfr-200-332-c", name: "2 CFR 200.332(c)" },
    { slug: "cfr-200-332-d", name: "2 CFR 200.332(d)" },
    { slug: "cfr-200-332-e", name: "2 CFR 200.332(e)" },
    { slug: "cfr-200-332-f", name: "2 CFR 200.332(f)" },
    { slug: "cfr-200-332-h", name: "2 CFR 200.332(h)" },
    { slug: "cfr-200-332-i", name: "2 CFR 200.332(i)" },
    { slug: "cfr-200-339", name: "2 CFR 200.339" },
    { slug: "cfr-200-344", name: "2 CFR 200.344" },
    { slug: "subrecipient-monitoring-procedures", name: "Subrecipient monitoring procedures" },
    { slug: "cfr-200-332-g", name: "2 CFR 200.332(g)" },
    { slug: "cfr-200-501", name: "2 CFR 200.501" },
    { slug: "cfr-200-501-i", name: "2 CFR 200.501(i)" },
    { slug: "cfr-200-512-a", name: "2 CFR 200.512(a)" },
    { slug: "cfr-200-512-b", name: "2 CFR 200.512(b)" },
    { slug: "cfr-200-521", name: "2 CFR 200.521" },
  ],
  attributes: [
    { slug: "party", name: "Subrecipient", type: "record_reference", party: true },
    { slug: "uei", name: "Unique entity identifier", type: "text" },
    { slug: "fain", name: "FAIN", type: "text" },
    { slug: "federal_award_date", name: "Federal award date", type: "date" },
    { slug: "period_of_performance_start", name: "Period of performance start", type: "date" },
    { slug: "period_of_performance_end", name: "Period of performance end", type: "date" },
    { slug: "budget_period_start", name: "Budget period start", type: "date" },
    { slug: "budget_period_end", name: "Budget period end", type: "date" },
    { slug: "amount_obligated", name: "Amount obligated", type: "currency" },
    { slug: "total_obligated", name: "Total obligated", type: "currency" },
    { slug: "total_committed", name: "Total committed", type: "currency" },
    { slug: "project_description", name: "Project description", type: "text" },
    { slug: "awarding_contacts", name: "Agency and awarding official", type: "text" },
    { slug: "assistance_listings", name: "Assistance listings", type: "text" },
    { slug: "research_and_development", name: "Research and development", type: "select" },
    { slug: "indirect_cost_rate", name: "Indirect cost rate", type: "text" },
    { slug: "entity_type", name: "Entity type", type: "select" },
    { slug: "latest_audit", name: "Latest audit", type: "select" },
    { slug: "repeat_finding", name: "Repeat finding", type: "select" },
    { slug: "fraud_indicators", name: "Fraud indicators", type: "select" },
    { slug: "open_corrective_action", name: "Open corrective action", type: "select" },
    { slug: "prior_experience", name: "Prior experience", type: "select" },
    { slug: "new_personnel_or_systems", name: "New personnel or systems", type: "select" },
    { slug: "federal_monitoring", name: "Federal monitoring", type: "select" },
    { slug: "level_set", name: "Level set by reviewer", type: "select" },
    { slug: "level_reason", name: "Reason for the level", type: "text" },
    { slug: "fiscal_year_end", name: "Fiscal year end", type: "date" },
    { slug: "federal_expenditures", name: "Federal expenditures", type: "currency" },
    { slug: "fac_report_id", name: "FAC report id", type: "text" },
    { slug: "audit_accepted", name: "Audit accepted", type: "date" },
    { slug: "fac_findings", name: "FAC findings", type: "select" },
    { slug: "findings_on_subaward", name: "Findings on our subaward", type: "select" },
  ],
  members: [],
  documentTypes: [
    { slug: "subaward-agreement", name: "Subaward agreement" },
    { slug: "risk-assessment-memo", name: "Risk assessment memo" },
    { slug: "sam-exclusion-record", name: "SAM.gov exclusion record" },
    { slug: "financial-report", name: "Financial report" },
    { slug: "performance-report", name: "Performance report" },
    { slug: "desk-review-checklist", name: "Desk review checklist" },
    { slug: "site-visit-report", name: "Site visit report" },
    { slug: "notice-of-specific-conditions", name: "Notice of specific conditions" },
    { slug: "notice-to-federal-agency", name: "Notice to the Federal agency" },
    { slug: "single-audit-reporting-package", name: "Single audit reporting package" },
    { slug: "management-decision-letter", name: "Management decision letter" },
  ],
};

const contributor = [
  "project.read",
  "project.cases.read_all",
  "project.write",
  "project.assignments.complete",
];
export const people = {
  rowan: { id: "rowan", kind: "member", permissions: contributor },
  ada: { id: "ada", kind: "member", permissions: contributor },
  avery: { id: "avery", kind: "member", permissions: contributor },
  dana: { id: "dana", kind: "external_participant", permissions: ["project.assignments.complete"] },
  system: { id: "system", kind: "system", permissions: [] },
} satisfies Record<string, Actor>;

/** Who holds each Role. */
const holders: Record<string, string[]> = {
  "Grants manager": ["rowan"],
  "Finance director": ["ada"],
  "Program officer": ["avery"],
};
/** Who is invited for each Party: Dana Reyes for Ferncliff Housing Alliance, no one for Marrow Hill. */
const invited: Record<string, string[]> = { ferncliff: ["dana"], marrow: [] };

const names: Names = {
  actors: {
    rowan: "Rowan Reviewer",
    ada: "Ada Approver",
    avery: "Avery Admin",
    dana: "Dana Reyes of Ferncliff Housing Alliance",
    system: "System",
  },
  attributes: Object.fromEntries(subrecipientReferences.attributes.map((a) => [a.slug, a.name])),
  documentTypes: Object.fromEntries(
    subrecipientReferences.documentTypes.map((t) => [t.slug, t.name]),
  ),
  documents: {},
  forms: {},
  parties: { ferncliff: "Ferncliff Housing Alliance", marrow: "Marrow Hill Senior Services" },
};

const policies: PolicyVersion[] = subrecipientReferences.policies.map(({ slug, name }) => ({
  slug,
  name,
  versionId: `${slug}-v1`,
  versionNumber: 1,
  effectiveFrom: new Date("2024-10-01T00:00:00Z"),
}));

/** Each Role's holders, and the people invited for the Party a fact names, as the service resolves a policy. */
const peopleOf = (policy: Requirement["assignment"], facts: CaseState["facts"]) => {
  if ("role" in policy) return holders[policy.role] ?? [];
  const party = "partyAttribute" in policy ? facts[policy.partyAttribute] : null;
  return typeof party === "string" ? (invited[party] ?? []) : [];
};

/**
 * A Case of `definition` with `given` facts, naming Ferncliff Housing Alliance unless they name
 * another Party, its Requirements opened by the first command: each Requirement and each Condition
 * one may set eligible to its Role's holders or its Party's people, each discretionary one plannable
 * by its Roles' holders, and each escalation's people named.
 */
export function subrecipientCase(
  definition: ProcessDefinition,
  given: CaseState["facts"],
  patch: Partial<CaseState> = {},
): CaseState {
  const facts = { party: "ferncliff", ...given };
  const roleOf = (policy: Requirement["assignment"]) => peopleOf(policy, facts);
  const eligibility: Record<string, string[]> = {};
  for (const r of definition.requirements) {
    eligibility[r.id] = roleOf(r.assignment);
    for (const o of r.outcomes ?? []) {
      if (!o.condition) continue;
      for (const n of [1, 2]) {
        eligibility[`${r.id}-condition-${n}-provide`] = roleOf(o.condition.owner);
        eligibility[`${r.id}-condition-${n}-verify`] = roleOf(o.condition.verifier);
      }
    }
  }
  return {
    definition,
    facts,
    factChanges: [],
    evidence: [],
    decisions: [],
    changes: [],
    reassignments: [],
    openedAt: {},
    policies,
    eligibility,
    plannable: Object.fromEntries(
      definition.requirements.map((r) => [
        r.id,
        (r.plannableBy ?? []).flatMap((role) => holders[role] ?? []),
      ]),
    ),
    escalationEligibility: Object.fromEntries(
      definition.requirements.map((r) => [r.id, r.escalation ? roleOf(r.escalation.to) : []]),
    ),
    delegations: [],
    names,
    lastSequence: 1,
    ...patch,
  };
}

let n = 0;
/** The commands the tests run on these Cases, each with ids of its own. */
export const decide = (
  requirementId: string,
  outcome: string,
  more: object = {},
): CommandInput => ({
  command: "decide",
  requirementId,
  decisionId: `d-${++n}`,
  outcome,
  ...more,
});
export const upload = (requirementId: string, documentTypeSlug: string): CommandInput => ({
  command: "add-evidence",
  evidenceId: `e-${++n}`,
  kind: "document",
  requirementId,
  documentId: `doc-${n}`,
  documentVersionId: `v-${n}`,
  documentCurrentVersionId: `v-${n}`,
  documentTypeSlug,
});
export const fact = (attribute: string, value: Fact): CommandInput => ({
  command: "set-fact",
  attribute,
  value,
});
