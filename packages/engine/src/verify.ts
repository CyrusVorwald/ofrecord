import type {
  Applicability,
  Finding,
  Literal,
  ProcessDefinition,
  Requirement,
  RuleTable,
  Test,
  UnaryTests,
  VerificationReport,
} from "@ofrecord/schemas";
import { numericAttributeTypes } from "@ofrecord/schemas/lists";
import { checksOf } from "./checks.ts";
import { DAY_MS, isDateLiteral } from "./dates.ts";
import {
  ancestors,
  findCycle,
  graph,
  isRequirementNode,
  leaves,
  milestoneNode,
  type Node,
  type Normalized,
  type NormalizedRequirement,
  nodeId,
  normalize,
  requirementNode,
} from "./definition.ts";
import { literalsOf, matchesTests } from "./evaluate/applicability.ts";
import { findings } from "./findings.ts";
import type { Fact, References, Scalar } from "./state.ts";
import {
  byCodeUnit,
  bySlug,
  canonical,
  count,
  describeApplicability,
  documentAsk,
  literalType,
  tableNames,
} from "./text.ts";
import { checkFindings } from "./verify-checks.ts";

/**
 * How a member email is matched: without regard to case. `verify` checks named members this way and
 * the service's eligibility resolver matches them this way.
 */
export const memberKey = (email: string): string => email.toLowerCase();

const numericTypes = new Set<string>(numericAttributeTypes);
const booleanTypes = new Set(["checkbox"]);
const dateTypes = new Set(["date", "timestamp"]);

function literalMatchesType(literal: Literal, type: string): boolean {
  if (literal === null) return true;
  if (typeof literal === "number") return numericTypes.has(type);
  if (typeof literal === "boolean") return booleanTypes.has(type);
  if (isDateLiteral(literal)) return dateTypes.has(type);
  return !numericTypes.has(type) && !booleanTypes.has(type);
}

/**
 * Whether one value can pass every test set; structural, over the values around the literals they
 * name, a pair of them too for an input that holds several.
 */
function together(sets: UnaryTests[], several?: boolean): boolean {
  const literals = sets.flatMap(literalsOf);
  const candidates: Fact[] = [null, true, false, "(any other text)", 0];
  const numbers = literals.filter((l): l is number => typeof l === "number").sort((a, b) => a - b);
  const day = (l: { date: string }, d: number) =>
    new Date(Date.parse(l.date) + d * DAY_MS).toISOString().slice(0, 10);
  for (const l of literals) {
    if (isDateLiteral(l)) candidates.push(day(l, -1), l.date, day(l, 1));
    else candidates.push(l);
    if (typeof l === "number") candidates.push(l - 1, l + 1);
  }
  for (let i = 1; i < numbers.length; i++) {
    candidates.push(((numbers[i - 1] as number) + (numbers[i] as number)) / 2);
  }
  const scalars = candidates.filter((c): c is Scalar => c !== null);
  if (several) candidates.push(...scalars.flatMap((a) => scalars.map((b) => [a, b])));
  return candidates.some((c) => sets.every((t) => matchesTests(c, t)));
}

/**
 * Whether some facts make an applicability hold; structural, over the literals mentioned. An
 * `all`'s tests are tried per Attribute and its other parts each, an `any` holds when a part can;
 * `not` and a table are taken to hold.
 */
function satisfiable(a: Applicability | Test): boolean {
  if ("any" in a) return a.any.some(satisfiable);
  if (!("all" in a)) return true;
  const byAttribute = new Map<string, UnaryTests[]>();
  for (const t of a.all)
    if ("attribute" in t)
      byAttribute.set(t.attribute, [...(byAttribute.get(t.attribute) ?? []), t.is]);
  return a.all.every(satisfiable) && [...byAttribute.values()].every((sets) => together(sets));
}

/**
 * The pairs of a table's rules that can match one case and so break its hit policy: under
 * `unique` any two, under `any` two with different results (docs/process-definition.md, Rule tables).
 */
function ruleFindings(t: RuleTable, references: References): Finding[] {
  const hit = t.hit ?? "unique";
  const inputs = t.inputs.map((i) => references.attributes.find((a) => a.slug === i.attribute));
  return t.rules.flatMap((p, i) =>
    t.rules.slice(i + 1).flatMap((q, k) => {
      const differ = canonical([p.result]) !== canonical([q.result]);
      const meet = p.when.every((e, j) =>
        together(
          [e, q.when[j] ?? "-"].filter((x) => x !== "-"),
          inputs[j]?.multiValue,
        ),
      );
      return meet && (hit === "unique" || (hit === "any" && differ))
        ? [findings.ruleOverlap(t.name, i + 1, i + k + 2, hit === "any")]
        : [];
    }),
  );
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function referenceFindings(n: Normalized, references: References): Finding[] {
  const out: Finding[] = [];
  const policySlugs = references.policies.map((p) => p.slug);
  const documentTypeSlugs = references.documentTypes.map((d) => d.slug);
  const requirementIds = new Set(n.order);
  const milestoneIds = new Set(n.milestones.keys());
  const knownMembers = new Set(references.members.map(memberKey));
  const d = n.definition;
  if (!references.forms.includes(d.intake)) out.push(findings.unknownReference(d.name, d.intake));
  for (const r of n.requirements.values()) {
    const miss = (name: string) => out.push(findings.unknownReference(r.name, name, r.id));
    for (const dep of r.dependsOn ?? [])
      if (!requirementIds.has(dep) && !milestoneIds.has(dep)) miss(dep);
    if ("role" in r.assignment && !references.roles.includes(r.assignment.role))
      miss(r.assignment.role);
    if ("members" in r.assignment) {
      for (const m of r.assignment.members) if (!knownMembers.has(memberKey(m))) miss(m);
    }
    for (const p of r.cites ?? []) if (!policySlugs.includes(p)) miss(p);
    for (const doc of r.requires?.documents ?? [])
      if (!documentTypeSlugs.includes(doc.type)) miss(doc.type);
    for (const form of r.requires?.forms ?? []) if (!references.forms.includes(form)) miss(form);
    for (const role of r.plannableBy ?? []) if (!references.roles.includes(role)) miss(role);
    for (const other of r.distinctFrom ?? []) if (!requirementIds.has(other)) miss(other);
    for (const o of r.outcomes) for (const id of o.returns) if (!requirementIds.has(id)) miss(id);
  }
  for (const s of n.stages.values()) {
    for (const id of s.requirements)
      if (!requirementIds.has(id)) out.push(findings.unknownReference(s.name, id));
    if (s.entersWhen && !milestoneIds.has(s.entersWhen))
      out.push(findings.unknownReference(s.name, s.entersWhen));
    if (!milestoneIds.has(s.completesAt)) out.push(findings.unknownCompletion(s.name));
  }
  for (const m of n.milestones.values()) {
    for (const id of m.requires)
      if (!requirementIds.has(id)) out.push(findings.unknownReference(m.name, id));
  }
  for (const id of Object.keys(d.impact?.perRequirement ?? {})) {
    if (!requirementIds.has(id)) out.push(findings.unknownReference(d.name, id));
  }
  return out;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function requirementFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] {
  const out: Finding[] = [];
  if ("members" in r.assignment) {
    const distinct = new Set(r.assignment.members.map(memberKey)).size;
    if (distinct === 0)
      out.push(findings.unsatisfiable(r.name, "no one is asked to decide it", r.id));
    else if ("atLeast" in r.satisfiedBy && r.satisfiedBy.atLeast > distinct) {
      out.push(
        findings.unsatisfiable(
          r.name,
          `it asks for ${count(r.satisfiedBy.atLeast, "decision")} but names ${count(distinct, "person", "people")}`,
          r.id,
        ),
      );
    }
  } else if ("role" in r.assignment) {
    if (r.assignment.role.trim() === "") {
      out.push(findings.unsatisfiable(r.name, "no one is asked to decide it", r.id));
    } else if ("all" in r.satisfiedBy) {
      out.push(
        findings.unsatisfiable(
          r.name,
          "everyone designated must decide it, but a role names no one in particular",
          r.id,
        ),
      );
    }
  } else {
    // Phase 3 policies reach here only past the schema.
    const policy = r.assignment as { agent?: string; automation?: string };
    if ((policy.agent || policy.automation) && (r.kind === "review" || r.kind === "approval")) {
      out.push(findings.nonHumanJudgement(r.name, r.kind, r.id));
    }
  }
  if (!r.outcomes.some((o) => o.effect === "satisfies"))
    out.push(findings.neverSatisfies(r.name, r.id));
  for (const o of r.outcomes) {
    if (o.effect !== "returns") continue;
    if (o.returns.includes(r.id)) out.push(findings.returnSelf(r.name, r.id));
    else if (o.returns.length === 0) out.push(findings.returnEmpty(r.name, r.id));
  }
  // A role tells entries apart whatever their types; without one, the type must.
  const seen = new Set<string>();
  for (const doc of r.requires?.documents ?? []) {
    const key = doc.role ? `role:${doc.role}` : `type:${doc.type}`;
    if (seen.has(key)) {
      const { label } = documentAsk(doc, bySlug(references.documentTypes));
      out.push(findings.duplicateDocumentRole(r.name, label, r.id));
    }
    seen.add(key);
  }
  out.push(...deadlineFindings(r, references), ...escalationFindings(r, references));
  if ((r.distinctFrom ?? []).includes(r.id)) out.push(findings.sodSelfReference(r.name, r.id));
  if (r.plannableBy?.length && !r.discretionary)
    out.push(findings.plannableNotDiscretionary(r.name, r.id));
  const stages = [...n.stages.values()].filter((s) => s.requirements.includes(r.id));
  if (stages.length > 1) out.push(findings.stageMembership(r.name, r.id));
  out.push(...applicabilityFindings(r, references));
  return out;
}

/**
 * What a requirement's applicability names: Attributes and tables that exist, literals of each
 * Attribute's type, and of a type its table gives.
 */
function applicabilityFindings(r: NormalizedRequirement, references: References): Finding[] {
  return leaves(r.appliesWhen).flatMap((x) => {
    if ("table" in x) {
      const table = r.tables.find((t) => t.id === x.table);
      if (!table) return [findings.unknownReference(r.name, x.table, r.id)];
      const gives = [...table.rules.map((rule) => rule.result), table.output.otherwise ?? null];
      const types = gives.filter((l) => l !== null).map(literalType);
      const literal = literalsOf(x.is).find((l) => l !== null && !types.includes(literalType(l)));
      return literal === undefined
        ? []
        : [findings.testTypeMismatch(r.name, table.name, literalType(literal), r.id)];
    }
    const attribute = references.attributes.find((a) => a.slug === x.attribute);
    if (!attribute) return [findings.unknownReference(r.name, x.attribute, r.id)];
    const literal = literalsOf(x.is).find((l) => !literalMatchesType(l, attribute.type));
    return literal === undefined
      ? []
      : [findings.testTypeMismatch(r.name, attribute.name, literalType(literal), r.id)];
  });
}

/**
 * What a rule table names (docs/process-definition.md, Verification): its inputs and Policies
 * exist, and every declared value and rule entry of an input fits its type, said once per input.
 */
function tableFindings(t: RuleTable, references: References): Finding[] {
  const policies = references.policies.map((p) => p.slug);
  return [
    ...(t.cites ?? []).flatMap((p) =>
      policies.includes(p) ? [] : [findings.unknownReference(t.name, p)],
    ),
    ...t.inputs.flatMap((input, j) => {
      const attribute = references.attributes.find((a) => a.slug === input.attribute);
      if (!attribute) return [findings.unknownReference(t.name, input.attribute)];
      const cells = [input.values ?? [], ...t.rules.map((rule) => rule.when[j] as UnaryTests)];
      const literal = cells.flatMap(literalsOf).find((l) => !literalMatchesType(l, attribute.type));
      return literal === undefined
        ? []
        : [findings.testTypeMismatch(t.name, attribute.name, literalType(literal))];
    }),
  ];
}

/** What a deadline counted from a fact needs: a `date` Attribute that exists, months or days, and no second deadline. */
function deadlineFindings(r: NormalizedRequirement, references: References): Finding[] {
  const from = r.deadlineFrom;
  if (!from) return [];
  const out: Finding[] = [];
  const attribute = references.attributes.find((a) => a.slug === from.fact);
  if (!attribute) out.push(findings.unknownReference(r.name, from.fact, r.id));
  else if (attribute.type !== "date" || attribute.multiValue)
    out.push(
      findings.deadlineFactType(r.name, attribute.name, r.id, attribute.multiValue || undefined),
    );
  if (!from.months && !from.days)
    out.push(findings.deadlineEmpty(r.name, attribute?.name ?? from.fact, r.id));
  if (r.deadlineHours !== undefined) out.push(findings.deadlineTwice(r.name, r.id));
  return out;
}

/** Whom an assignment policy names, compared as verification matches members: without regard to case. */
const policyKey = (p: NormalizedRequirement["assignment"]): string =>
  "role" in p
    ? `role:${p.role}`
    : `members:${[...new Set(p.members.map(memberKey))].sort(byCodeUnit)}`;

/** What an escalation needs: a deadline, a rule anyone it adds can decide under, and new people who exist. */
function escalationFindings(r: NormalizedRequirement, references: References): Finding[] {
  const to = r.escalation?.to;
  if (!to) return [];
  const out: Finding[] = [];
  if (!r.deadlineFrom && r.deadlineHours === undefined)
    out.push(findings.escalationWithoutDeadline(r.name, r.id));
  if ("all" in r.satisfiedBy) out.push(findings.escalationUnderAll(r.name, r.id));
  if (policyKey(to) === policyKey(r.assignment)) out.push(findings.escalationToSame(r.name, r.id));
  const known = new Set(references.members.map(memberKey));
  const named = "role" in to ? [to.role] : to.members;
  const exists = (x: string) =>
    "role" in to ? references.roles.includes(x) : known.has(memberKey(x));
  for (const x of named) if (!exists(x)) out.push(findings.unknownReference(r.name, x, r.id));
  if (named.length === 0)
    out.push(findings.unsatisfiable(r.name, "its escalation asks no one", r.id));
  return out;
}

/** The other Requirements a separation-of-duties rule names, leaving out itself and unknown ids. */
const sodPartners = (r: NormalizedRequirement, n: Normalized): NormalizedRequirement[] =>
  (r.distinctFrom ?? []).flatMap((otherId) => {
    const other = otherId === r.id ? undefined : n.requirements.get(otherId);
    return other ? [other] : [];
  });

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

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function structureFindings(n: Normalized, references: References): Finding[] {
  const out: Finding[] = [];
  const edges = graph(n);
  const cycle = findCycle(edges);
  if (cycle) out.push(cycleFinding(cycle, n));
  const requirements = [...n.requirements.values()];
  out.push(...requirements.flatMap((r) => sodOrderFindings(r, n, edges)));
  if (requirements.some((r) => sodPartners(r, n).length > 0)) out.push(findings.sodUnverified());
  for (const m of n.milestones.values()) {
    for (const id of m.requires) {
      const r = n.requirements.get(id);
      if (!r) continue;
      if (r.discretionary) {
        out.push(findings.milestoneRequiresDiscretionary({ milestone: m, requirement: r }));
      }
      if (r.appliesWhen && !satisfiable(r.appliesWhen)) {
        out.push(findings.unreachableMilestone({ milestone: m, requirement: r }));
      }
    }
  }
  const finals = [...n.milestones.values()].filter((m) => m.final);
  const rejects = [...n.requirements.values()].some((r) =>
    r.outcomes.some((o) => o.effect === "rejects"),
  );
  if (finals.length === 0 && !rejects) out.push(findings.noFinal());
  const approved = finals.filter((m) => m.final === "approved");
  const mandatory = [...n.requirements.values()].filter(
    (r) => r.enforcement !== "standard" && !r.discretionary,
  );
  const holds = new Set(mandatory.map((r) => r.id));
  for (const m of approved) {
    const covered = new Set<string>(m.requires);
    for (const node of ancestors(edges, milestoneNode(m.id)))
      if (isRequirementNode(node)) covered.add(nodeId(node));
    for (const r of mandatory) {
      if (!covered.has(r.id)) {
        holds.delete(r.id);
        out.push(
          findings.mandatoryBypass({ milestone: m, requirement: r, enforcement: r.enforcement }),
        );
      }
    }
  }
  if (approved.length > 0) {
    for (const r of mandatory) if (holds.has(r.id)) out.push(findings.mandatoryHolds(r.name, r.id));
  }
  const names = {
    attributes: bySlug(references.attributes),
    tables: tableNames(n.definition.tables),
  };
  const policyNames = bySlug(references.policies);
  for (const r of n.requirements.values()) {
    if (!r.appliesWhen) continue;
    out.push(
      findings.applicabilityExplained(
        r.name,
        describeApplicability(r.appliesWhen, names),
        (r.cites ?? []).map((p) => policyNames[p] ?? p),
        r.id,
      ),
    );
  }
  return out;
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
    const key = `${f.code}|${f.message}|${f.checkIds}`;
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
      findings.duplicateId(parts, id),
    ),
  );

/** Verification on `check-process` and `save-process-version` (docs/process-definition.md). */
export function verify(definition: ProcessDefinition, references: References): VerificationReport {
  const n = normalize(definition);
  return report([
    ...duplicateIdFindings({
      requirements: definition.requirements,
      stages: definition.stages ?? [],
      milestones: definition.milestones,
      tables: definition.tables ?? [],
      checks: checksOf(definition).map((c) => c.check),
    }),
    ...referenceFindings(n, references),
    ...(definition.tables ?? []).flatMap((t) => [
      ...tableFindings(t, references),
      ...ruleFindings(t, references),
    ]),
    ...[...n.requirements.values()].flatMap((r) => requirementFindings(r, n, references)),
    ...structureFindings(n, references),
    ...checkFindings(n, references),
  ]);
}

/** The per-Requirement subset, for a Requirement added inline to a Case. */
export function verifyRequirement(
  requirement: Requirement,
  definition: ProcessDefinition,
  references: References,
): VerificationReport {
  const merged: ProcessDefinition = {
    ...definition,
    requirements: [...definition.requirements.filter((r) => r.id !== requirement.id), requirement],
  };
  const n = normalize(merged);
  const r = n.requirements.get(requirement.id) as NormalizedRequirement;
  const cycle = findCycle(graph(n));
  return report([
    ...referenceFindings(n, references).filter((f) => f.requirementIds?.includes(requirement.id)),
    ...requirementFindings(r, n, references),
    ...(cycle?.includes(requirementNode(requirement.id)) ? [cycleFinding(cycle, n)] : []),
    ...checkFindings(n, references).filter((f) => f.requirementIds?.includes(requirement.id)),
    // The definition was verified when saved, so a Check id repeated now is on the added Requirement.
    ...duplicateIdFindings({ checks: checksOf(merged).map((c) => c.check) }),
  ]);
}
