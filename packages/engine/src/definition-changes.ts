import type { ProcessDefinition, Requirement, RuleTable } from "@ofrecord/schemas";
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
  const { policies, types, attributes, milestone, part } = names;
  const out: PartChange[] = [];
  /** The part the sentences being told are about, null outside one. */
  let current: string | null = null;
  const push = (...sentences: string[]) => {
    for (const sentence of sentences) out.push({ sentence, part: current });
  };
  /** What `now` names that `was` did not, and the reverse, each a sentence about `subject`. */
  const delta = (
    subject: string,
    was: string[] = [],
    now: string[] = [],
    [gained, lost]: [string, string],
    show: (id: string) => string = part,
  ) => {
    const added = now.filter((x) => !was.includes(x));
    const gone = was.filter((x) => !now.includes(x));
    if (added.length) push(`${subject} ${gained} ${joinNames(added.map(show))}.`);
    if (gone.length) push(`${subject} ${lost} ${joinNames(gone.map(show))}.`);
  };
  const each = <T extends { id: string; name: string }>(
    was: T[] = [],
    now: T[] = [],
    [noun, plural]: [string, string | null],
    changes: (p: T, q: T) => void,
    added = (q: T) => `${q.name}${noun} added.`,
  ) => {
    const prior = new Map(was.map((p) => [p.id, p]));
    for (const q of now) {
      current = q.id;
      const p = prior.get(q.id);
      if (!p) push(added(q));
      else {
        if (p.name !== q.name) push(`${p.name}${noun} renamed to ${q.name}.`);
        changes(p, q);
      }
    }
    const kept = new Set(now.map((q) => q.id));
    for (const p of was) {
      current = p.id;
      if (!kept.has(p.id)) push(`${p.name}${noun} removed.`);
    }
    current = null;
    const order = (list: T[]) =>
      list.map((x) => x.id).filter((id) => prior.has(id) && kept.has(id));
    if (plural && !same(order(was), order(now))) push(`The order of the ${plural} changed.`);
  };
  const stageOf = (d: ProcessDefinition | null, id: string) =>
    d?.stages?.find((s) => s.requirements.includes(id));
  const documents = (r: Requirement) => [...new Set(r.requires?.documents?.map((d) => d.type))];

  each(
    before?.requirements,
    after.requirements,
    ["", null],
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
    (p, q) => {
      const r = q.name;
      if (p.kind !== q.kind) push(`${r} is now ${withArticle(q.kind)}.`);
      if (!same(p.assignment, q.assignment))
        push(`${r} is now asked of ${askedWords(q, attributes) || "no one"}.`);
      if (!same(p.satisfiedBy, q.satisfiedBy)) push(`${r} now needs ${decisionsNeeded(q)}.`);
      delta(r, p.dependsOn, q.dependsOn, ["now waits for", "no longer waits for"]);
      if (!same(p.appliesWhen, q.appliesWhen))
        push(
          q.appliesWhen
            ? `${r} now applies when ${describeApplicability(q.appliesWhen, names)}.`
            : `${r} now applies to every case.`,
        );
      const asked = (t: string) => `the ${typeName(types, t)}`;
      delta(r, documents(p), documents(q), ["now asks for", "no longer asks for"], asked);
      const form = (f: string) => `the ${formResponseLabel(names, f)}`;
      delta(r, p.requires?.forms, q.requires?.forms, ["now asks for", "no longer asks for"], form);
      delta(r, p.cites, q.cites, ["now cites", "no longer cites"], (s) => policies[s] ?? s);
      delta(r, p.distinctFrom, q.distinctFrom, [
        "now needs a different decider from",
        "no longer needs a different decider from",
      ]);
      if (!!p.distinctFromSubmitter !== !!q.distinctFromSubmitter)
        push(
          `${r} may ${q.distinctFromSubmitter ? "no longer" : "now"} be decided by the person who submitted the case.`,
        );
      const [dueWas, due] = [deadlineWords(p, attributes), deadlineWords(q, attributes)];
      if (dueWas !== due)
        push(
          due === undefined
            ? `${r} no longer has a deadline.`
            : `${r} is now due ${due}${dueWas === undefined ? "" : `, not ${formerDeadline(p, q, dueWas)}`}.`,
        );
      const opens = dayWords(q.opensFrom, attributes);
      if (dayWords(p.opensFrom, attributes) !== opens)
        push(opens ? `${r} now opens ${opens}.` : `${r} no longer waits for an opening day.`);
      if (!same(p.escalation, q.escalation))
        push(
          q.escalation
            ? `${r} is now ${escalationWords(q, attributes)}.`
            : `${r} no longer escalates.`,
        );
      if (!same(p.fallback, q.fallback))
        push(
          q.fallback
            ? `${r} is now ${fallbackWords(q, attributes)}.`
            : `${r} no longer names a fallback.`,
        );
      const [bound, binds] = [p.enforcement ?? "standard", q.enforcement ?? "standard"];
      if (bound !== binds)
        push(binds === "standard" ? `${r} is no longer ${bound}.` : `${r} is now ${binds}.`);
      push(...switched(r, p, q));
      for (const [from, to, words] of [
        [p, q, "now"],
        [q, p, "no longer"],
      ] as const) {
        const roles = (to.plannableBy ?? []).filter((x) => !from.plannableBy?.includes(x));
        if (roles.length) push(`${r} may ${words} be added by ${anyoneWith(roles)}.`);
      }
      if ((p.description ?? "") !== (q.description ?? ""))
        push(q.description ? `${r} has a new description.` : `${r} no longer has a description.`);
      const [was, now] = [stageOf(before, q.id), stageOf(after, q.id)];
      if (was?.id !== now?.id)
        push(now ? `${r} is now in ${theStage(now.name)}.` : `${r} is now in no stage.`);
      if (!same(p.outcomes, q.outcomes)) push(`The outcomes of ${r} changed.`);
      if (!same(settingsOf(p), settingsOf(q))) push(`Other settings of ${r} changed.`);
    },
    (q) => `${q.name} added: ${requirementClauses(q, names, after.milestones)}.`,
  );
  each(before?.stages, after.stages, [" stage", "stages"], (p, q) => {
    const s = capitalize(theStage(q.name));
    if (p.entersWhen !== q.entersWhen)
      push(
        `${s} now begins ${q.entersWhen ? `at ${milestone(q.entersWhen)}` : "when the case starts"}.`,
      );
    if (p.completesAt !== q.completesAt) push(`${s} now completes at ${milestone(q.completesAt)}.`);
  });
  each(before?.milestones, after.milestones, [" milestone", "milestones"], (p, q) => {
    const m = capitalize(theMilestone(q.name));
    delta(m, p.requires, q.requires, ["now requires", "no longer requires"]);
    if (p.final !== q.final)
      push(q.final ? `${m} now ends the case as ${q.final}.` : `${m} no longer ends the case.`);
  });
  const shape = (t: RuleTable) => [t.inputs, t.output, t.hit ?? "unique"];
  each(
    before?.tables,
    after.tables,
    ["", null],
    (p, q) => {
      if (!same(shape(p), shape(q))) push(`${q.name} is now ${tableClauses(q, attributes)}.`);
      if (!same(p.rules, q.rules)) push(`The rules of ${q.name} changed.`);
      delta(q.name, p.cites, q.cites, ["now cites", "no longer cites"], (s) => policies[s] ?? s);
    },
    (q) => `${q.name} added: ${tableClauses(q, attributes)}.`,
  );
  push(...checkNotes(before, after, true));
  if (before) {
    if (before.intake !== after.intake) push("The intake form changed.");
    if ((before.description ?? "") !== (after.description ?? ""))
      push("The description of the process changed.");
    if (!same(before.reminders, after.reminders))
      push(
        after.reminders
          ? `Reminders now come ${remindersWords(after.reminders)}.`
          : "Reminders now follow the organization's default.",
      );
    const rest = (d: ProcessDefinition) => [d.name, d.impact];
    if (!same(rest(before), rest(after))) push("Other settings of the process changed.");
  }
  return out;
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
  const judgement = (r: Requirement | undefined) => r?.kind === "review" || r?.kind === "approval";
  const prior = new Map(before?.requirements.map((r) => [r.id, r]));
  return after.requirements.filter((r) => {
    if (!judgement(r) || r.distinctFromSubmitter) return false;
    const p = prior.get(r.id);
    return !judgement(p) || p?.distinctFromSubmitter === true;
  });
}
