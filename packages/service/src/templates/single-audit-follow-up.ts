import type { ProcessDefinition, Requirement, RuleTable } from "@ofrecord/schemas";
import type { Template } from "./index.ts";
import {
  accept,
  any,
  correctiveAction,
  entityType,
  type Fact,
  financeDirector,
  formOf,
  grantsManager,
  ids,
  installs,
  objectOf,
  procedures,
  subrecipient,
  yesNo,
} from "./subrecipient.ts";

/**
 * Single audit follow-up (docs/subrecipient-monitoring-plan.md): one Case per subrecipient fiscal
 * year, verifying its single audit under 2 CFR 200.332(g) and deciding its findings under 200.521.
 * A test holds the engine's fixture equal to it.
 */

const required = { table: "audit-required", is: ["yes"] };
/** Until Findings on our subaward is set at audit review, a year with an audit has findings to decide. */
const findings = { all: [required, { attribute: "findings_on_subaward", is: { not: ["no"] } }] };

/**
 * Whether subpart F asks this year for a single audit (200.501): never of a for-profit (200.501(i));
 * until the expenditures are known, yes, so the clock runs; $750,000 for a fiscal year that began
 * before 1 October 2024, which for a twelve-month year is one ending before 30 September 2025,
 * and $1,000,000 after (2025 Compliance Supplement, Part 1).
 */
const auditRequired: RuleTable = {
  id: "audit-required",
  name: "Audit required",
  inputs: ["entity_type", "federal_expenditures", "fiscal_year_end"].map((attribute) => ({
    attribute,
  })),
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
      when: ["-", [{ op: ">=", value: 1000000 }], [{ op: ">=", value: { date: "2025-09-30" } }]],
      result: "yes",
      reason:
        "A fiscal year ending on or after 30 September 2025 with 1,000,000 or more expended needs a single audit.",
    },
  ],
  cites: ["cfr-200-501", procedures],
};

const audit: Requirement[] = [
  {
    id: "audit-obtained",
    name: "Single audit obtained",
    kind: "review",
    description:
      "Take it from the FAC and set Audit accepted. A tribe that opted out of posting sends it directly. It is due sooner when the auditor reported early: 30 days after the report.",
    appliesWhen: required,
    satisfiedBy: any,
    assignment: grantsManager,
    distinctFromSubmitter: true,
    requires: { documents: [{ type: "single-audit-reporting-package" }] },
    cites: ["cfr-200-512-a", "cfr-200-512-b", "cfr-200-332-g", procedures],
    enforcement: "mandatory",
    deadlineFrom: { fact: "fiscal_year_end", months: 9, monthEnd: true, nextBusinessDay: true },
    escalation: { afterHours: 30 * 24, to: financeDirector },
    outcomes: accept,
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
    satisfiedBy: any,
    assignment: grantsManager,
    distinctFromSubmitter: true,
    deadlineBusinessDays: 20,
    cites: ["cfr-200-501", "cfr-200-332-g"],
    outcomes: accept,
  },
  {
    id: "for-profit-terms",
    name: "Compliance terms for a for-profit",
    kind: "review",
    appliesWhen: { all: [{ attribute: "entity_type", is: ["for-profit"] }] },
    satisfiedBy: any,
    assignment: grantsManager,
    distinctFromSubmitter: true,
    deadlineBusinessDays: 20,
    requires: { documents: [{ type: "subaward-agreement" }] },
    cites: ["cfr-200-501-i", "cfr-200-332-g"],
    outcomes: accept,
  },
  {
    id: "audit-review",
    name: "Audit review",
    kind: "review",
    description:
      "Set Findings on our subaward and Repeat finding on the record before you decide. Copy Latest audit, Repeat finding, and Open corrective action onto the subrecipient's open subawards.",
    appliesWhen: required,
    dependsOn: ["audit-obtained"],
    satisfiedBy: any,
    assignment: grantsManager,
    distinctFromSubmitter: true,
    deadlineFrom: { fact: "audit_accepted", months: 3 },
    cites: ["cfr-200-332-e", "cfr-200-332-g"],
    outcomes: [...accept, { name: "Return", effect: "returns", returns: ["audit-obtained"] }],
  },
];

const resolution: Requirement[] = [
  {
    id: "management-decision",
    name: "Management decision",
    kind: "approval",
    appliesWhen: findings,
    dependsOn: ["audit-review"],
    satisfiedBy: any,
    assignment: financeDirector,
    distinctFromSubmitter: true,
    requires: { documents: [{ type: "management-decision-letter" }] },
    cites: ["cfr-200-521", "cfr-200-332-e"],
    enforcement: "mandatory",
    deadlineFrom: { fact: "audit_accepted", months: 6 },
    outcomes: [
      {
        name: "Sustain with corrective action",
        effect: "satisfies_with_condition",
        condition: correctiveAction(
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
    appliesWhen: findings,
    dependsOn: ["management-decision"],
    satisfiedBy: any,
    assignment: financeDirector,
    cites: ["cfr-200-332-h"],
  },
];

const reportingPackage = "single-audit-reporting-package";

const definition: ProcessDefinition = {
  schemaVersion: 2,
  name: "Single audit follow-up",
  intake: "audit-year",
  requirements: [...audit, ...resolution],
  stages: [
    { id: "audit", name: "Audit", requirements: ids(audit), completesAt: "reviewed" },
    {
      id: "resolution",
      name: "Resolution",
      requirements: ids(resolution),
      entersWhen: "reviewed",
      completesAt: "resolved",
    },
  ],
  // Resolved names the Audit stage too, so a year whose Resolution does not apply is not resolved at start.
  milestones: [
    { id: "reviewed", name: "Reviewed", requires: ids(audit) },
    {
      id: "resolved",
      name: "Resolved",
      requires: [...ids(audit), ...ids(resolution)],
      final: "approved",
    },
  ],
  tables: [auditRequired],
  returnAsks: { setting: "advise" },
  documentTypes: [
    {
      type: reportingPackage,
      checks: [
        {
          id: "audit-findings-on-listings",
          name: "Findings on our listings",
          question:
            "Does the reporting package report a finding on any of these assistance listings?",
          answer: { type: "yes_no", expect: "no" },
          reads: [{ document: reportingPackage }, { fact: "assistance_listings" }],
          setting: "advise",
          advice: "Set Findings on our subaward at audit review, and decide each finding.",
        },
        {
          id: "audit-expenditures",
          name: "Federal expenditures",
          question: "What total of Federal awards expended does the reporting package report?",
          answer: {
            type: "value",
            of: "amount",
            compare: { op: "=", with: { fact: "federal_expenditures" }, within: 1 },
          },
          reads: [{ document: reportingPackage }],
          setting: "advise",
          advice: "Correct Federal expenditures on the record, or ask for the right package.",
        },
        {
          id: "audit-period-end",
          name: "Audit period end",
          question: "On what day does the audit period the reporting package covers end?",
          answer: {
            type: "value",
            of: "date",
            compare: { op: "=", with: { fact: "fiscal_year_end" } },
          },
          reads: [{ document: reportingPackage }],
          setting: "advise",
          advice: "Ask for the reporting package of this fiscal year.",
        },
        {
          id: "audit-corrective-action-plan",
          name: "Corrective action plan",
          question:
            "Does the reporting package include a corrective action plan for each finding it reports?",
          answer: { type: "yes_no" },
          reads: [{ document: reportingPackage }],
          setting: "advise",
          advice: "Ask the subrecipient for its corrective action plan.",
        },
      ],
    },
    {
      type: "management-decision-letter",
      checks: [
        {
          id: "decision-reference-numbers",
          name: "Reference numbers",
          question:
            "Does the letter give the auditor's reference number for each finding it decides?",
          answer: { type: "yes_no" },
          reads: [{ document: "management-decision-letter" }],
          setting: "advise",
          advice: "Add the auditor's reference number for each finding.",
        },
        {
          id: "decision-each-finding",
          name: "Each finding decided",
          question:
            "Does the letter say, for each finding, whether it is sustained and what action is expected?",
          answer: { type: "yes_no" },
          reads: [{ document: "management-decision-letter" }],
          setting: "advise",
          advice: "Say for each finding whether it is sustained and what the subrecipient must do.",
        },
      ],
    },
  ],
};

const notAsked = (slug: string, name: string, type: Fact["type"]): Fact => ({
  slug,
  name,
  type,
  asked: false,
  ...(type === "select" ? { options: yesNo } : {}),
});

/** The year's facts: those the intake asks for, then those set later by a person or the single audit watch. */
const facts: Fact[] = [
  subrecipient,
  entityType(true),
  { slug: "fiscal_year_end", name: "Fiscal year end", type: "date", required: true },
  {
    slug: "federal_expenditures",
    name: "Federal expenditures",
    type: "currency",
    description: "Leave it empty until it is known. Until then a single audit is expected.",
  },
  {
    slug: "assistance_listings",
    name: "Assistance listings",
    type: "text",
    description: "The assistance listings you fund, such as 93.568.",
  },
  notAsked("fac_report_id", "FAC report id", "text"),
  notAsked("audit_accepted", "Audit accepted", "date"),
  notAsked("fac_findings", "FAC findings", "select"),
  notAsked("findings_on_subaward", "Findings on our subaward", "select"),
  notAsked("repeat_finding", "Repeat finding", "select"),
];

/** The Audit year's fixed slugs the single audit watch reads and writes (docs/public-records-plan.md). */
export const auditYearSlugs = [
  "party",
  "entity_type",
  "fiscal_year_end",
  "federal_expenditures",
  "assistance_listings",
  "fac_report_id",
  "audit_accepted",
  "fac_findings",
] as const;

export const singleAuditFollowUpTemplate = {
  name: "single-audit-follow-up",
  title: "Single audit follow-up",
  whoReviews:
    "Whoever starts a case cannot review it, so give the Grants manager role to a second person before the first case. An office of one turns this off as an organization owner, on the record.",
  description:
    "A subrecipient's fiscal year: its single audit obtained and reviewed, and its findings decided under 2 CFR 200.521.",
  object: objectOf("Audit year", "Audit years", "audit-year", facts),
  ...installs(definition, ["Grants manager", "Finance director"]),
  form: formOf("audit-year", "Audit year", facts),
  process: { slug: "single-audit-follow-up", definition },
} satisfies Template;
