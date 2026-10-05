import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import {
  askedOf,
  bySlug,
  decisionsNeeded,
  definitionSentences,
  typeName,
} from "./definition-sentences.ts";
import { theMilestone } from "./evaluate/names.ts";
import type { References } from "./state.ts";
import {
  canonical,
  capitalize,
  count,
  describeApplicability,
  joinNames,
  withArticle,
} from "./text.ts";

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

/** What the editor does not set on a requirement, but its outcomes, which a change through the API may. */
const settingsOf = (r: Requirement) => ({
  requireSignIn: r.requireSignIn,
  reassignableByAssignee: r.reassignableByAssignee,
  evidence: r.requires?.evidence,
  documents: r.requires?.documents?.filter((d) => d.min !== undefined || d.role !== undefined),
});

/**
 * What `after` changes from `before`, one sentence each: the requirements, the stages, and the
 * milestones, each in `after`'s order with those removed last, then the process. Against no version
 * every part is added, a requirement with its sentence. Parts are matched by id, so a rename reads
 * as one. The requirements' order is not told: the stack's comes from what each waits for.
 */
export function definitionChanges(
  before: ProcessDefinition | null,
  after: ProcessDefinition,
  references: Pick<References, "policies" | "attributes" | "documentTypes">,
): string[] {
  const policies = bySlug(references.policies);
  const types = bySlug(references.documentTypes);
  const attributes = bySlug(references.attributes);
  const sentences = definitionSentences(after, references).requirements;
  const requirements = new Map(
    [...(before?.requirements ?? []), ...after.requirements].map((r) => [r.id, r.name]),
  );
  const milestones = new Map(
    [...(before?.milestones ?? []), ...after.milestones].map((m) => [m.id, m.name]),
  );
  const milestone = (id: string) => {
    const name = milestones.get(id);
    return name === undefined ? id : theMilestone(name);
  };
  const part = (id: string) => requirements.get(id) ?? milestone(id);
  const out: string[] = [];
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
    if (added.length) out.push(`${subject} ${gained} ${joinNames(added.map(show))}.`);
    if (gone.length) out.push(`${subject} ${lost} ${joinNames(gone.map(show))}.`);
  };
  const each = <T extends { id: string; name: string }>(
    was: T[],
    now: T[],
    [noun, plural]: [string, string | null],
    changes: (p: T, q: T) => void,
    added = (q: T) => `${q.name}${noun} added.`,
  ) => {
    const prior = new Map(was.map((p) => [p.id, p]));
    for (const q of now) {
      const p = prior.get(q.id);
      if (!p) out.push(added(q));
      else {
        if (p.name !== q.name) out.push(`${p.name}${noun} renamed to ${q.name}.`);
        changes(p, q);
      }
    }
    const kept = new Set(now.map((q) => q.id));
    for (const p of was) if (!kept.has(p.id)) out.push(`${p.name}${noun} removed.`);
    const order = (list: T[]) =>
      list.map((x) => x.id).filter((id) => prior.has(id) && kept.has(id));
    if (plural && !same(order(was), order(now))) out.push(`The order of the ${plural} changed.`);
  };
  const stageOf = (d: ProcessDefinition | null, id: string) =>
    d?.stages?.find((s) => s.requirements.includes(id));
  const documents = (r: Requirement) => [...new Set(r.requires?.documents?.map((d) => d.type))];

  each(
    before?.requirements ?? [],
    after.requirements,
    ["", null],
    (p, q) => {
      const r = q.name;
      if (p.kind !== q.kind) out.push(`${r} is now ${withArticle(q.kind)}.`);
      if (!same(p.assignment, q.assignment))
        out.push(`${r} is now asked of ${askedOf(q) || "no one"}.`);
      if (!same(p.satisfiedBy, q.satisfiedBy)) out.push(`${r} now needs ${decisionsNeeded(q)}.`);
      delta(r, p.dependsOn, q.dependsOn, ["now waits for", "no longer waits for"]);
      if (!same(p.appliesWhen, q.appliesWhen))
        out.push(
          q.appliesWhen
            ? `${r} now applies when ${describeApplicability(q.appliesWhen.all, attributes)}.`
            : `${r} now applies to every case.`,
        );
      const asked = (t: string) => `the ${typeName(types, t)}`;
      delta(r, documents(p), documents(q), ["now asks for", "no longer asks for"], asked);
      delta(r, p.cites, q.cites, ["now cites", "no longer cites"], (s) => policies[s] ?? s);
      delta(r, p.distinctFrom, q.distinctFrom, [
        "now needs a different decider from",
        "no longer needs a different decider from",
      ]);
      if (p.deadlineHours !== q.deadlineHours)
        out.push(
          q.deadlineHours === undefined
            ? `${r} no longer has a deadline.`
            : `${r} is now due within ${count(q.deadlineHours, "hour")}${p.deadlineHours === undefined ? "" : `, not ${p.deadlineHours}`}.`,
        );
      if ((p.enforcement === "mandatory") !== (q.enforcement === "mandatory"))
        out.push(`${r} is ${q.enforcement === "mandatory" ? "now" : "no longer"} mandatory.`);
      if (!!p.discretionary !== !!q.discretionary)
        out.push(`${r} is ${q.discretionary ? "now" : "no longer"} added only when needed.`);
      if ((p.description ?? "") !== (q.description ?? ""))
        out.push(
          q.description ? `${r} has a new description.` : `${r} no longer has a description.`,
        );
      const [was, now] = [stageOf(before, q.id), stageOf(after, q.id)];
      if (was?.id !== now?.id)
        out.push(now ? `${r} is now in the ${now.name} stage.` : `${r} is now in no stage.`);
      if (!same(p.outcomes, q.outcomes)) out.push(`The outcomes of ${r} changed.`);
      if (!same(settingsOf(p), settingsOf(q))) out.push(`Other settings of ${r} changed.`);
    },
    (q) => `${q.name} added: ${sentences[q.id]?.slice(q.name.length + 2)}`,
  );
  each(before?.stages ?? [], after.stages ?? [], [" stage", "stages"], (p, q) => {
    const s = `The ${q.name} stage`;
    if (p.entersWhen !== q.entersWhen)
      out.push(
        `${s} now begins ${q.entersWhen ? `at ${milestone(q.entersWhen)}` : "when the case starts"}.`,
      );
    if (p.completesAt !== q.completesAt)
      out.push(`${s} now completes at ${milestone(q.completesAt)}.`);
  });
  each(before?.milestones ?? [], after.milestones, [" milestone", "milestones"], (p, q) => {
    const m = capitalize(theMilestone(q.name));
    delta(m, p.requires, q.requires, ["now requires", "no longer requires"]);
    if (p.final !== q.final)
      out.push(q.final ? `${m} now ends the case as ${q.final}.` : `${m} no longer ends the case.`);
  });
  if (before) {
    if (before.intake !== after.intake) out.push("The intake form changed.");
    if ((before.description ?? "") !== (after.description ?? ""))
      out.push("The description of the process changed.");
    const rest = (d: ProcessDefinition) => [d.name, d.schemaVersion, d.impact];
    if (!same(rest(before), rest(after))) out.push("Other settings of the process changed.");
  }
  return out;
}
