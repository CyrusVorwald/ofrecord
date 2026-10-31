import type {
  Actor,
  CaseState,
  CommandInput,
  Fact,
  Names,
  PolicyVersion,
  References,
} from "@ofrecord/engine";
import { caseWith, staffedBy } from "@ofrecord/engine/fixtures/state";
import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import type { Template } from "../templates/index.ts";
import { singleAuditFollowUpTemplate } from "../templates/single-audit-follow-up.ts";
import { subawardMonitoringTemplate } from "../templates/subaward-monitoring.ts";

/**
 * The subrecipient monitoring templates as engine Cases, with no database
 * (docs/subrecipient-monitoring-plan.md): their definitions, and what a Project that enabled both
 * resolves. The people are the demo's: Rowan Reviewer the grants manager, Ada Approver the finance
 * director, Avery Admin the program officer, and Dana Reyes, invited for Ferncliff Housing
 * Alliance, the subrecipient each Case names unless it says otherwise.
 */
export const subawardMonitoring = subawardMonitoringTemplate.process.definition;
export const singleAuditFollowUp = singleAuditFollowUpTemplate.process.definition;

const both: Template[] = [subawardMonitoringTemplate, singleAuditFollowUpTemplate];
/** Each by slug once, in the templates' order. */
const once = <T extends { slug: string }>(list: T[]): T[] => [
  ...new Map(list.map((x) => [x.slug, x])).values(),
];

/** What enabling both templates in one Project installs, as the engine reads it. */
export const subrecipientReferences: References = {
  roles: [...new Set(both.flatMap((t) => Object.keys(t.roles)))],
  forms: both.map((t) => t.form.slug),
  policies: once(both.flatMap((t) => t.policies)).map(({ slug, name }) => ({ slug, name })),
  attributes: once(both.flatMap((t) => t.object.attributes)).map(({ slug, name, type }) => ({
    slug,
    name,
    type,
    ...(type === "record_reference" ? { party: true } : {}),
  })),
  members: [],
  documentTypes: once(both.flatMap((t) => t.documentTypes)).map(({ slug, name }) => ({
    slug,
    name,
  })),
};

const contributor: Actor["permissions"] = [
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

const policies: PolicyVersion[] = once(both.flatMap((t) => t.policies)).map(
  ({ slug, name, effectiveFrom }) => ({
    slug,
    name,
    versionId: `${slug}-v1`,
    versionNumber: 1,
    effectiveFrom: new Date(`${effectiveFrom}T00:00:00Z`),
  }),
);

/**
 * A Case of `definition` with `given` facts, naming Ferncliff Housing Alliance unless they name
 * another Party, its Requirements opened by the first command and staffed by each Role's holders
 * and the people invited for the Party a fact names, as the service resolves a policy.
 */
export function subrecipientCase(
  definition: ProcessDefinition,
  given: CaseState["facts"],
  patch: Partial<CaseState> = {},
): CaseState {
  const facts: CaseState["facts"] = { party: "ferncliff", ...given };
  const peopleOf = (policy: Requirement["assignment"]) => {
    if ("role" in policy) return holders[policy.role] ?? [];
    const party = "partyAttribute" in policy ? facts[policy.partyAttribute] : null;
    return typeof party === "string" ? (invited[party] ?? []) : [];
  };
  return caseWith({
    definition,
    facts,
    openedAt: {},
    policies,
    ...staffedBy(definition, peopleOf),
    names,
    ...patch,
  });
}

/** The fact the tests set on these Cases. */
export const fact = (attribute: string, value: Fact): CommandInput => ({
  command: "set-fact",
  attribute,
  value,
});
