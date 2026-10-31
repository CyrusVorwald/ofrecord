import type { Finding, ProcessDefinition } from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import { type Normalized, type NormalizedRequirement, normalize } from "./definition.ts";
import { findings } from "./findings.ts";
import type { References } from "./state.ts";

/** How many decisions a Requirement needs before it is satisfied: one for any or all, else its count. */
const needed = (r: { satisfiedBy: NormalizedRequirement["satisfiedBy"] }) =>
  "atLeast" in r.satisfiedBy ? r.satisfiedBy.atLeast : 1;

/** The other Requirements a separation-of-duties rule names, leaving out itself and unknown ids. */
export const sodPartners = (r: NormalizedRequirement, n: Normalized): NormalizedRequirement[] =>
  (r.distinctFrom ?? []).flatMap((otherId) => {
    const other = otherId === r.id ? undefined : n.requirements.get(otherId);
    return other ? [other] : [];
  });

/** Whether separation of duties keeps anyone apart from deciding the Requirement. */
export const separated = (r: NormalizedRequirement, n: Normalized) =>
  r.distinctFromSubmitter === true || sodPartners(r, n).length > 0;

/**
 * The ids of the reviews and approvals separation of duties keeps apart from someone that name no
 * fallback: the ones a template's setup asks a fallback role for, and that verification warns of
 * when it cannot count today's membership (docs/process-definition.md, Fallback).
 */
export function fallbackAsked(definition: ProcessDefinition): string[] {
  const n = normalize(definition);
  return [...n.requirements.values()]
    .filter((r) => isJudgement(r.kind) && !r.fallback && separated(r, n))
    .map((r) => r.id);
}

/**
 * Who could decide a review or approval today, as far as the membership read says (wave 7, AU-8):
 * the people its Role is held by in the Project, or the people it names, less as many of them as
 * separation of duties may keep apart: the person who submitted the case, where one of them may
 * start a case, and the deciders of each partner, where they may be among them. Undefined when the
 * membership was not read, or it asks a Party or an App, whose people are known once a case starts.
 */
export function staffing(r: NormalizedRequirement, n: Normalized, references: References) {
  const held = references.roleHolders;
  if (!held || !isJudgement(r.kind)) return undefined;
  const policy = r.assignment;
  const role = "role" in policy ? policy.role : undefined;
  // Named people are known by email, not as Actors: each of them may be kept apart.
  const pool = role !== undefined ? (held.byRole[role] ?? []) : undefined;
  const people = pool?.length ?? ("members" in policy ? policy.members.length : undefined);
  if (people === undefined) return undefined;
  const among = (ids: readonly string[]) =>
    pool ? pool.filter((id) => ids.includes(id)).length : people;
  const submitter = r.distinctFromSubmitter === true && among(held.starters) > 0;
  const partners = sodPartners(r, n).flatMap((p) => {
    const theirs = "role" in p.assignment ? held.byRole[p.assignment.role] : undefined;
    const shared = Math.min(needed(p), theirs ? among(theirs) : people);
    return shared > 0 ? [{ name: p.name, needed: shared }] : [];
  });
  const apart = (submitter ? 1 : 0) + partners.reduce((t, p) => t + p.needed, 0);
  return {
    short: people - apart < needed(r),
    /** Staffed today but kept apart from someone with no fallback: the note that stays (S8). */
    note: () =>
      separated(r, n)
        ? [
            findings.fallbackUnnamed({
              requirement: r,
              ...(role === undefined ? {} : { role }),
              fewest: needed(r) + apart,
            }),
          ]
        : [],
    finding: () =>
      findings.fewEligible({
        requirement: r,
        asOf: held.asOf,
        people,
        ...(role === undefined ? {} : { role }),
        needed: needed(r),
        submitter,
        partners,
      }),
  };
}

/**
 * The finding about who could decide a Requirement with no fallback, once membership is read: a
 * dated warning that it may be left with no one, where too few people could decide it today; where
 * enough could and separation of duties keeps someone apart, a standing note that no fallback is
 * named, since who holds a role changes after the version is saved (review S8). Undefined when membership says nothing about it.
 */
export function staffingFindings(
  r: NormalizedRequirement,
  n: Normalized,
  references: References,
): Finding[] | undefined {
  const known = staffing(r, n, references);
  if (!known) return undefined;
  return known.short ? [known.finding()] : known.note();
}
