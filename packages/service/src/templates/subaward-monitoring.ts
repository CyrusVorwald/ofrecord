import type { Outcome, ProcessDefinition, Requirement, RuleTable } from "@ofrecord/schemas";
import type { Template } from "./index.ts";
import { minutesOutline } from "./outlines.ts";
import {
  accept,
  advises,
  chased,
  correctiveAction,
  entityType,
  financeDirector,
  formOf,
  ids,
  installs,
  objectOf,
  options,
  procedures,
  subrecipient,
  subrecipientPeople,
  type TemplateAttribute,
  work,
  yesNo,
} from "./subrecipient.ts";

/**
 * Subaward monitoring (docs/subrecipient-monitoring-plan.md): one Case per subaward, from the
 * subrecipient determination to closeout, monitored as its Monitoring level asks under 2 CFR
 * 200.332. A test holds the engine's fixture equal to it.
 */

/** A desk review's or site visit's Outcomes: corrective action after monitoring is a Condition (200.332(e)(2)). */
const monitored: Outcome[] = [
  ...accept,
  {
    name: "Accept with corrective action",
    effect: "satisfies_with_condition",
    condition: correctiveAction(
      "Name the corrective action, the time allowed, and what will show it is done.",
      "Grants manager",
    ),
  },
];

const bothReports = { documents: [{ type: "financial-report" }, { type: "performance-report" }] };
const submit: Outcome[] = [{ name: "Submit", effect: "satisfies" }];

/**
 * Quarter `n`'s reports, the subrecipient's submission by link, asked when the quarter ends, since
 * they cover an ended quarter, and due 30 days later (200.328(c)), counted from the budget period's
 * start; then the grants manager's review, which may return them with asks and is due 30 days after
 * the reports are, so it never waits unseen.
 */
const quarter = (n: number): Requirement[] => [
  work({
    id: `q${n}-reports`,
    name: `Quarter ${n} reports`,
    kind: "submission",
    description: "Add the quarter's financial report and performance report, then submit.",
    assignment: subrecipientPeople,
    requires: bothReports,
    cites: ["cfr-200-328", "cfr-200-329", procedures],
    opensFrom: { fact: "budget_period_start", months: 3 * n },
    deadlineFrom: { fact: "budget_period_start", months: 3 * n, days: 29 },
    escalation: chased,
    outcomes: submit,
  }),
  reviewOf(`q${n}`, `Quarter ${n} review`, ["cfr-200-332-e", procedures], {
    fact: "budget_period_start",
    months: 3 * n,
    days: 59,
  }),
];

/** The grants manager's review of `of`-reports, due as `due` says: Accept, or Return to them with asks. */
function reviewOf(
  of: string,
  name: string,
  cites: string[],
  due: Requirement["deadlineFrom"],
): Requirement {
  return work({
    id: `${of}-review`,
    name,
    dependsOn: [`${of}-reports`],
    distinctFromSubmitter: true,
    cites,
    deadlineFrom: due,
    outcomes: [...accept, { name: "Return", effect: "returns", returns: [`${of}-reports`] }],
  });
}

const factors = [
  "level_set",
  "latest_audit",
  "repeat_finding",
  "fraud_indicators",
  "open_corrective_action",
  "prior_experience",
  "new_personnel_or_systems",
  "federal_monitoring",
];
/** A rule testing one factor, since a rule's entries must all hold. */
const rule = (factor: string, is: string[], result: string, reason: string) => ({
  when: factors.map((f) => (f === factor ? is : "-")),
  result,
  reason,
});
const set = "A level set by hand overrides the factors.";

/** The risk evaluation of 200.332(c) as a priority scorecard: the override first, then worst first. */
const monitoringLevel: RuleTable = {
  id: "monitoring-level",
  name: "Monitoring level",
  inputs: factors.map((attribute) => ({ attribute })),
  output: { name: "Monitoring level", values: ["high", "moderate", "low"], otherwise: "low" },
  hit: "first",
  rules: [
    rule("level_set", ["high"], "high", set),
    rule("level_set", ["moderate"], "moderate", set),
    rule("level_set", ["low"], "low", set),
    rule(
      "latest_audit",
      ["material weakness", "overdue"],
      "high",
      "A material weakness or an overdue single audit calls for close monitoring.",
    ),
    rule(
      "repeat_finding",
      ["yes"],
      "high",
      "A repeat finding shows corrective action did not hold.",
    ),
    rule("fraud_indicators", ["yes"], "high", "Signs of fraud call for close monitoring."),
    rule(
      "latest_audit",
      ["significant deficiency"],
      "moderate",
      "A significant deficiency calls for a desk review.",
    ),
    rule(
      "open_corrective_action",
      ["yes"],
      "moderate",
      "A finding still being corrected calls for a desk review.",
    ),
    rule(
      "prior_experience",
      ["none"],
      "moderate",
      "No experience with the same or similar subawards calls for a desk review.",
    ),
    rule(
      "new_personnel_or_systems",
      ["yes"],
      "moderate",
      "New personnel or new systems call for a desk review.",
    ),
    rule(
      "federal_monitoring",
      ["issues found"],
      "moderate",
      "Issues found by Federal monitoring call for a desk review.",
    ),
  ],
  cites: ["cfr-200-332-c", procedures],
};

const beforeAward: Requirement[] = [
  work({
    id: "determination",
    name: "Subrecipient determination",
    distinctFromSubmitter: true,
    deadlineBusinessDays: 5,
    cites: ["cfr-200-331"],
    outcomes: [
      { name: "Subaward", effect: "satisfies" },
      { name: "Contract, not a subaward", effect: "rejects" },
    ],
  }),
  work({
    id: "exclusion",
    name: "Exclusion check",
    dependsOn: ["determination"],
    distinctFromSubmitter: true,
    deadlineBusinessDays: 10,
    requires: { documents: [{ type: "sam-exclusion-record" }] },
    cites: ["cfr-200-332-a", "cfr-200-214", "cfr-180-300"],
    enforcement: "strict",
    outcomes: [
      { name: "Not excluded", effect: "satisfies" },
      { name: "Excluded", effect: "rejects" },
    ],
  }),
  work({
    id: "risk",
    name: "Risk assessment",
    dependsOn: ["exclusion"],
    distinctFromSubmitter: true,
    deadlineBusinessDays: 15,
    requires: { documents: [{ type: "risk-assessment-memo" }] },
    cites: ["cfr-200-332-c", procedures],
    enforcement: "mandatory",
    outcomes: accept,
  }),
  work({
    id: "agreement",
    name: "Subaward agreement",
    kind: "submission",
    dependsOn: ["risk"],
    requires: { documents: [{ type: "subaward-agreement" }] },
    cites: ["cfr-200-332-b"],
    outcomes: [{ name: "Submit", effect: "satisfies" }],
  }),
  work({
    id: "agreement-approval",
    name: "Agreement approval",
    kind: "approval",
    dependsOn: ["agreement"],
    assignment: financeDirector,
    distinctFromSubmitter: true,
    deadlineBusinessDays: 20,
    distinctFrom: ["agreement"],
    cites: ["cfr-200-332-b", "cfr-200-332-d"],
    outcomes: [
      { name: "Approve", effect: "satisfies" },
      { name: "Return", effect: "returns", returns: ["agreement"] },
      { name: "Reject", effect: "rejects" },
    ],
  }),
];

const monitoring: Requirement[] = [
  ...[1, 2, 3, 4].flatMap(quarter),
  work({
    id: "desk-review",
    name: "Desk review",
    appliesWhen: { table: "monitoring-level", is: ["moderate", "high"] },
    distinctFromSubmitter: true,
    requires: { documents: [{ type: "desk-review-checklist" }] },
    cites: ["cfr-200-332-e", "cfr-200-332-f", procedures],
    deadlineFrom: { fact: "budget_period_start", months: 6 },
    outcomes: monitored,
  }),
  work({
    id: "site-visit",
    name: "Site visit",
    appliesWhen: { table: "monitoring-level", is: ["high"] },
    assignment: { role: "Program officer" },
    distinctFromSubmitter: true,
    requires: { documents: [{ type: "site-visit-report" }] },
    cites: ["cfr-200-332-f", procedures],
    deadlineFrom: { fact: "budget_period_start", months: 9 },
    escalation: { afterHours: 14 * 24, to: financeDirector },
    outcomes: monitored,
  }),
];

const closeout: Requirement[] = [
  work({
    id: "final-reports",
    name: "Final reports",
    kind: "submission",
    description: "Add the final financial report and performance report, then submit.",
    assignment: subrecipientPeople,
    requires: bothReports,
    cites: ["cfr-200-344", "cfr-200-328", "cfr-200-329", procedures],
    // The first day after the period, as Budget period start plus 3 months is the first after Quarter 1.
    opensFrom: { fact: "period_of_performance_end", days: 1 },
    deadlineFrom: { fact: "period_of_performance_end", days: 90 },
    escalation: chased,
    outcomes: submit,
  }),
  reviewOf("final", "Final review", ["cfr-200-344", "cfr-200-332-e", procedures], {
    fact: "period_of_performance_end",
    days: 120,
  }),
  work({
    id: "records-considered",
    name: "Records adjustment considered",
    kind: "acknowledgement",
    assignment: financeDirector,
    cites: ["cfr-200-332-h"],
  }),
  work({
    id: "closeout",
    name: "Closeout",
    kind: "approval",
    dependsOn: ["final-review", "records-considered"],
    assignment: financeDirector,
    distinctFromSubmitter: true,
    deadlineFrom: { fact: "period_of_performance_end", months: 12, nextBusinessDay: true },
    cites: ["cfr-200-344"],
    outcomes: [
      { name: "Approve", effect: "satisfies" },
      { name: "Return", effect: "returns", returns: ["final-review"] },
    ],
  }),
];

/** Added when needed: specific conditions (200.208) and enforcement (200.339), each a Condition, never a veto. */
const discretionary: Requirement[] = [
  work({
    id: "specific-conditions",
    name: "Specific conditions",
    distinctFromSubmitter: true,
    deadlineBusinessDays: 10,
    requires: {
      documents: [{ type: "notice-of-specific-conditions" }, { type: "notice-to-federal-agency" }],
    },
    cites: ["cfr-200-208", "cfr-200-332-d"],
    discretionary: true,
    plannableBy: ["Grants manager"],
    outcomes: [
      {
        name: "Impose",
        effect: "satisfies_with_condition",
        condition: correctiveAction(
          "Name the condition, the action that removes it, and the time allowed.",
          "Grants manager",
        ),
      },
    ],
  }),
  work({
    id: "enforcement",
    name: "Enforcement review",
    assignment: financeDirector,
    distinctFromSubmitter: true,
    deadlineBusinessDays: 10,
    cites: ["cfr-200-339", "cfr-200-332-i", procedures],
    discretionary: true,
    plannableBy: ["Finance director"],
    outcomes: [
      { name: "No further action", effect: "satisfies" },
      {
        name: "Withhold payments",
        effect: "satisfies_with_condition",
        condition: correctiveAction(
          "Name the corrective action that releases payments.",
          "Finance director",
        ),
      },
      { name: "Terminate", effect: "satisfies" },
    ],
  }),
];

/** The process's one line, in the template list and on New case. */
const description =
  "A subaward under 2 CFR 200.332, from the subrecipient determination to closeout, monitored as its risk calls for.";

const definition: ProcessDefinition = {
  schemaVersion: 2,
  name: "Subaward monitoring",
  // What New case shows under the process's name (wave 7, CMP-8), the template's own line.
  description,
  intake: "subaward",
  requirements: [...beforeAward, ...monitoring, ...closeout, ...discretionary],
  stages: [
    {
      id: "before-award",
      name: "Before award",
      requirements: ids(beforeAward),
      completesAt: "awarded",
    },
    {
      id: "monitoring",
      name: "Monitoring",
      requirements: ids(monitoring),
      entersWhen: "awarded",
      completesAt: "monitored",
    },
    {
      id: "closeout",
      name: "Closeout",
      requirements: ids(closeout),
      entersWhen: "monitored",
      completesAt: "closed-out",
    },
  ],
  milestones: [
    { id: "awarded", name: "Awarded", requires: ids(beforeAward) },
    { id: "monitored", name: "Monitored", requires: ids(monitoring) },
    { id: "closed-out", name: "Closed out", requires: ids(closeout), final: "approved" },
  ],
  tables: [monitoringLevel],
  returnAsks: { setting: "advise" },
  // What a decider reads first in a notice, a card, and the top of the emailed page.
  keyFacts: ["amount_obligated", "period_of_performance_end", "latest_audit", "entity_type"],
  // Page skeletons (ADR 0016, section 7): the risk determination 2 CFR 200.332(c) asks for, and minutes.
  outlines: [
    {
      id: "risk-determination",
      kind: "determination",
      name: "Risk determination",
      requirement: "risk",
      sections: [
        {
          heading: "The subrecipient",
          instruction: "Who they are and what the subaward funds, as the case's facts state.",
        },
        {
          heading: "Risk factors",
          instruction:
            "Prior experience with similar subawards, audit results, new personnel or systems, and Federal monitoring, each citing what shows it.",
        },
        {
          heading: "Determination",
          instruction: "The risk level and the monitoring it calls for, with the reason.",
        },
        {
          heading: "Specific conditions",
          instruction: "Any specific conditions under 2 CFR 200.208, or none.",
        },
      ],
    },
    minutesOutline("risk-review-minutes", "Risk review minutes"),
  ],
  documentTypes: [
    {
      type: "subaward-agreement",
      checks: [
        advises("subaward-agreement", {
          id: "agreement-amount",
          name: "Amount obligated",
          question: "What amount of Federal funds does the agreement obligate in this subaward?",
          answer: {
            type: "value",
            of: "amount",
            compare: { op: "=", with: { field: "amount_obligated" } },
          },
          advice: "Correct the agreement or the form so both give the same amount obligated.",
        }),
      ],
    },
  ],
};

/** An element of 200.332(b)(1) of `type`, required when a date or an amount. */
const element =
  (type: "text" | "date" | "currency") =>
  (slug: string, name: string, label: string, description?: string): TemplateAttribute => ({
    slug,
    name,
    type,
    label,
    ...(type === "text" ? {} : { required: true }),
    ...(description ? { description } : {}),
  });
const text = element("text");
const day = element("date");
const amount = element("currency");
/** A risk factor of 200.332(c), required so the table never reads one left unanswered. */
const factor = (
  slug: string,
  name: string,
  choices: string[],
  description: string,
): TemplateAttribute => ({
  slug,
  name,
  type: "select",
  required: true,
  options: options(...choices),
  description,
});
const fromAudit = "Copy them from the subrecipient's latest Audit year.";

/** The 14 elements of 200.332(b)(1) as the regulation names them, then the risk factors of 200.332(c). */
const facts: TemplateAttribute[] = [
  {
    ...subrecipient,
    label: "Subrecipient's name",
    description: "Must match the name associated with its unique entity identifier.",
  },
  text("uei", "Unique entity identifier", "Subrecipient's unique entity identifier"),
  text("fain", "FAIN", "Federal award identification number (FAIN)"),
  day("federal_award_date", "Federal award date", "Federal award date"),
  day(
    "period_of_performance_start",
    "Period of performance start",
    "Subaward period of performance start date",
  ),
  day(
    "period_of_performance_end",
    "Period of performance end",
    "Subaward period of performance end date",
  ),
  day("budget_period_start", "Budget period start", "Subaward budget period start date"),
  day("budget_period_end", "Budget period end", "Subaward budget period end date"),
  amount(
    "amount_obligated",
    "Amount obligated",
    "Amount of Federal funds obligated in the subaward",
  ),
  amount(
    "total_obligated",
    "Total obligated",
    "Total amount of Federal funds obligated to the subrecipient by the pass-through entity",
    "Including the current financial obligation.",
  ),
  amount(
    "total_committed",
    "Total committed",
    "Total amount of the Federal award committed to the subrecipient by the pass-through entity",
  ),
  text(
    "project_description",
    "Project description",
    "Federal award project description",
    "As required by the Federal Funding Accountability and Transparency Act (FFATA).",
  ),
  text(
    "awarding_contacts",
    "Agency and awarding official",
    "Federal agency, pass-through entity, and awarding official",
    "Name of the Federal agency, pass-through entity, and contact information for awarding official of the pass-through entity.",
  ),
  text(
    "assistance_listings",
    "Assistance listings",
    "Assistance listings title and number",
    "With the dollar amount made available under each Federal award.",
  ),
  {
    slug: "research_and_development",
    name: "Research and development",
    type: "select",
    options: yesNo,
    label: "Is the Federal award for research and development?",
  },
  text(
    "indirect_cost_rate",
    "Indirect cost rate",
    "Indirect cost rate for the Federal award",
    "Including if the de minimis rate is used.",
  ),
  entityType(false),
  factor(
    "latest_audit",
    "Latest audit",
    ["Clean", "Significant deficiency", "Material weakness", "Not required", "Overdue"],
    `The results of previous audits. ${fromAudit}`,
  ),
  factor("repeat_finding", "Repeat finding", ["Yes", "No"], fromAudit),
  factor("fraud_indicators", "Fraud indicators", ["Yes", "No"], "Signs of fraud risk."),
  factor("open_corrective_action", "Open corrective action", ["Yes", "No"], fromAudit),
  factor(
    "prior_experience",
    "Prior experience",
    ["Same", "Similar", "None"],
    "Prior experience with the same or similar subawards.",
  ),
  factor(
    "new_personnel_or_systems",
    "New personnel or systems",
    ["Yes", "No"],
    "New personnel, or new or substantially changed systems.",
  ),
  factor(
    "federal_monitoring",
    "Federal monitoring",
    ["None known", "Satisfactory", "Issues found"],
    "The extent and results of Federal agency monitoring.",
  ),
  {
    slug: "level_set",
    name: "Level set by reviewer",
    type: "select",
    options: options("High", "Moderate", "Low"),
    description: "Set it only to override the level the risk factors give.",
    // A reviewer's, set on the record: never asked of the requester at intake, so a Return
    // cannot ask them to fix it.
    asked: false,
  },
  { slug: "level_reason", name: "Reason for the level", type: "text", asked: false },
];

/** The Subaward's fixed slugs a started Audit year reads its assistance listings by (docs/public-records-plan.md). */
export const subawardSlugs = [
  "party",
  "period_of_performance_start",
  "period_of_performance_end",
  "assistance_listings",
] as const;

export const subawardMonitoringTemplate = {
  name: "subaward-monitoring",
  title: "Subaward monitoring",
  whoReviews:
    "Whoever starts a case cannot review it, so give the Grants manager role to a second person before the first case. An office of one turns this off as an organization owner, on the record.",
  description,
  object: objectOf("Subaward", "Subawards", "subaward", facts),
  ...installs(definition, ["Grants manager", "Program officer", "Finance director"]),
  form: formOf("subaward", "Subaward", facts),
  process: { slug: "subaward-monitoring", definition },
} satisfies Template;
