import type {
  DefinitionSentences,
  Milestone,
  ProcessDefinition,
  Requirement,
  RuleTable,
} from "@ofrecord/schemas";
import { formResponseLabel } from "./evaluate/evidence.ts";
import type { References } from "./state.ts";
import {
  anyoneWith,
  bySlug,
  capitalize,
  count,
  describeApplicability,
  documentAsk,
  joinNames,
  renderLiteral,
  tableNames,
  theMilestone,
  theStage,
  WHEN_NEEDED,
  withArticle,
} from "./text.ts";

/** The names a policy's words read: Attributes and installed Apps, each by slug. */
interface PolicyNames {
  attributes: Readonly<Record<string, string>>;
  apps: Readonly<Record<string, string>>;
}

/**
 * Whom an assignment policy asks: "anyone with the Legal role", its members, a Party's people,
 * "the people invited for Subrecipient" (2), or an App by its name, "the app Expense sync"; "" for
 * none.
 */
const policyWords = (
  policy: Requirement["assignment"],
  conjunction: string,
  names: PolicyNames,
): string => {
  if ("role" in policy) return anyoneWith([policy.role]);
  if ("partyAttribute" in policy)
    return `the people invited for ${names.attributes[policy.partyAttribute] ?? policy.partyAttribute}`;
  if ("app" in policy) return `the app ${names.apps[policy.app] ?? policy.app}`;
  return joinNames(policy.members, conjunction);
};

/** Whom a requirement asks: "anyone with the Legal role", or its members; "" for none. */
export const askedWords = (r: Requirement, names: PolicyNames): string =>
  policyWords(r.assignment, "all" in r.satisfiedBy ? "and" : "or", names);

/**
 * A requirement's deadline after "due": "within 72 hours", or from a fact "6 months after Audit
 * accepted", with "from month end to month end" under `monthEnd` unless `onDay`, where a sentence
 * names the day it reaches, and `factDay` names the fact's own day beside it; undefined for none.
 */
export function deadlineWords(
  r: Requirement,
  attributes: Record<string, string>,
  onDay = false,
  factDay?: string,
): string | undefined {
  const from = r.deadlineFrom;
  if (!from) {
    if (r.deadlineBusinessDays !== undefined)
      return onDay ? undefined : `within ${count(r.deadlineBusinessDays, "business day")}`;
    return r.deadlineHours === undefined ? undefined : `within ${count(r.deadlineHours, "hour")}`;
  }
  return dayWords(from, attributes, onDay, factDay);
}

/**
 * A day counted from a fact: "3 months after Budget period start", "on Period of performance end",
 * with ", or the next business day" under `nextBusinessDay`, and the fact's own day after its name,
 * "3 months after Budget period start (30 June 2026)", when `factDay` is given; undefined for none.
 */
export function dayWords(
  from: Requirement["deadlineFrom"] | Requirement["opensFrom"],
  attributes: Record<string, string>,
  onDay = false,
  factDay?: string,
): string | undefined {
  if (!from) return undefined;
  const parts = [
    from.months ? count(from.months, "month") : "",
    from.days ? count(from.days, "day") : "",
  ].filter(Boolean);
  const ends = from.monthEnd && from.months && !onDay ? ", from month end to month end" : "";
  const rolls =
    "nextBusinessDay" in from && from.nextBusinessDay ? ", or the next business day" : "";
  const named = attributes[from.fact] ?? from.fact;
  const fact = factDay ? `${named} (${factDay})` : named;
  return parts.length ? `${joinNames(parts)} after ${fact}${ends}${rolls}` : `on ${fact}${rolls}`;
}

/**
 * A Process's reminders, after "Reminders come": "first after 1 business day, then every 2
 * business days, with a warning 1 business day before the deadline, at most 5 to each
 * assignment"; with a cap of 0, "never".
 */
export function remindersWords(r: NonNullable<ProcessDefinition["reminders"]>): string {
  if (r.max === 0) return "never";
  return [
    `first after ${count(r.firstAfterDays, "business day")}`,
    `then every ${count(r.everyDays, "business day")}`,
    r.warnBeforeDays > 0 &&
      `with a warning ${count(r.warnBeforeDays, "business day")} before the deadline`,
    r.max !== undefined && `at most ${r.max} to each assignment`,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * "escalated to anyone with the Finance lead role 36 hours after it is overdue", in days when the
 * hours are whole days, "30 days after"; undefined for none.
 */
export const escalationWords = (
  { escalation }: Requirement,
  names: PolicyNames,
): string | undefined =>
  escalation &&
  `escalated to ${policyWords(escalation.to, "or", names) || "no one"} ${escalation.afterHours % 24 ? count(escalation.afterHours, "hour") : count(escalation.afterHours / 24, "day")} after it is overdue`;

/** "added only when needed", with who may add it besides route holders. */
const discretionaryClause = (roles: string[] = []): string =>
  `${WHEN_NEEDED}${roles.length ? `, also by ${anyoneWith(roles)}` : ""}`;

/** The decisions a requirement needs: "a decision from each person asked", or "2 decisions". */
export const decisionsNeeded = ({ satisfiedBy: s }: Requirement): string =>
  "all" in s
    ? "a decision from each person asked"
    : count("atLeast" in s ? s.atLeast : 1, "decision");

/** A Requirement's or Milestone's name by id; where several definitions name a part, the last wins. */
function partNames(definitions: ProcessDefinition[]) {
  const names = new Map(definitions.flatMap((d) => d.requirements).map((r) => [r.id, r.name]));
  const milestones = new Map(definitions.flatMap((d) => d.milestones).map((m) => [m.id, m.name]));
  const milestone = (id: string) => {
    const name = milestones.get(id);
    return name === undefined ? id : theMilestone(name);
  };
  return { milestone, part: (id: string) => names.get(id) ?? milestone(id) };
}

const hitWords = {
  unique: "the one rule that matches",
  any: "the rules that match, which must agree",
  first: "the first rule that matches",
  collect: "every rule that matches",
};

/** What a rule table is, after its name: "a rule table giving Risk from Amount and Vendor by the first rule that matches". */
export const tableClauses = (t: RuleTable, attributes: Record<string, string>): string =>
  `a rule table giving ${t.output.name} from ${joinNames(t.inputs.map((i) => attributes[i.attribute] ?? i.attribute))} by ${hitWords[t.hit ?? "unique"]}${t.output.otherwise === undefined ? "" : `, or ${renderLiteral(t.output.otherwise)} when none matches`}`;

type SentenceReferences = Pick<
  References,
  "policies" | "attributes" | "documentTypes" | "formFields" | "apps"
>;

/** What a definition's sentences name: the references by slug, and the parts by id. */
export const sentenceNames = (
  references: SentenceReferences,
  definitions: ProcessDefinition[],
) => ({
  policies: bySlug(references.policies),
  types: bySlug(references.documentTypes),
  attributes: bySlug(references.attributes),
  apps: bySlug(references.apps ?? []),
  forms: bySlug(references.formFields ?? []),
  tables: tableNames(definitions.flatMap((d) => d.tables ?? [])),
  ...partNames(definitions),
});
type SentenceNames = ReturnType<typeof sentenceNames>;

const parts = (names: SentenceNames, ids: string[], conjunction?: string) =>
  joinNames([...new Set(ids)].map(names.part), conjunction);

/**
 * Who may not decide it: "by someone other than whoever submitted the case or decided Quote and
 * justification"; false when no rule says.
 */
function separationWords(r: Requirement, names: SentenceNames): string | false {
  const did = [
    ...(r.distinctFromSubmitter ? ["submitted the case"] : []),
    ...(r.distinctFrom?.length ? [`decided ${parts(names, r.distinctFrom, "or")}`] : []),
  ];
  return did.length > 0 && `by someone other than whoever ${did.join(" or ")}`;
}

/**
 * Who is asked when separation of duties leaves too few: "asking anyone with the Finance lead role
 * when that leaves no one to decide it"; undefined without a fallback.
 */
export const fallbackWords = ({ fallback }: Requirement, names: PolicyNames): string | undefined =>
  fallback &&
  `asking ${policyWords(fallback, "or", names) || "no one"} when separation of duties leaves no one to decide it`;
/** `words` after `word`, or nothing when there are none. */
const after = (word: string, words: string | undefined) => words && `${word} ${words}`;

/**
 * The documents a requirement asks for, "the quote", "2 policy documents", and those it takes
 * without asking (`min` 0, wave 7), "a justification".
 */
function documentWords(r: Requirement, names: SentenceNames) {
  const entries = r.requires?.documents ?? [];
  return {
    asked: entries
      .filter((e) => e.min !== 0)
      .map((e) => {
        const { label, asks } = documentAsk(e, names.types);
        return asks === label ? `the ${label}` : asks;
      }),
    optional: entries
      .filter((e) => e.min === 0)
      .map((e) => withArticle(documentAsk(e, names.types).label)),
  };
}

/**
 * The outcomes of its own that do more than complete it, said last, so the sentence says what a
 * decider can do (wave 7, authoring A21): "Reject rejects the case"; a veto holds what requires the
 * step and leaves the case open, "Withdraw blocks the Approved milestone until overridden".
 */
function endingWords(
  r: Requirement,
  names: SentenceNames,
  milestones: readonly Milestone[],
): string | undefined {
  const blocked = milestones.filter((m) => m.requires.includes(r.id)).map((m) => m.id);
  const ending = (r.outcomes ?? []).flatMap((o) =>
    o.effect === "rejects"
      ? [`${o.name} rejects the case`]
      : o.effect === "vetoes"
        ? [
            blocked.length
              ? `${o.name} blocks ${joinNames(blocked.map(names.milestone))} until overridden`
              : `${o.name} vetoes it until overridden`,
          ]
        : [],
  );
  return ending.length ? joinNames(ending) : undefined;
}

/**
 * What a requirement is, after its name: "an approval by anyone with the Approver role, after
 * Budget review"; then, after a semicolon, what its outcomes do beyond completing it, read against
 * `milestones`, its definition's.
 */
export function requirementClauses(
  r: Requirement,
  names: SentenceNames,
  milestones: readonly Milestone[] = [],
): string {
  const who = askedWords(r, names);
  const several =
    "all" in r.satisfiedBy || ("atLeast" in r.satisfiedBy && r.satisfiedBy.atLeast > 1);
  const { asked: documents, optional } = documentWords(r, names);
  const asked = [
    ...documents,
    ...(r.requires?.forms ?? []).map((f) => `the ${formResponseLabel(names, f)}`),
    ...(r.requires?.evidence
      ? [count(r.requires.evidence.min, "piece of evidence", "pieces of evidence")]
      : []),
  ];
  const clauses = [
    who ? `${withArticle(r.kind)} by ${who}` : `${withArticle(r.kind)}, with no one asked`,
    several && `needing ${decisionsNeeded(r)}`,
    r.dependsOn?.length && `after ${parts(names, r.dependsOn)}`,
    r.appliesWhen && `when ${describeApplicability(r.appliesWhen, names)}`,
    asked.length > 0 && `asking for ${joinNames(asked)}`,
    optional.length > 0 && `taking ${joinNames(optional)} if one is added`,
    r.cites?.length && `under ${joinNames(r.cites.map((p) => names.policies[p] ?? p))}`,
    separationWords(r, names),
    fallbackWords(r, names),
    after("opening", dayWords(r.opensFrom, names.attributes)),
    after("due", deadlineWords(r, names.attributes)),
    escalationWords(r, names),
    r.enforcement !== "standard" && r.enforcement,
    r.discretionary && discretionaryClause(r.plannableBy),
    r.requireAccessCode && "with an access code",
  ]
    .filter(Boolean)
    .join(", ");
  const ending = endingWords(r, names, milestones);
  return ending ? `${clauses}; ${ending}` : clauses;
}

/**
 * One sentence for each Requirement, Stage, Milestone, and rule table of a definition, by id, naming what each
 * refers to as `references` name it: what the process editor's cards and a version's page read.
 */
export function definitionSentences(
  d: ProcessDefinition,
  references: SentenceReferences,
): DefinitionSentences {
  const names = sentenceNames(references, [d]);
  const { milestone } = names;
  return {
    requirements: Object.fromEntries(
      d.requirements.map((r) => [
        r.id,
        `${r.name}: ${requirementClauses(r, names, d.milestones)}.`,
      ]),
    ),
    stages: Object.fromEntries(
      (d.stages ?? []).map((s) => [
        s.id,
        `${capitalize(theStage(s.name))} begins ${s.entersWhen ? `at ${milestone(s.entersWhen)}` : "when the case starts"} and completes at ${milestone(s.completesAt)}.`,
      ]),
    ),
    milestones: Object.fromEntries(
      d.milestones.map((m) => {
        const requires = m.requires.length
          ? `requires ${parts(names, m.requires)}`
          : "requires nothing";
        return [m.id, `${m.name} ${requires}${m.final ? ` and ends the case as ${m.final}` : ""}.`];
      }),
    ),
    ...(d.tables && {
      tables: Object.fromEntries(
        d.tables.map((t) => [t.id, `${t.name}: ${tableClauses(t, names.attributes)}.`]),
      ),
    }),
  };
}
