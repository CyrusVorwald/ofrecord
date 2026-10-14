import type { ProcessDefinition, Requirement } from "@ofrecord/schemas";
import { checkInputs, checksOf } from "./checks.ts";
import { leaves } from "./definition.ts";

/** A place a definition names an Attribute by slug, and the Requirement, rule table, or Check there. */
export interface AttributeReference {
  slug: string;
  part: "requirement" | "table" | "check";
  id: string;
  name: string;
}

/** The Attribute whose Party a policy asks, by `partyAttribute` (2). */
const partySlugs = (policy: Requirement["assignment"] | undefined): string[] =>
  policy && "partyAttribute" in policy ? [policy.partyAttribute] : [];

/**
 * The Attributes a Requirement names: in its applicability's tests, as its deadline's and its
 * opening day's fact, and as the Party whom it, its escalation, or a Condition's owner, verifier, or
 * escalation asks.
 */
const requirementSlugs = (r: Requirement): string[] => [
  ...leaves(r.appliesWhen).flatMap((x) => ("attribute" in x ? [x.attribute] : [])),
  ...[r.deadlineFrom, r.opensFrom].flatMap((from) => (from ? [from.fact] : [])),
  ...[r.assignment, r.escalation?.to].flatMap(partySlugs),
  ...(r.outcomes ?? []).flatMap((o) =>
    o.condition
      ? [o.condition.owner, o.condition.verifier, o.condition.escalation?.to].flatMap(partySlugs)
      : [],
  ),
];

/**
 * Every place a definition names an Attribute, Requirements first, then rule tables by their
 * inputs, then Checks by the facts they read and compare with, each in the order written: what
 * verification looks up, and what `archive-attribute` refuses to archive while a current version
 * names it (docs/process-definition.md, Verification).
 */
export function attributeReferences(d: ProcessDefinition): AttributeReference[] {
  const at =
    (part: AttributeReference["part"], { id, name }: { id: string; name: string }) =>
    (slug: string): AttributeReference => ({ slug, part, id, name });
  return [
    ...d.requirements.flatMap((r) => requirementSlugs(r).map(at("requirement", r))),
    ...(d.tables ?? []).flatMap((t) => t.inputs.map((i) => at("table", t)(i.attribute))),
    ...checksOf(d).flatMap(({ check }) =>
      checkInputs(check).flatMap((input) =>
        "fact" in input ? [at("check", check)(input.fact)] : [],
      ),
    ),
  ];
}

const partWords: Record<AttributeReference["part"], string> = {
  requirement: "",
  table: "the rule table ",
  check: "the check ",
};

/**
 * The parts of a definition that name the attribute, each once, in `attributeReferences`' order:
 * "Legal review", "the rule table Vendor risk", "the check Within budget".
 */
export const attributeUses = (d: ProcessDefinition, slug: string): string[] => [
  ...new Set(
    attributeReferences(d)
      .filter((x) => x.slug === slug)
      .map((x) => `${partWords[x.part]}${x.name}`),
  ),
];
