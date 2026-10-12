import type {
  Finding,
  Literal,
  ProcessDefinition,
  Requirement,
  RuleTable,
  UnaryTests,
  VerificationReport,
} from "@ofrecord/schemas";
import { checksOf } from "./checks.ts";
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
import { findings } from "./findings.ts";
import type { References } from "./state.ts";
import {
  byCodeUnit,
  bySlug,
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

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
function referenceFindings(n: Normalized, references: References): Finding[] {
  const out: Finding[] = [];
  const policySlugs = references.policies.map((p) => p.slug);
  const documentTypeSlugs = references.documentTypes.map((d) => d.slug);
  const requirementIds = new Set(n.order);
  const milestoneIds = new Set(n.milestones.keys());
  const d = n.definition;
  if (!references.forms.includes(d.intake)) out.push(findings.unknownReference(d.name, d.intake));
  for (const r of n.requirements.values()) {
    const miss = (name: string) => out.push(findings.unknownReference(r.name, name, r.id));
    for (const dep of r.dependsOn ?? [])
      if (!requirementIds.has(dep) && !milestoneIds.has(dep)) miss(dep);
    for (const x of unknownNamed(r.assignment, references)) miss(x);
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
  if (!r.outcomes.some((o) => isSatisfying(o.effect)))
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
  out.push(
    ...partyFindings(r, n, references),
    ...deadlineFindings(r, references),
    ...escalationFindings(r, references),
    ...conditionFindings(r, n, references),
  );
  if ((r.distinctFrom ?? []).includes(r.id)) out.push(findings.sodSelfReference(r.name, r.id));
  if (isJudgement(r) && !r.distinctFromSubmitter) out.push(findings.sodSubmitter(r.name, r.id));
  if (r.plannableBy?.length && !r.discretionary)
    out.push(findings.plannableNotDiscretionary(r.name, r.id));
  const stages = [...n.stages.values()].filter((s) => s.requirements.includes(r.id));
  if (stages.length > 1) out.push(findings.stageMembership(r.name, r.id));
  out.push(...applicabilityFindings(r, references));
  return out;
}

/** `test-type-mismatch` for the first literal of the wrong type, as `item` compares `what`. */
const mismatch = (wrong: Literal[], item: string, what: string, id?: string): Finding[] =>
  wrong.slice(0, 1).map((l) => findings.testTypeMismatch(item, what, literalType(l), id));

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
      const wrong = literalsOf(x.is).filter((l) => l !== null && !types.includes(literalType(l)));
      return mismatch(wrong, r.name, table.name, r.id);
    }
    const attribute = attributeOf(references, x.attribute);
    if (!attribute) return [findings.unknownReference(r.name, x.attribute, r.id)];
    const wrong = literalsOf(x.is).filter((l) => !literalMatchesType(l, attribute.type));
    return mismatch(wrong, r.name, attribute.name, r.id);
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
      const attribute = attributeOf(references, input.attribute);
      if (!attribute) return [findings.unknownReference(t.name, input.attribute)];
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
  if (!("partyAttribute" in r.assignment)) return out;
  const name = attributeName(r.assignment.partyAttribute, references);
  const asked = r.requires?.documents?.map((d) => d.type) ?? [];
  const held = [
    ...(r.checks ?? []),
    ...(n.definition.documentTypes ?? []).flatMap((t) => (asked.includes(t.type) ? t.checks : [])),
  ].filter((c) => c.setting !== "advise");
  return [
    ...out,
    ...(r.kind === "review" || r.kind === "approval"
      ? [findings.partyAttributeJudgement(r.name, name, r.id, r.kind)]
      : []),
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

/** A review or an approval: the judgements separation of duties and deadlines are for. */
const isJudgement = (r: { kind: string }) => r.kind === "review" || r.kind === "approval";

/** The name of the Attribute a slug names, or the slug. */
const attributeName = (slug: string, references: References): string =>
  attributeOf(references, slug)?.name ?? slug;

/** How many kinds of deadline a Requirement sets: hours, business days, a fact. */
const deadlineKinds = (r: NormalizedRequirement): number =>
  [r.deadlineHours, r.deadlineBusinessDays, r.deadlineFrom].filter((x) => x !== undefined).length;

/**
 * What a deadline needs: one kind at most, and for one counted from a fact a `date` Attribute that
 * exists and months or days; a review or approval with none can wait forever, which is said.
 */
function deadlineFindings(r: NormalizedRequirement, references: References): Finding[] {
  const out: Finding[] = [];
  const kinds = deadlineKinds(r);
  if (kinds > 1) out.push(findings.deadlineTwice(r.name, r.id));
  if (kinds === 0 && isJudgement(r)) out.push(findings.reviewWithoutDeadline(r.name, r.id));
  const from = r.deadlineFrom;
  if (!from) return out;
  const attribute = attributeOf(references, from.fact);
  if (!attribute) out.push(findings.unknownReference(r.name, from.fact, r.id));
  else if (attribute.type !== "date" || attribute.multiValue)
    out.push(
      findings.deadlineFactType(r.name, attribute.name, r.id, attribute.multiValue || undefined),
    );
  if (!from.months && !from.days)
    out.push(findings.deadlineEmpty(r.name, attribute?.name ?? from.fact, r.id));
  return out;
}

/** Whom an assignment policy names, compared as verification matches members: without regard to case. */
const policyKey = (p: NormalizedRequirement["assignment"]): string => {
  if ("role" in p) return `role:${p.role}`;
  if ("partyAttribute" in p) return `party:${p.partyAttribute}`;
  return `members:${[...new Set(p.members.map(memberKey))].sort(byCodeUnit)}`;
};

/** What an escalation needs: a deadline, a rule anyone it adds can decide under, and new people who exist. */
function escalationFindings(r: NormalizedRequirement, references: References): Finding[] {
  const to = r.escalation?.to;
  if (!to) return [];
  const out: Finding[] = [];
  if (deadlineKinds(r) === 0) out.push(findings.escalationWithoutDeadline(r.name, r.id));
  if ("all" in r.satisfiedBy) out.push(findings.escalationUnderAll(r.name, r.id));
  if (policyKey(to) === policyKey(r.assignment)) out.push(findings.escalationToSame(r.name, r.id));
  if ("partyAttribute" in to) {
    out.push(
      findings.partyAttributeEscalation(r.name, attributeName(to.partyAttribute, references), r.id),
    );
    return out;
  }
  for (const x of unknownNamed(to, references))
    out.push(findings.unknownReference(r.name, x, r.id));
  if (("role" in to ? [to.role] : to.members).length === 0)
    out.push(findings.unsatisfiable(r.name, "its escalation asks no one", r.id));
  return out;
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
  return r.outcomes.flatMap((o) => {
    if (o.effect !== "satisfies_with_condition")
      return o.condition ? [findings.conditionUnused(o.name, r.name, r.id)] : [];
    const c = o.condition;
    if (!c) return [findings.conditionMissing(o.name, r.name, r.id)];
    const miss = (name: string) => findings.unknownReference(r.name, name, r.id);
    return [
      ...("milestone" in c.blocks && !n.milestones.has(c.blocks.milestone)
        ? [miss(c.blocks.milestone)]
        : []),
      ...[c.owner, c.verifier].flatMap((p) => unknownNamed(p, references).map(miss)),
    ];
  });
}

/** The Role or the Members an assignment policy names that do not exist. */
function unknownNamed(policy: NormalizedRequirement["assignment"], references: References) {
  if ("role" in policy) return references.roles.includes(policy.role) ? [] : [policy.role];
  if ("partyAttribute" in policy)
    return attributeOf(references, policy.partyAttribute) ? [] : [policy.partyAttribute];
  const known = new Set(references.members.map(memberKey));
  // Phase 3 policies, an agent or an automation, name neither.
  return (policy.members ?? []).filter((m) => !known.has(memberKey(m)));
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
  if (requirements.some((r) => r.distinctFromSubmitter || sodPartners(r, n).length > 0))
    out.push(findings.sodUnverified());
  out.push(...reminderFindings(n, requirements));
  for (const m of n.milestones.values()) {
    for (const id of m.requires) {
      const r = n.requirements.get(id);
      if (!r) continue;
      if (r.discretionary) {
        out.push(findings.milestoneRequiresDiscretionary({ milestone: m, requirement: r }));
      }
      if (!satisfiable(r, references)) {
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

/** Each Requirement that takes an id a Condition's Requirements are given (2). */
const reservedIdFindings = (requirements: Requirement[]): Finding[] =>
  requirements
    .filter((r) => /-condition-[1-9]\d*-(provide|verify)$/.test(r.id))
    .map((r) => findings.reservedId(r.name, r.id));

/** Verification on `check-process` and `save-process-version` (docs/process-definition.md). */
export function verify(definition: ProcessDefinition, references: References): VerificationReport {
  const n = normalize(definition);
  return report([
    ...reservedIdFindings(definition.requirements),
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
      ...tableRuleFindings(t, references),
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
    ...reservedIdFindings([requirement]),
    // The definition was verified when saved, so a Check id repeated now is on the added Requirement.
    ...duplicateIdFindings({ checks: checksOf(merged).map((c) => c.check) }),
  ]);
}
