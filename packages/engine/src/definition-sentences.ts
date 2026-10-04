import type { DefinitionSentences, ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { theMilestone } from "./evaluate/names.ts";
import type { References } from "./state.ts";
import { count, describeApplicability, joinNames, lower, withArticle } from "./text.ts";

type Named = { slug: string; name: string }[];
const bySlug = (list: Named): Record<string, string> =>
  Object.fromEntries(list.map((x) => [x.slug, x.name]));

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
  const requirements = new Map(d.requirements.map((r) => [r.id, r.name]));
  const milestones = new Map(d.milestones.map((m) => [m.id, m.name]));
  const milestone = (id: string) => {
    const name = milestones.get(id);
    return name === undefined ? id : theMilestone(name);
  };
  const part = (id: string) => requirements.get(id) ?? milestone(id);
  const parts = (ids: string[], conjunction?: string) => joinNames(ids.map(part), conjunction);

  const requirement = (r: Requirement): string => {
    const all = "all" in r.satisfiedBy;
    const who =
      "role" in r.assignment
        ? `anyone with the ${r.assignment.role} role`
        : joinNames(r.assignment.members, all ? "and" : "or");
    const atLeast = "atLeast" in r.satisfiedBy ? r.satisfiedBy.atLeast : 1;
    const asked = [
      ...(r.requires?.documents ?? []).map((e) => {
        const name = e.role ?? lower(types[e.type] ?? e.type);
        return e.min && e.min > 1 ? count(e.min, name) : `the ${name}`;
      }),
      ...(r.requires?.evidence ? [count(r.requires.evidence.min, "evidence item")] : []),
    ];
    const clauses = [
      who ? `${withArticle(r.kind)} by ${who}` : `${withArticle(r.kind)}, with no one asked`,
      atLeast > 1 && `needing ${count(atLeast, "decision")}`,
      all && "needing a decision from each person asked",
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
