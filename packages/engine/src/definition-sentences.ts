import type { DefinitionSentences, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { theMilestone } from "./evaluate/names.ts";
import type { References } from "./state.ts";
import { count, describeApplicability, joinNames, lower, withArticle } from "./text.ts";

type Named = { slug: string; name: string }[];
export const bySlug = (list: Named): Record<string, string> =>
  Object.fromEntries(list.map((x) => [x.slug, x.name]));

/** Whom a requirement asks: "anyone with the Legal role", or its members; "" for none. */
export const askedOf = (r: Requirement): string =>
  "role" in r.assignment
    ? `anyone with the ${r.assignment.role} role`
    : joinNames(r.assignment.members, "all" in r.satisfiedBy ? "and" : "or");

/** The decisions a requirement needs: "a decision from each person asked", or "2 decisions". */
export const decisionsNeeded = ({ satisfiedBy: s }: Requirement): string =>
  "all" in s
    ? "a decision from each person asked"
    : count("atLeast" in s ? s.atLeast : 1, "decision");

/** A document type by its name, lowercase, or by its slug when the project has none by it. */
export const typeName = (types: Record<string, string>, slug: string): string =>
  lower(types[slug] ?? slug);

type Parts = { id: string; name: string }[];
/** Names a milestone "the X milestone" and a requirement or milestone by its id; an unknown id as itself. */
export function partNamer(requirements: Parts, milestones: Parts) {
  const requirementNames = new Map(requirements.map((r) => [r.id, r.name]));
  const milestoneNames = new Map(milestones.map((m) => [m.id, m.name]));
  const milestone = (id: string) => {
    const name = milestoneNames.get(id);
    return name === undefined ? id : theMilestone(name);
  };
  return { milestone, part: (id: string) => requirementNames.get(id) ?? milestone(id) };
}

/** The names of the requirements whose applicability tests the attribute, in the definition's order. */
export const attributeUses = (d: ProcessDefinition, slug: string): string[] =>
  d.requirements
    .filter((r) => r.appliesWhen?.all.some((t) => t.attribute === slug))
    .map((r) => r.name);

/**
 * One sentence for each Requirement, Stage, and Milestone of a definition, by id, naming what each
 * refers to as `references` name it: what the process editor's cards and a version's page read.
 */
export function definitionSentences(
  d: ProcessDefinition,
  references: Pick<References, "policies" | "attributes" | "documentTypes">,
): DefinitionSentences {
  const policies = bySlug(references.policies);
  const types = bySlug(references.documentTypes);
  const attributes = bySlug(references.attributes);
  const { milestone, part } = partNamer(d.requirements, d.milestones);
  const parts = (ids: string[], conjunction?: string) => joinNames(ids.map(part), conjunction);

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
  const requirement = (r: Requirement): string => {
    const who = askedOf(r);
    const several =
      "all" in r.satisfiedBy || ("atLeast" in r.satisfiedBy && r.satisfiedBy.atLeast > 1);
    const asked = [
      ...(r.requires?.documents ?? []).map((e) => {
        const name = e.role ?? typeName(types, e.type);
        return e.min && e.min > 1 ? count(e.min, name) : `the ${name}`;
      }),
      ...(r.requires?.evidence ? [count(r.requires.evidence.min, "evidence item")] : []),
    ];
    const clauses = [
      who ? `${withArticle(r.kind)} by ${who}` : `${withArticle(r.kind)}, with no one asked`,
      several && `needing ${decisionsNeeded(r)}`,
      r.dependsOn?.length && `after ${parts(r.dependsOn)}`,
      r.appliesWhen && `when ${describeApplicability(r.appliesWhen.all, attributes)}`,
      asked.length > 0 && `asking for ${joinNames(asked)}`,
      r.cites?.length && `under ${joinNames(r.cites.map((p) => policies[p] ?? p))}`,
      r.distinctFrom?.length &&
        `by someone other than whoever decided ${parts(r.distinctFrom, "or")}`,
      r.deadlineHours !== undefined && `due within ${count(r.deadlineHours, "hour")}`,
      r.enforcement === "mandatory" && "mandatory",
      r.discretionary && "added only when needed",
    ];
    return `${r.name}: ${clauses.filter(Boolean).join(", ")}.`;
  };

  return {
    requirements: Object.fromEntries(d.requirements.map((r) => [r.id, requirement(r)])),
    stages: Object.fromEntries(
      (d.stages ?? []).map((s) => [
        s.id,
        `${s.name} begins ${s.entersWhen ? `at ${milestone(s.entersWhen)}` : "when the case starts"} and completes at ${milestone(s.completesAt)}.`,
      ]),
    ),
    milestones: Object.fromEntries(
      d.milestones.map((m) => {
        const requires = m.requires.length ? `requires ${parts(m.requires)}` : "requires nothing";
        return [m.id, `${m.name} ${requires}${m.final ? ` and ends the case as ${m.final}` : ""}.`];
      }),
    ),
  };
}
