import type {
  Applicability,
  Finding,
  Literal,
  ProcessDefinition,
  Requirement,
  RuleTable,
  UnaryTests,
  VerificationReport,
} from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { attributeReferences } from "./attribute-references.ts";
import { checksOf } from "./checks.ts";
import { calendarSum, lastOf } from "./dates.ts";
import {
  ancestors,
  findCycle,
  graph,
  isRequirementNode,
  isSatisfying,
  leaves,
  milestoneNode,
  type Node,
  type Normalized,
  type NormalizedRequirement,
  nodeId,
  normalize,
  requirementNode,
} from "./definition.ts";
import { literalsOf } from "./evaluate/applicability.ts";
import { isConditionPart } from "./evaluate/conditions.ts";
import { conditionSubject, findings } from "./findings.ts";
import { separated, sodPartners, staffing, staffingFindings } from "./staffing.ts";
import type { References } from "./state.ts";
import {
  bySlug,
  canonical,
  count,
  describeApplicability,
  documentAsk,
  literalType,
  tableNames,
} from "./text.ts";
import { checkFindings } from "./verify-checks.ts";
import { attributeOf, literalMatchesType, satisfiable, tableRuleFindings } from "./verify-rules.ts";

/**
 * How a member email is matched: without regard to case. `verify` checks named members this way and
 * the service's eligibility resolver matches them this way.
 */
export const memberKey = (email: string): string => email.toLowerCase();

/** The archived Forms and Policies a definition may not name (wave 7, review B1). */
const archivedOf = (references: References) => new Set(references.archived ?? []);

/** The values of `values` that `known` lacks, in their order. */
const missing = (values: Iterable<string>, known: ReadonlySet<string>): string[] =>
  [...values].filter((v) => !known.has(v));

/** The slugs of the Policies a definition may cite. */
const policySlugs = (references: References) => new Set(references.policies.map((p) => p.slug));

/**
 * Every id and slug a definition names that does not exist: the intake Form, then each
 * Requirement's references in its fields' order, then each Stage's, each Milestone's, and impact's.
 */
function referenceFindings(n: Normalized, references: References): Finding[] {
  const policies = policySlugs(references);
  const documentTypes = new Set(references.documentTypes.map((d) => d.slug));
  const forms = new Set(references.forms);
  const roles = new Set(references.roles);
  const requirementIds = new Set(n.order);
  const milestoneIds = new Set(n.milestones.keys());
  const dependencies = new Set([...requirementIds, ...milestoneIds]);
  const d = n.definition;
  const archived = archivedOf(references);
  const named = (r: NormalizedRequirement) => [
    ...missing(r.dependsOn ?? [], dependencies),
    ...unknownNamed(r.assignment, references),
    ...missing(r.cites ?? [], policies),
    ...missing(
      (r.requires?.documents ?? []).map((doc) => doc.type),
      documentTypes,
    ),
    ...missing(r.requires?.forms ?? [], forms),
    ...missing(r.plannableBy ?? [], roles),
    ...missing(r.distinctFrom ?? [], requirementIds),
    ...missing(
      r.outcomes.flatMap((o) => o.returns),
      requirementIds,
    ),
  ];
  return [
    ...missing([d.intake], forms).map((form) =>
      findings.unknownReference(d.name, form, undefined, archived.has(form)),
    ),
    ...[...n.requirements.values()].flatMap((r) =>
      named(r).map((name) => findings.unknownReference(r.name, name, r.id, archived.has(name))),
    ),
    ...[...n.stages.values()].flatMap((s) => [
      ...[
        ...missing(s.requirements, requirementIds),
        ...missing(s.entersWhen ? [s.entersWhen] : [], milestoneIds),
      ].map((id) => findings.unknownReference(s.name, id)),
      ...(milestoneIds.has(s.completesAt) ? [] : [findings.unknownCompletion(s.name)]),
    ]),
    ...[...n.milestones.values()].flatMap((m) =>
      missing(m.requires, requirementIds).map((id) => findings.unknownReference(m.name, id)),
    ),
    ...missing(Object.keys(d.impact?.perRequirement ?? {}), requirementIds).map((id) =>
      findings.unknownReference(d.name, id),
    ),
  ];
}

/** Whether whom the assignment asks can satisfy its rule: someone named, enough of them, no role under `all`. */
function assignmentFindings(r: NormalizedRequirement): Finding[] {
  const unsatisfiable = (why: string) => [findings.unsatisfiable(r.name, why, r.id)];
  if ("members" in r.assignment) {
    const distinct = new Set(r.assignment.members.map(memberKey)).size;
    if (distinct === 0) return unsatisfiable("no one is asked to decide it");
    if ("atLeast" in r.satisfiedBy && r.satisfiedBy.atLeast > distinct)
      return unsatisfiable(
        `it asks for ${count(r.satisfiedBy.atLeast, "decision")} but names ${count(distinct, "person", "people")}`,
      );
  } else if ("role" in r.assignment) {
    if (r.assignment.role.trim() === "") return unsatisfiable("no one is asked to decide it");
    if ("all" in r.satisfiedBy)
      return unsatisfiable(
        "everyone designated must decide it, but a role names no one in particular",
      );
  } else if ("app" in r.assignment) return appFindings(r);
  return [];
}

/** An App decides only a submission or acknowledgement, and alone (ADR 0014, section 1). */
function appFindings(r: NormalizedRequirement): Finding[] {
  if (isJudgement(r.kind)) return [findings.nonHumanJudgement(r.name, r.id, r.kind)];
  if ("atLeast" in r.satisfiedBy && r.satisfiedBy.atLeast > 1)
    return [
      findings.unsatisfiable(
        r.name,
        `it asks for ${count(r.satisfiedBy.atLeast, "decision")} but names one app`,
        r.id,
      ),
    ];
  return [];
}

/** An Outcome that satisfies, and each Return naming another Requirement. */
const outcomeFindings = (r: NormalizedRequirement): Finding[] => [
  ...(r.outcomes.some((o) => isSatisfying(o.effect))
    ? []
    : [findings.neverSatisfies(r.name, r.id)]),
  ...r.outcomes.flatMap((o) => {
    if (o.effect !== "returns") return [];
    if (o.returns.includes(r.id)) return [findings.returnSelf(r.name, r.id)];
    return o.returns.length === 0 ? [findings.returnEmpty(r.name, r.id)] : [];
  }),
];

/** Document entries told apart by neither role nor type: a role tells them apart whatever their types; without one, the type must. */
function duplicateRoleFindings(r: NormalizedRequirement, references: References): Finding[] {
  const documents = r.requires?.documents ?? [];
  const keys = documents.map((doc) => (doc.role ? `role:${doc.role}` : `type:${doc.type}`));
  return documents.flatMap((doc, i) =>
    keys.indexOf(keys[i] as string) < i
      ? [
          findings.duplicateDocumentRole(
            r.name,
            documentAsk(doc, bySlug(references.documentTypes)).label,
            r.id,
          ),
        ]
      : [],
  );
}

function requirementFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] {
  const stages = [...n.stages.values()].filter((s) => s.requirements.includes(r.id));
  return [
    ...assignmentFindings(r),
    ...outcomeFindings(r),
    ...duplicateRoleFindings(r, references),
    ...partyFindings(r, n, references),
    ...deadlineFindings(r, references),
    ...escalationFindings(r, references),
    ...fallbackFindings(r, n, references),
    ...conditionFindings(r, n, references),
    ...((r.distinctFrom ?? []).includes(r.id) ? [findings.sodSelfReference(r.name, r.id)] : []),
    ...(isJudgement(r.kind) && !r.distinctFromSubmitter
      ? [findings.sodSubmitter(r.name, r.id)]
      : []),
    ...(r.plannableBy?.length && !r.discretionary
      ? [findings.plannableNotDiscretionary(r.name, r.id)]
      : []),
    ...(stages.length > 1 ? [findings.stageMembership(r.name, r.id)] : []),
    ...applicabilityFindings(r, references),
    ...contradictionFindings(r, n, references),
  ];
}

/**
 * Whether a condition names only Attributes and tables that exist, with literals of their types:
 * otherwise its own finding says so, and whether it can apply is not said again (review N2).
 */
const conditionSound = (r: NormalizedRequirement, references: References) =>
  r.reads.every((slug) => attributeOf(references, slug)) &&
  applicabilityFindings(r, references).length === 0;

/**
 * `never-applies` for a condition no facts meet, pointing at each Milestone that requires the step
 * too (wave 7, authoring B2; it replaces `unreachable-milestone`, so the cause is said once).
 */
function contradictionFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] {
  if (!r.appliesWhen || !conditionSound(r, references) || satisfiable(r, references)) return [];
  const milestones = [...n.milestones.values()].filter((m) => m.requires.includes(r.id));
  return [
    findings.neverApplies(
      r,
      describeApplicability(r.appliesWhen, namesOf(n, references)),
      milestones.map((m) => m.id),
    ),
  ];
}

/** The names a condition's sentence says its Attributes and tables by. */
const namesOf = (n: Normalized, references: References) => ({
  attributes: bySlug(references.attributes),
  tables: tableNames(n.definition.tables),
});

/**
 * What a case started from the intake holds, or is given without a person, by Attribute slug (wave
 * 7, authoring B2): what the intake Form's current fields save to, the Attributes with a default,
 * and those the single audit watch fills where it starts this Process (review S4). A Process's own
 * Attributes are not among them: they are set on a case by hand. Undefined when the intake Form's
 * fields are not known.
 */
export function startsWith(d: ProcessDefinition, references: References) {
  const intake = references.formFields?.find((f) => f.slug === d.intake);
  if (!intake) return undefined;
  const slugs = new Set([
    ...intake.fields.flatMap((f) => (f.attribute ? [f.attribute] : [])),
    ...references.attributes.filter((a) => a.hasDefault || a.watched).map((a) => a.slug),
  ]);
  return { intake: intake.name, slugs };
}

/**
 * Of `candidates`, those that alone would let the condition apply with the rest of `unset` still
 * not set (review S3); all of them when no one alone does.
 */
function decisive(
  r: NormalizedRequirement,
  references: References,
  unset: string[],
  candidates: string[],
) {
  const alone = candidates.filter((slug) =>
    satisfiable(r, references, new Set(unset.filter((s) => s !== slug))),
  );
  return alone.length ? alone : candidates;
}

/**
 * Whether a step that is on every case can apply, read from what the case starts with (wave 7,
 * authoring B2): `never-applies` when it cannot while the Record's facts nothing fills are not set;
 * the warning `set-on-case` when it can only once a fact of the Process's own is set on the case
 * (review S5). A step added only when needed is added once its facts may be set, so it is left out
 * (review B2), as is a condition that never holds or names what does not exist.
 */
function skipFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
  filled: ReadonlySet<string>,
  intake: string,
): Finding[] {
  const unset = r.reads.filter((slug) => attributeOf(references, slug) && !filled.has(slug));
  if (!unset.length || !conditionSound(r, references) || !satisfiable(r, references)) return [];
  if (satisfiable(r, references, new Set(unset))) return [];
  const name = (slug: string) => attributeName(slug, references);
  const record = unset.filter((slug) => !attributeOf(references, slug)?.own);
  if (!satisfiable(r, references, new Set(record)))
    return [
      findings.neverAppliesUnfilled({
        requirement: r,
        sentence: describeApplicability(r.appliesWhen as Applicability, namesOf(n, references)),
        attributes: decisive(r, references, record, record).map(name),
        intake,
      }),
    ];
  const own = unset.filter((slug) => !record.includes(slug));
  return [findings.setOnCase(r, decisive(r, references, unset, own).map(name))];
}

/**
 * The steps a case started from the intake skips or stalls on (wave 7, authoring B2): a condition
 * that holds only once a fact nothing fills is set, and a party's people asked when nothing fills
 * the party, which is said once where the step's condition already needs the party.
 */
function startFindings(n: Normalized, references: References): Finding[] {
  const start = startsWith(n.definition, references);
  if (!start) return [];
  return [...n.requirements.values()].flatMap((r) => {
    if (r.discretionary) return [];
    const skipped = skipFindings(r, n, references, start.slugs, start.intake);
    const party = "partyAttribute" in r.assignment ? r.assignment.partyAttribute : undefined;
    const a = party ? attributeOf(references, party) : undefined;
    if (!a || start.slugs.has(a.slug) || skipped.some((f) => f.level === "blocking"))
      return skipped;
    return [
      ...skipped,
      a.own
        ? findings.partySetOnCase(r, a.name)
        : findings.unsatisfiableParty({ requirement: r, attribute: a.name, intake: start.intake }),
    ];
  });
}

/** `test-type-mismatch` for the first literal of the wrong type, as `item` compares `what`. */
const mismatch = (wrong: Literal[], item: string, what: string, id?: string): Finding[] =>
  wrong.slice(0, 1).map((l) => findings.testTypeMismatch(item, what, literalType(l), id));

/**
 * What a requirement's applicability names: tables that exist, literals of each Attribute's type,
 * and of a type its table gives. An Attribute that does not exist is `attributeFindings`'.
 */
function applicabilityFindings(r: NormalizedRequirement, references: References): Finding[] {
  return leaves(r.appliesWhen).flatMap((x) => {
    if ("table" in x) {
      const table = r.tables.find((t) => t.id === x.table);
      if (!table) return [findings.unknownReference(r.name, x.table, r.id)];
      const gives = [...table.rules.map((rule) => rule.result), table.output.otherwise ?? null];
      const types = gives.filter((l) => l !== null).map(literalType);
      const wrong = literalsOf(x.is).filter((l) => l !== null && !types.includes(literalType(l)));
      return mismatch(wrong, r.name, table.name, r.id);
    }
    const attribute = attributeOf(references, x.attribute);
    if (!attribute) return [];
    const wrong = literalsOf(x.is).filter((l) => !literalMatchesType(l, attribute.type));
    return mismatch(wrong, r.name, attribute.name, r.id);
  });
}

/**
 * What a rule table names (docs/process-definition.md, Verification): its Policies exist, and every
 * declared value and rule entry of an input fits its type, said once per input. An input that does
 * not exist is `attributeFindings`'.
 */
function tableFindings(t: RuleTable, references: References): Finding[] {
  return [
    ...missing(t.cites ?? [], policySlugs(references)).map((p) =>
      findings.unknownReference(t.name, p),
    ),
    ...t.inputs.flatMap((input, j) => {
      const attribute = attributeOf(references, input.attribute);
      if (!attribute) return [];
      const cells = [input.values ?? [], ...t.rules.map((rule) => rule.when[j] as UnaryTests)];
      const wrong = cells.flatMap(literalsOf).filter((l) => !literalMatchesType(l, attribute.type));
      return mismatch(wrong, t.name, attribute.name);
    }),
  ];
}

/**
 * What asking a Party's people needs (2; docs/process-definition.md, Verification): an Attribute that
 * names a Party, for the Requirement or a Condition's owner, never a Condition's verifier; and for the
 * Requirement, a submission or acknowledgement any one of them settles, with neither a sign-in nor a
 * Check that holds the submit, since they never sign in and their page shows no Check.
 */
function partyFindings(r: NormalizedRequirement, n: Normalized, references: References): Finding[] {
  const conditions = r.outcomes.flatMap((o) => (o.condition ? [{ o, c: o.condition }] : []));
  const out = [
    ...[r.assignment, ...conditions.map(({ c }) => c.owner)].flatMap((p) => {
      const a = "partyAttribute" in p ? attributeOf(references, p.partyAttribute) : undefined;
      return a && !a.party ? [findings.partyAttributeNotParty(r.name, a.name, r.id)] : [];
    }),
    ...conditions.flatMap(({ o, c }) =>
      "partyAttribute" in c.verifier
        ? [
            findings.partyAttributeVerifier(
              r.name,
              attributeName(c.verifier.partyAttribute, references),
              r.id,
              o.name,
            ),
          ]
        : [],
    ),
  ];
  if (!("partyAttribute" in r.assignment))
    return r.requireAccessCode ? [...out, findings.accessCodeNotParty(r.name, r.id)] : out;
  const name = attributeName(r.assignment.partyAttribute, references);
  const asked = r.requires?.documents?.map((d) => d.type) ?? [];
  const held = [
    ...(r.checks ?? []),
    ...(n.definition.documentTypes ?? []).flatMap((t) => (asked.includes(t.type) ? t.checks : [])),
  ].filter((c) => c.setting !== "advise");
  return [
    ...out,
    ...(isJudgement(r.kind) ? [findings.partyAttributeJudgement(r.name, name, r.id, r.kind)] : []),
    ...("any" in r.satisfiedBy ? [] : [findings.partyAttributeSatisfaction(r.name, name, r.id)]),
    ...(r.requireSignIn ? [findings.partyAttributeSignIn(r.name, name, r.id)] : []),
    ...held.map((c) => findings.partyAttributeHeldCheck(r.name, name, r.id, c.name)),
  ];
}

/**
 * Reminders that come after the deadline they are for: the first is due after a Requirement's
 * shortest deadline in business days, so it never comes before it.
 */
function reminderFindings(n: Normalized, requirements: NormalizedRequirement[]): Finding[] {
  const first = n.definition.reminders?.firstAfterDays;
  if (first === undefined || n.definition.reminders?.max === 0) return [];
  return requirements
    .filter((r) => r.deadlineBusinessDays !== undefined && first >= r.deadlineBusinessDays)
    .map((r) => findings.reminderAfterDeadline(r.name, r.id));
}

/** The name of the Attribute a slug names, or the slug. */
const attributeName = (slug: string, references: References): string =>
  attributeOf(references, slug)?.name ?? slug;

/** How many kinds of deadline a Requirement sets: hours, business days, a fact. */
const deadlineKinds = (
  r: Partial<
    Pick<NormalizedRequirement, "deadlineHours" | "deadlineBusinessDays" | "deadlineFrom">
  >,
): number =>
  [r.deadlineHours, r.deadlineBusinessDays, r.deadlineFrom].filter((x) => x !== undefined).length;

/**
 * What a day counted from a fact needs: a `date` Attribute. A fact that does not exist is
 * `attributeFindings`'.
 */
function countedFindings(
  of: "deadline" | "opens",
  from: NormalizedRequirement["deadlineFrom"],
  r: NormalizedRequirement,
  references: References,
): Finding[] {
  const attribute = from && attributeOf(references, from.fact);
  return attribute && (attribute.type !== "date" || attribute.multiValue)
    ? [findings.factType(of, r.name, attribute.name, r.id, attribute.multiValue === true)]
    : [];
}

type Counted = NonNullable<NormalizedRequirement["opensFrom"]>;

/**
 * Whether an opening counted from one fact falls after a deadline counted from it on any start day
 * (2). The calendar repeats every 400 years, so one Gregorian cycle is swept, each of its 4,800
 * months from the 1st and from the 28th to its last day. `addCalendar` clamps a start day only above
 * the 28th and keeps a month's end only from its last day, so a start on the 2nd to the 27th moves
 * both counts by the same days as the 1st does, and the sweep is exact.
 */
function opensLate(opens: Counted, due: Counted): boolean {
  const offsets = (c: Counted) => [c.months ?? 0, c.days ?? 0, c.monthEnd ?? false];
  const key = JSON.stringify([offsets(opens), offsets(due)]);
  let late = swept.get(key);
  if (late === undefined) {
    if (swept.size >= 1000) swept.clear();
    late = sweep(opens, due);
    swept.set(key, late);
  }
  return late;
}

/**
 * `opensLate`'s answers by the two counts' offsets, which are all it depends on: the sweep takes
 * milliseconds, and `verify` runs on every add-requirement and inside save transactions.
 */
const swept = new Map<string, boolean>();

function sweep(opens: Counted, due: Counted): boolean {
  const at = (month: number, day: number, c: Counted) =>
    calendarSum(2000, month, day, c.months ?? 0, c.days ?? 0, c.monthEnd);
  for (let month = 0; month < 4800; month++) {
    const last = lastOf(2000, month);
    for (let day = 1; day <= last; day = day === 1 ? 28 : day + 1)
      if (at(month, day, opens) > at(month, day, due)) return true;
  }
  return false;
}

/**
 * A deadline and an opening day counted from facts, a deadline that adds time, no second deadline,
 * and no opening after the deadline from one fact on any day the calendar counts differently (2).
 * Days counted from different facts are not compared, since their order is the values'.
 */
function deadlineFindings(r: NormalizedRequirement, references: References): Finding[] {
  const [due, opens] = [r.deadlineFrom, r.opensFrom];
  const kinds = deadlineKinds(r);
  return [
    ...(kinds > 1 ? [findings.deadlineTwice(r.name, r.id)] : []),
    // A review or approval with none can wait forever, which is said.
    ...(kinds === 0 && isJudgement(r.kind) ? [findings.reviewWithoutDeadline(r.name, r.id)] : []),
    ...countedFindings("deadline", due, r, references),
    ...countedFindings("opens", opens, r, references),
    ...(due && !due.months && !due.days
      ? [findings.deadlineEmpty(r.name, attributeName(due.fact, references), r.id)]
      : []),
    ...(due && opens && due.fact === opens.fact && opensLate(opens, due)
      ? [findings.opensAfterDeadline(r.name, r.id)]
      : []),
  ];
}

/** Whom an assignment policy names, compared as verification matches members: without regard to case. */
const policyKey = (p: NormalizedRequirement["assignment"]): string => {
  if ("role" in p) return `role:${p.role}`;
  if ("partyAttribute" in p) return `party:${p.partyAttribute}`;
  if ("app" in p) return `app:${p.app}`;
  return `members:${[...new Set(p.members.map(memberKey))].sort(byCodeUnit)}`;
};

/** What an escalation needs: a deadline, a rule anyone it adds can decide under, and new people who exist. */
function escalationFindings(
  r: Pick<NormalizedRequirement, "name" | "id" | "escalation" | "satisfiedBy" | "assignment"> &
    Partial<Pick<NormalizedRequirement, "deadlineFrom" | "deadlineHours" | "deadlineBusinessDays">>,
  references: References,
): Finding[] {
  const to = r.escalation?.to;
  if (!to) return [];
  const out: Finding[] = [];
  if (deadlineKinds(r) === 0) out.push(findings.escalationWithoutDeadline(r.name, r.id));
  if ("all" in r.satisfiedBy) out.push(findings.escalationUnderAll(r.name, r.id));
  if (policyKey(to) === policyKey(r.assignment)) out.push(findings.escalationToSame(r.name, r.id));
  return [...out, ...addedPolicyFindings(r, to, references, "escalation")];
}

/**
 * Who an escalation or a fallback adds must be someone in the organization who exists: never a
 * Party's people, never an unknown Role or Member, never no one.
 */
function addedPolicyFindings(
  r: Pick<NormalizedRequirement, "name" | "id">,
  to: NonNullable<NormalizedRequirement["fallback"]>,
  references: References,
  which: "escalation" | "fallback",
): Finding[] {
  if ("partyAttribute" in to) {
    const party = attributeName(to.partyAttribute, references);
    const finding =
      which === "escalation" ? findings.partyAttributeEscalation : findings.partyAttributeFallback;
    return [finding(r.name, party, r.id)];
  }
  const out = unknownNamed(to, references).map((x) => findings.unknownReference(r.name, x, r.id));
  if ("members" in to && to.members.length === 0)
    out.push(findings.unsatisfiable(r.name, `its ${which} asks no one`, r.id));
  return out;
}

/**
 * What a fallback needs (docs/process-definition.md, Separation of duties): a rule of separation it
 * can follow, a rule anyone it adds can decide under, and new people who exist in the organization.
 */
function fallbackFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] {
  const to = r.fallback;
  // No silent default: a review or approval separation of duties could leave unstaffed says so,
  // counted against today's membership where it was read (wave 7, AU-8).
  if (!to)
    return (
      staffingFindings(r, n, references) ??
      (isJudgement(r.kind) && separated(r, n) ? [findings.fallbackMissing(r.name, r.id)] : [])
    );
  const out: Finding[] = [];
  if (!separated(r, n)) out.push(findings.fallbackWithoutSeparation(r.name, r.id));
  if ("all" in r.satisfiedBy) out.push(findings.fallbackUnderAll(r.name, r.id));
  if (policyKey(to) === policyKey(r.assignment)) out.push(findings.fallbackToSame(r.name, r.id));
  return [...out, ...addedPolicyFindings(r, to, references, "fallback")];
}

/**
 * What each Outcome that sets a condition needs (2; docs/process-definition.md, Conditions): a
 * `condition`, a Milestone it blocks that exists, and an owner and a verifier who exist.
 */
function conditionFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] {
  return r.outcomes.flatMap((o) => outcomeConditionFindings(o, r, n, references));
}

type NormalizedOutcome = NormalizedRequirement["outcomes"][number];

/** One Outcome's: a condition only where it sets one, and what that condition names exists. */
function outcomeConditionFindings(
  o: NormalizedOutcome,
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] {
  if (o.effect !== "satisfies_with_condition")
    return o.condition ? [findings.conditionUnused(o.name, r.name, r.id)] : [];
  const c = o.condition;
  if (!c) return [findings.conditionMissing(o.name, r.name, r.id)];
  const miss = (name: string) => findings.unknownReference(r.name, name, r.id);
  const blocked = "milestone" in c.blocks && !n.milestones.has(c.blocks.milestone);
  return [
    ...(blocked && "milestone" in c.blocks ? [miss(c.blocks.milestone)] : []),
    ...[c.owner, c.verifier].flatMap((p) => unknownNamed(p, references).map(miss)),
    ...escalationFindings(conditionOwner(o, r, c), references),
  ];
}

/** The owner's Requirement, which escalates as an authored one does, named by the Outcome that sets it. */
const conditionOwner = (
  o: NormalizedOutcome,
  r: NormalizedRequirement,
  c: NonNullable<NormalizedOutcome["condition"]>,
) => ({
  id: r.id,
  name: conditionSubject(o.name, r.name),
  satisfiedBy: { any: true as const },
  assignment: c.owner,
  ...(c.deadlineDays ? { deadlineHours: c.deadlineDays * 24 } : {}),
  ...(c.escalation ? { escalation: c.escalation } : {}),
});

/**
 * The Role or the Members an assignment policy names that do not exist; a Party's Attribute is
 * `attributeFindings`'.
 */
function unknownNamed(policy: NormalizedRequirement["assignment"], references: References) {
  if ("role" in policy) return references.roles.includes(policy.role) ? [] : [policy.role];
  // A Party's Attribute is `attributeFindings`'; an App is one installed when the Case starts.
  if ("partyAttribute" in policy || "app" in policy) return [];
  const known = new Set(references.members.map(memberKey));
  return policy.members.filter((m) => !known.has(memberKey(m)));
}

/** Each separation-of-duties partner that the dependencies do not order before `r`. */
function sodOrderFindings(
  r: NormalizedRequirement,
  n: Normalized,
  edges: ReturnType<typeof graph>,
): Finding[] {
  const before = ancestors(edges, requirementNode(r.id));
  return sodPartners(r, n)
    .filter((other) => !before.has(requirementNode(other.id)))
    .map((other) => findings.sodUnordered({ requirement: r, other }));
}

/** Each Requirement a Milestone requires that is discretionary; one that never applies is `never-applies`. */
const milestoneFindings = (n: Normalized): Finding[] =>
  [...n.milestones.values()].flatMap((m) =>
    m.requires.flatMap((id) => {
      const r = n.requirements.get(id);
      return r?.discretionary
        ? [findings.milestoneRequiresDiscretionary({ milestone: m, requirement: r })]
        : [];
    }),
  );

/**
 * Whether a case can end, and whether each final approved Milestone requires every mandatory
 * Requirement, through its listed Requirements' dependencies too; each one every such Milestone
 * holds is said to hold.
 */
function endingFindings(n: Normalized, edges: ReturnType<typeof graph>): Finding[] {
  const finals = [...n.milestones.values()].filter((m) => m.final);
  const requirements = [...n.requirements.values()];
  const rejects = requirements.some((r) => r.outcomes.some((o) => o.effect === "rejects"));
  const approved = finals.filter((m) => m.final === "approved");
  const mandatory = requirements.filter((r) => r.enforcement !== "standard" && !r.discretionary);
  const bypasses = approved.flatMap((m) => {
    const covered = new Set<string>(m.requires);
    for (const node of ancestors(edges, milestoneNode(m.id)))
      if (isRequirementNode(node)) covered.add(nodeId(node));
    return mandatory
      .filter((r) => !covered.has(r.id))
      .map((r) => ({ milestone: m, requirement: r, enforcement: r.enforcement }));
  });
  // A step whose waits take in all a final milestone requires opens once the case has ended.
  const late = requirements.flatMap((r) => {
    const before = ancestors(edges, requirementNode(r.id));
    const ended = finals.find(
      (m) =>
        before.has(milestoneNode(m.id)) ||
        (m.requires.length > 0 && m.requires.every((id) => before.has(requirementNode(id)))),
    );
    return ended ? [{ milestone: ended, requirement: r }] : [];
  });
  const holding = approved.length
    ? mandatory.filter((r) => !bypasses.some((b) => b.requirement === r))
    : [];
  return [
    ...(finals.length === 0 && !rejects ? [findings.noFinal()] : []),
    ...bypasses.map(findings.mandatoryBypass),
    ...late.map(findings.opensAfterEnd),
    ...holding.map((r) => findings.mandatoryHolds(r.name, r.id)),
  ];
}

function structureFindings(n: Normalized, references: References): Finding[] {
  const edges = graph(n);
  const cycle = findCycle(edges);
  const requirements = [...n.requirements.values()];
  const names = namesOf(n, references);
  const policyNames = bySlug(references.policies);
  return [
    ...(cycle ? [cycleFinding(cycle, n)] : []),
    ...requirements.flatMap((r) => sodOrderFindings(r, n, edges)),
    // Said once while some separated review or approval is not counted against membership (AU-8).
    ...(requirements.some((r) => separated(r, n) && !staffing(r, n, references))
      ? [findings.sodUnverified()]
      : []),
    ...reminderFindings(n, requirements),
    ...milestoneFindings(n),
    ...endingFindings(n, edges),
    ...requirements.flatMap((r) =>
      r.appliesWhen
        ? [
            findings.applicabilityExplained(
              r.name,
              describeApplicability(r.appliesWhen, names),
              (r.cites ?? []).map((p) => policyNames[p] ?? p),
              r.id,
            ),
          ]
        : [],
    ),
  ];
}

/** Names the smallest node in the cycle and the one it waits for; a cycle of one waits for itself. */
function cycleFinding(cycle: Node[], n: Normalized): Finding {
  const name = (node: Node) =>
    isRequirementNode(node)
      ? (n.requirements.get(nodeId(node))?.name ?? nodeId(node))
      : (n.milestones.get(nodeId(node))?.name ?? nodeId(node));
  const ids = cycle.filter(isRequirementNode).map(nodeId);
  const first = cycle[0] as Node;
  if (cycle.length === 1) return findings.dependencyCycle(name(first), name(first), ids);
  const start = cycle.indexOf([...cycle].sort(byCodeUnit)[0] as Node);
  const a = cycle[start] as Node;
  const b = cycle[(start + 1) % cycle.length] as Node;
  return findings.dependencyCycle(name(a), name(b), ids);
}

const levelRank = { blocking: 0, warning: 1, ok: 2 } as const;

function report(list: Finding[]): VerificationReport {
  const seen = new Set<string>();
  const distinct = list.filter((f) => {
    const key = `${f.code}|${f.message}|${f.checkIds}|${f.requirementIds}|${f.milestoneIds}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const sorted = [...distinct].sort(
    (a, b) => levelRank[a.level] - levelRank[b.level] || byCodeUnit(a.code, b.code),
  );
  return { findings: sorted, blocking: sorted.some((f) => f.level === "blocking") };
}

/** Each id repeated within its own list, once, before `normalize` keeps only the last of them. */
const duplicateIdFindings = (lists: Record<string, { id: string }[]>): Finding[] =>
  Object.entries(lists).flatMap(([parts, list]) =>
    [...new Set(list.map((x) => x.id).filter((id, i, ids) => ids.indexOf(id) !== i))].map((id) =>
      // A Check's points at it, so a Requirement added inline finds the one it repeats.
      parts === "checks"
        ? { ...findings.duplicateId(parts, id), checkIds: [id] }
        : findings.duplicateId(parts, id),
    ),
  );

/**
 * `unknown-reference` for each Attribute a Requirement or a rule table names that does not exist,
 * wherever `attributeReferences` finds one, the places `archive-attribute` holds; a Check says it
 * of what it reads as `check-unknown-input`.
 */
const attributeFindings = (d: ProcessDefinition, references: References): Finding[] =>
  attributeReferences(d)
    .filter((x) => x.part !== "check" && !attributeOf(references, x.slug))
    .map((x) =>
      findings.unknownReference(x.name, x.slug, x.part === "requirement" ? x.id : undefined),
    );

/** Each Requirement that takes an id a Condition's Requirements are given (2). */
const reservedIdFindings = (requirements: Requirement[]): Finding[] =>
  requirements
    .filter((r) => isConditionPart(r.id))
    .map((r) => ({ ...findings.reservedId(r.name, r.id), requirementIds: [r.id] }));

/**
 * Each part that takes an id an earlier version gave a different part of its kind, whose Decisions
 * a Case on that version would carry onto it; a part exactly as an earlier version held it is
 * restored (docs/process-definition.md, Versioning).
 */
const retiredIdFindings = (
  definition: ProcessDefinition,
  retired: References["retiredParts"] = {},
): Finding[] =>
  (
    [
      ["requirements", "requirement"],
      ["stages", "stage"],
      ["milestones", "milestone"],
    ] as const
  ).flatMap(([section, kind]) => {
    const held = retired[section] ?? {};
    return (definition[section] ?? []).flatMap((part) => {
      const earlier = Object.hasOwn(held, part.id) ? (held[part.id] ?? []) : [];
      const last = earlier.at(-1);
      const restored = earlier.some((e) => canonical(e) === canonical(part));
      return last && !restored ? [findings.retiredId(part, kind, last.name)] : [];
    });
  });

/**
 * Verification on `check-process` and `save-process-version` (docs/process-definition.md). A
 * `started` definition is a running case's, so what a case starts with is not verified.
 */
export function verify(
  definition: ProcessDefinition,
  references: References,
  options: { started?: boolean } = {},
): VerificationReport {
  const n = normalize(definition);
  return report([
    ...reservedIdFindings(definition.requirements),
    ...definition.requirements.flatMap((r) =>
      r.completedBy ? [findings.completedByAuthored(r.name, r.id)] : [],
    ),
    ...retiredIdFindings(definition, references.retiredParts),
    ...duplicateIdFindings({
      requirements: definition.requirements,
      stages: definition.stages ?? [],
      milestones: definition.milestones,
      tables: definition.tables ?? [],
      checks: checksOf(definition).map((c) => c.check),
      outlines: definition.outlines ?? [],
    }),
    ...referenceFindings(n, references),
    ...(definition.tables ?? []).flatMap((t) => [
      ...tableFindings(t, references),
      ...tableRuleFindings(t, references),
    ]),
    ...attributeFindings(definition, references),
    ...[...n.requirements.values()].flatMap((r) => requirementFindings(r, n, references)),
    ...structureFindings(n, references),
    ...(options.started ? [] : startFindings(n, references)),
    ...checkFindings(n, references),
    ...outlineFindings(definition, references),
    ...keyFactFindings(definition.keyFacts ?? [], references),
  ]);
}

/**
 * An Outline's findings (docs/process-definition.md, Outlines and meeting settings): no section,
 * two sections with one heading, a Requirement the definition lacks, a fact that is no Attribute.
 */
function outlineFindings(d: ProcessDefinition, references: References): Finding[] {
  const ids = new Set(d.requirements.map((r) => r.id));
  return (d.outlines ?? []).flatMap((o) => {
    const headings = o.sections.map((s) => s.heading.trim().toLowerCase());
    const repeated = o.sections.filter((_s, i) => headings.indexOf(headings[i] ?? "") !== i);
    return [
      ...(o.sections.length === 0 ? [findings.outlineEmpty(o.name)] : []),
      ...repeated.map((s) => findings.outlineDuplicateHeading(o.name, s.heading)),
      ...(o.requirement && !ids.has(o.requirement)
        ? [findings.outlineUnknownRequirement(o.name, o.requirement)]
        : []),
      ...(o.facts ?? [])
        .filter((slug) => !attributeOf(references, slug))
        .map((slug) => findings.outlineUnknownFact(o.name, slug)),
    ];
  });
}

/**
 * A Process's key facts (wave 7): each an Attribute of the Object. The schema refuses one named
 * twice.
 */
function keyFactFindings(keyFacts: string[], references: References): Finding[] {
  return keyFacts
    .filter((slug) => !attributeOf(references, slug))
    .map((slug) => findings.keyFactUnknown(slug));
}

/**
 * A Requirement added inline to a Case, verified as `verify` verifies a saved definition: the
 * definition with it added, every final Milestone waiting for it as the runtime holds it unless it
 * is a nudge (docs/case-model.md, Commands), and only the findings that point at it or its Checks.
 */
export function verifyRequirement(
  requirement: Requirement,
  definition: ProcessDefinition,
  references: References,
): VerificationReport {
  const added = requirement.id;
  const merged: ProcessDefinition = {
    ...definition,
    requirements: [...definition.requirements.filter((r) => r.id !== added), requirement],
    milestones: definition.milestones.map((m) =>
      m.final && !requirement.nudge && !m.requires.includes(added)
        ? { ...m, requires: [...m.requires, added] }
        : m,
    ),
  };
  const checks = new Set((requirement.checks ?? []).map((c) => c.id));
  // Only the System adds a step an operation completes, so completed-by-authored is a saved
  // version's. Every final Milestone waits for the added step, even one added only when needed.
  return report(
    verify(merged, references, { started: true }).findings.filter(
      (f) =>
        f.code !== "completed-by-authored" &&
        f.code !== "milestone-requires-discretionary" &&
        (f.requirementIds?.includes(added) || f.checkIds?.some((id) => checks.has(id))),
    ),
  );
}
