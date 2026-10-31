import type { ProcessDefinition, Requirement, RuleTable } from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import { checkNotes } from "./checks.ts";
import {
  askedWords,
  dayWords,
  deadlineWords,
  decisionsNeeded,
  escalationWords,
  fallbackWords,
  remindersWords,
  requirementClauses,
  sentenceNames,
  tableClauses,
} from "./definition-sentences.ts";
import { formResponseLabel } from "./evaluate/evidence.ts";
import type { References } from "./state.ts";
import {
  anyoneWith,
  canonical,
  capitalize,
  describeApplicability,
  joinNames,
  theMilestone,
  theStage,
  typeName,
  WHEN_NEEDED,
  withArticle,
} from "./text.ts";

/** A requirement's switches turned on or off: added only when needed, and asking for an access code (wave 7). */
const switched = (r: string, p: Requirement, q: Requirement): string[] => [
  ...(!!p.discretionary !== !!q.discretionary
    ? [`${r} is ${q.discretionary ? "now" : "no longer"} ${WHEN_NEEDED}.`]
    : []),
  ...(!!p.requireAccessCode !== !!q.requireAccessCode
    ? [`${r} ${q.requireAccessCode ? "now asks" : "no longer asks"} for an access code.`]
    : []),
];

/** Canonical equality; a part a version leaves out is `undefined`, which an array holds as null. */
const same = (a: unknown, b: unknown) => canonical([a]) === canonical([b]);

/** What the editor does not set on a requirement, but its outcomes, which a change through the API may. */
const settingsOf = (r: Requirement) => ({
  requireSignIn: r.requireSignIn,
  reassignableByAssignee: r.reassignableByAssignee,
  evidence: r.requires?.evidence,
  documents: r.requires?.documents?.filter((d) => d.min !== undefined || d.role !== undefined),
});

/**
 * The deadline a version replaces, as its change says it: hours against hours and business days
 * against business days the old number alone, "now due within 48 hours, not 72"; else in full.
 */
function formerDeadline(p: Requirement, q: Requirement, words: string): string | number {
  if (p.deadlineFrom || q.deadlineFrom) return words;
  if (p.deadlineHours !== undefined && q.deadlineHours !== undefined) return p.deadlineHours;
  if (p.deadlineBusinessDays !== undefined && q.deadlineBusinessDays !== undefined)
    return p.deadlineBusinessDays;
  return words;
}

/** The first of a restored version's changes (wave 7, AU-3): "Restored from version 2." */
export const restoredSentence = (versionNumber: number) =>
  `Restored from version ${versionNumber}.`;

/**
 * What `after` changes from `before`, one sentence each: the requirements, the stages, the
 * milestones, and the rule tables, each in `after`'s order with those removed last, then the checks, then the process. Against no version
 * every part is added, a requirement with its sentence. Parts are matched by id, so a rename reads
 * as one. The requirements' order is not told: the stack's comes from what each waits for.
 */
export function definitionChanges(
  before: ProcessDefinition | null,
  after: ProcessDefinition,
  references: Pick<References, "policies" | "attributes" | "documentTypes" | "formFields">,
): string[] {
  return definitionChangesByPart(before, after, references).map((c) => c.sentence);
}

/** A change `definitionChanges` tells, with the requirement, stage, milestone, or table it is about. */
export interface PartChange {
  sentence: string;
  /** The part's id; null for the order of a list, the checks, and the process itself. */
  part: string | null;
}

type Names = ReturnType<typeof sentenceNames>;

/** What the sentences about one part read beside the two versions: the names of what they name. */
interface Versions {
  before: ProcessDefinition | null;
  after: ProcessDefinition;
  names: Names;
}

/** What `now` names that `was` did not, and the reverse, each a sentence about `subject`. */
function delta(
  subject: string,
  was: string[] = [],
  now: string[] = [],
  [gained, lost]: [string, string],
  show: (id: string) => string,
): string[] {
  const added = now.filter((x) => !was.includes(x));
  const gone = was.filter((x) => !now.includes(x));
  return [
    ...(added.length ? [`${subject} ${gained} ${joinNames(added.map(show))}.`] : []),
    ...(gone.length ? [`${subject} ${lost} ${joinNames(gone.map(show))}.`] : []),
  ];
}

/** `sentence` when `changed`, else nothing. */
const said = (changed: boolean, sentence: () => string): string[] => (changed ? [sentence()] : []);

/**
 * The parts of one list, matched by id: each in `now`'s order added, renamed, or changed as
 * `changes` says, then each removed, then the order when `plural` names a list whose order is told;
 * every sentence tagged with its part, the order with none.
 */
function each<T extends { id: string; name: string }>(
  was: T[] = [],
  now: T[] = [],
  [noun, plural]: [string, string | null],
  changes: (p: T, q: T) => string[],
  added = (q: T) => `${q.name}${noun} added.`,
): PartChange[] {
  const prior = new Map(was.map((p) => [p.id, p]));
  const kept = new Set(now.map((q) => q.id));
  const tagged = (part: string | null) => (sentence: string) => ({ sentence, part });
  const order = (list: T[]) => list.map((x) => x.id).filter((id) => prior.has(id) && kept.has(id));
  return [
    ...now.flatMap((q) => {
      const p = prior.get(q.id);
      const sentences = p
        ? [
            ...said(p.name !== q.name, () => `${p.name}${noun} renamed to ${q.name}.`),
            ...changes(p, q),
          ]
        : [added(q)];
      return sentences.map(tagged(q.id));
    }),
    ...was.filter((p) => !kept.has(p.id)).map((p) => tagged(p.id)(`${p.name}${noun} removed.`)),
    ...(plural && !same(order(was), order(now))
      ? [tagged(null)(`The order of the ${plural} changed.`)]
      : []),
  ];
}

const documentsOf = (r: Requirement) => [...new Set(r.requires?.documents?.map((d) => d.type))];
const stageOf = (d: ProcessDefinition | null, id: string) =>
  d?.stages?.find((s) => s.requirements.includes(id));

/** One field of a requirement compared: the sentences its change says, about `r`, its name. */
type RequirementCheck = (p: Requirement, q: Requirement, r: string, v: Versions) => string[];

/** Each field of a requirement a version may change, in the order the changes are told. */
const requirementChecks: RequirementCheck[] = [
  (p, q, r) => said(p.kind !== q.kind, () => `${r} is now ${withArticle(q.kind)}.`),
  (p, q, r, { names }) =>
    said(
      !same(p.assignment, q.assignment),
      () => `${r} is now asked of ${askedWords(q, names.attributes) || "no one"}.`,
    ),
  (p, q, r) =>
    said(!same(p.satisfiedBy, q.satisfiedBy), () => `${r} now needs ${decisionsNeeded(q)}.`),
  (p, q, r, { names }) =>
    delta(r, p.dependsOn, q.dependsOn, ["now waits for", "no longer waits for"], names.part),
  (p, q, r, { names }) =>
    said(!same(p.appliesWhen, q.appliesWhen), () =>
      q.appliesWhen
        ? `${r} now applies when ${describeApplicability(q.appliesWhen, names)}.`
        : `${r} now applies to every case.`,
    ),
  (p, q, r, { names }) =>
    delta(
      r,
      documentsOf(p),
      documentsOf(q),
      ["now asks for", "no longer asks for"],
      (t) => `the ${typeName(names.types, t)}`,
    ),
  (p, q, r, { names }) =>
    delta(
      r,
      p.requires?.forms,
      q.requires?.forms,
      ["now asks for", "no longer asks for"],
      (f) => `the ${formResponseLabel(names, f)}`,
    ),
  (p, q, r, { names }) =>
    delta(r, p.cites, q.cites, ["now cites", "no longer cites"], (s) => names.policies[s] ?? s),
  (p, q, r, { names }) =>
    delta(
      r,
      p.distinctFrom,
      q.distinctFrom,
      ["now needs a different decider from", "no longer needs a different decider from"],
      names.part,
    ),
  (p, q, r) =>
    said(
      !!p.distinctFromSubmitter !== !!q.distinctFromSubmitter,
      () =>
        `${r} may ${q.distinctFromSubmitter ? "no longer" : "now"} be decided by the person who submitted the case.`,
    ),
  (p, q, r, { names }) => {
    const [dueWas, due] = [deadlineWords(p, names.attributes), deadlineWords(q, names.attributes)];
    return said(dueWas !== due, () =>
      due === undefined
        ? `${r} no longer has a deadline.`
        : `${r} is now due ${due}${dueWas === undefined ? "" : `, not ${formerDeadline(p, q, dueWas)}`}.`,
    );
  },
  (p, q, r, { names }) => {
    const opens = dayWords(q.opensFrom, names.attributes);
    return said(dayWords(p.opensFrom, names.attributes) !== opens, () =>
      opens ? `${r} now opens ${opens}.` : `${r} no longer waits for an opening day.`,
    );
  },
  (p, q, r, { names }) =>
    said(!same(p.escalation, q.escalation), () =>
      q.escalation
        ? `${r} is now ${escalationWords(q, names.attributes)}.`
        : `${r} no longer escalates.`,
    ),
  (p, q, r, { names }) =>
    said(!same(p.fallback, q.fallback), () =>
      q.fallback
        ? `${r} is now ${fallbackWords(q, names.attributes)}.`
        : `${r} no longer names a fallback.`,
    ),
  (p, q, r) => {
    const [bound, binds] = [p.enforcement ?? "standard", q.enforcement ?? "standard"];
    return said(bound !== binds, () =>
      binds === "standard" ? `${r} is no longer ${bound}.` : `${r} is now ${binds}.`,
    );
  },
  (p, q, r) => switched(r, p, q),
  (p, q, r) =>
    (
      [
        [p, q, "now"],
        [q, p, "no longer"],
      ] as const
    ).flatMap(([from, to, words]) => {
      const roles = (to.plannableBy ?? []).filter((x) => !from.plannableBy?.includes(x));
      return said(roles.length > 0, () => `${r} may ${words} be added by ${anyoneWith(roles)}.`);
    }),
  (p, q, r) =>
    said((p.description ?? "") !== (q.description ?? ""), () =>
      q.description ? `${r} has a new description.` : `${r} no longer has a description.`,
    ),
  (_, q, r, { before, after }) => {
    const [was, now] = [stageOf(before, q.id), stageOf(after, q.id)];
    return said(was?.id !== now?.id, () =>
      now ? `${r} is now in ${theStage(now.name)}.` : `${r} is now in no stage.`,
    );
  },
  (p, q, r) => said(!same(p.outcomes, q.outcomes), () => `The outcomes of ${r} changed.`),
  (p, q, r) => said(!same(settingsOf(p), settingsOf(q)), () => `Other settings of ${r} changed.`),
];

/** What a version changes of one requirement it keeps. */
const requirementChanges = (p: Requirement, q: Requirement, v: Versions): string[] =>
  requirementChecks.flatMap((check) => check(p, q, q.name, v));

type Stage = NonNullable<ProcessDefinition["stages"]>[number];
type Milestone = ProcessDefinition["milestones"][number];

/** What a version changes of one stage it keeps: where it begins and where it completes. */
function stageChanges(p: Stage, q: Stage, { names }: Versions): string[] {
  const s = capitalize(theStage(q.name));
  return [
    ...said(
      p.entersWhen !== q.entersWhen,
      () =>
        `${s} now begins ${q.entersWhen ? `at ${names.milestone(q.entersWhen)}` : "when the case starts"}.`,
    ),
    ...said(
      p.completesAt !== q.completesAt,
      () => `${s} now completes at ${names.milestone(q.completesAt)}.`,
    ),
  ];
}

/** What a version changes of one milestone it keeps: what it requires and how it ends the case. */
function milestoneChanges(p: Milestone, q: Milestone, { names }: Versions): string[] {
  const m = capitalize(theMilestone(q.name));
  return [
    ...delta(m, p.requires, q.requires, ["now requires", "no longer requires"], names.part),
    ...said(p.final !== q.final, () =>
      q.final ? `${m} now ends the case as ${q.final}.` : `${m} no longer ends the case.`,
    ),
  ];
}

const shape = (t: RuleTable) => [t.inputs, t.output, t.hit ?? "unique"];

/** What a version changes of one rule table it keeps: its shape, its rules, and what it cites. */
const tableChanges = (p: RuleTable, q: RuleTable, { names }: Versions): string[] => [
  ...said(
    !same(shape(p), shape(q)),
    () => `${q.name} is now ${tableClauses(q, names.attributes)}.`,
  ),
  ...said(!same(p.rules, q.rules), () => `The rules of ${q.name} changed.`),
  ...delta(
    q.name,
    p.cites,
    q.cites,
    ["now cites", "no longer cites"],
    (s) => names.policies[s] ?? s,
  ),
];

/** What a version changes of the process itself; nothing against no version. */
function processChanges(before: ProcessDefinition | null, after: ProcessDefinition): string[] {
  if (!before) return [];
  const rest = (d: ProcessDefinition) => [d.name, d.impact];
  return [
    ...said(before.intake !== after.intake, () => "The intake form changed."),
    ...said(
      (before.description ?? "") !== (after.description ?? ""),
      () => "The description of the process changed.",
    ),
    ...said(!same(before.reminders, after.reminders), () =>
      after.reminders
        ? `Reminders now come ${remindersWords(after.reminders)}.`
        : "Reminders now follow the organization's default.",
    ),
    ...said(!same(rest(before), rest(after)), () => "Other settings of the process changed."),
  ];
}

/**
 * `definitionChanges`, each sentence with the part it is about (wave 7, inline-reveal-2: an
 * editor's open part shows its own changes beside its fields).
 */
export function definitionChangesByPart(
  before: ProcessDefinition | null,
  after: ProcessDefinition,
  references: Pick<References, "policies" | "attributes" | "documentTypes" | "formFields">,
): PartChange[] {
  const names = sentenceNames(references, before ? [before, after] : [after]);
  const v: Versions = { before, after, names };
  return [
    ...each(
      before?.requirements,
      after.requirements,
      ["", null],
      (p, q) => requirementChanges(p, q, v),
      (q) => `${q.name} added: ${requirementClauses(q, names, after.milestones)}.`,
    ),
    ...each(before?.stages, after.stages, [" stage", "stages"], (p, q) => stageChanges(p, q, v)),
    ...each(before?.milestones, after.milestones, [" milestone", "milestones"], (p, q) =>
      milestoneChanges(p, q, v),
    ),
    ...each(
      before?.tables,
      after.tables,
      ["", null],
      (p, q) => tableChanges(p, q, v),
      (q) => `${q.name} added: ${tableClauses(q, names.attributes)}.`,
    ),
    ...[...checkNotes(before, after, true), ...processChanges(before, after)].map((sentence) => ({
      sentence,
      part: null,
    })),
  ];
}

/**
 * The reviews and approvals `after` lets the person who submitted the case decide, where `before`
 * did not: each without `distinctFromSubmitter` that was new, not a review or approval, or had it.
 * Turning the rule off is an Organization owner's act (docs/process-definition.md, Separation of
 * duties).
 */
export function separationTurnedOff(
  before: ProcessDefinition | null,
  after: ProcessDefinition,
): Requirement[] {
  const prior = new Map(before?.requirements.map((r) => [r.id, r]));
  return after.requirements.filter((r) => {
    if (!isJudgement(r.kind) || r.distinctFromSubmitter) return false;
    const p = prior.get(r.id);
    return !p || !isJudgement(p.kind) || p.distinctFromSubmitter === true;
  });
}
