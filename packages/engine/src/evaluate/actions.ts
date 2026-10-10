import type { Action, Authority, Refusal } from "@ofrecord/schemas";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Actor, CaseState } from "../state.ts";
import { isActive, isDecidable, isHeld, isPending, isReopenable, isWorkable } from "../status.ts";
import { actorName, requirementName, waitsFor } from "./names.ts";
import { policiesInForce } from "./policies.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/** Permissions from docs/tenancy-and-authorization.md. */
export const permissions = {
  complete: "project.assignments.complete",
  manageAssignments: "project.assignments.manage",
  override: "project.override",
  route: "project.route",
  waive: "project.waive",
  write: "project.write",
} as const;
export type Permission = (typeof permissions)[keyof typeof permissions];

/** Whether the Actor may add this discretionary Requirement: `route`, or a Role its `plannableBy` names. */
export const mayPlan = (state: CaseState, actor: Actor, requirementId: string): boolean =>
  actor.permissions.includes(permissions.route) ||
  (state.plannable[requirementId] ?? []).includes(actor.id);

/** Only a person may make a judgement (docs/tenancy-and-authorization.md, Actors). */
export const isPerson = (kind: Actor["kind"]): boolean =>
  kind === "member" || kind === "external_participant";

/** The authority a reassignment rests on: managing assignments, or being asked when the Requirement allows it. */
export const reassignAuthority = (actor: Actor): Authority =>
  actor.permissions.includes(permissions.manageAssignments) ? "assignments.manage" : "assignee";

/** `base`, then the Actors an escalation in force added, who are never among those already asked. */
const withEscalated = (base: string[], a: RequirementAnalysis): string[] => [
  ...base,
  ...(a.escalated?.actorIds ?? []),
];

/** Actor ids eligible now: the assignment policy's, then those an escalation in force added. */
export const eligibleOf = (a: RequirementAnalysis, state: CaseState): string[] =>
  withEscalated(state.eligibility[a.id] ?? [], a);

/** Actor ids its own policy asks: a reassignment's, else the policy's eligible set. */
export function ownAskedOf(a: RequirementAnalysis, state: CaseState): string[] {
  const eligible = state.eligibility[a.id] ?? [];
  const named = a.reassignment?.actorIds;
  return named ? named.filter((id) => eligible.includes(id)) : eligible;
}

/** Actor ids currently asked: those its own policy asks, then those an escalation in force adds. */
export const askedOf = (a: RequirementAnalysis, state: CaseState): string[] =>
  withEscalated(ownAskedOf(a, state), a);

/**
 * Why an Actor may not decide a Requirement, or null when they may: a person for a judgement (a
 * review or approval, docs/tenancy-and-authorization.md, Actors), with the permission, eligible,
 * and not barred by separation of duties (docs/case-model.md, Authority). The Check Actor decides
 * only a Requirement that carries a `decide` Check (docs/assisted-submission.md, Deciding). The
 * actions list and the `decide` refusal both come from here, so they cannot disagree.
 */
export function decideRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Refusal | null {
  const name = actorName(state.names.actors, actor.id);
  if (!isPerson(actor.kind) && (a.spec.kind === "review" || a.spec.kind === "approval")) {
    return refusals.notHuman(name, `decide ${a.spec.name}`);
  }
  if (actor.kind === "check" && !a.spec.checks?.some((c) => c.setting === "decide")) {
    return refusals.noDecidingCheck(name, a.spec.name);
  }
  if (!actor.permissions.includes(permissions.complete)) {
    return refusals.permission(name, `decide ${a.spec.name}`);
  }
  if (!eligibleOf(a, state).includes(actor.id)) {
    return refusals.notEligible(name, `decide ${a.spec.name}`);
  }
  const other = a.barred.get(actor.id);
  if (other) {
    return refusals.separationOfDuties(name, requirementName(analysis, other), a.spec.name);
  }
  return null;
}

/**
 * Why an Actor who may write may not add evidence toward a Requirement, or null when it is asked of
 * them or they manage the route (DECISIONS.md). The actions list, the `add-evidence` refusal, and
 * the check before an uploaded file is read all come from here.
 */
export function addEvidenceRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (askedOf(a, state).includes(actor.id) || actor.permissions.includes(permissions.route))
    return null;
  const name = actorName(state.names.actors, actor.id);
  return refusals.notEligible(name, `add evidence toward ${a.spec.name}`);
}

/**
 * Why an Actor may not reassign a Requirement, or null when they may: workable, not asking everyone
 * named, and they manage assignments or are asked where it allows that. The actions list and the
 * `reassign` refusal both come from here, so they cannot disagree.
 */
export function reassignRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (!isWorkable(a.status)) {
    return refusals.notOpen(a.spec.name, "reassigned", statusPhrase[a.status]);
  }
  if ("all" in a.spec.satisfiedBy) return refusals.reassignAll(a.spec.name);
  if (actor.permissions.includes(permissions.manageAssignments)) return null;
  if (a.spec.reassignableByAssignee && askedOf(a, state).includes(actor.id)) return null;
  return refusals.reassignNotAllowed(actorName(state.names.actors, actor.id), a.spec.name);
}

/** Why a Requirement may not be waived now, or null; the command and the actions list both read it. */
export function waiveRefusal(a: RequirementAnalysis, analysis: CaseAnalysis): Refusal | null {
  if (a.spec.enforcement === "strict") return refusals.mandatory(a.spec.name, "strict", "waived");
  if (a.status === "vetoed") return refusals.vetoed(a.spec.name);
  if (a.status === "blocked") return refusals.waiveBlocked(a.spec.name, waitsFor(analysis, a));
  if (isPending(a.status)) return null;
  return refusals.notOpen(a.spec.name, "waived", statusPhrase[a.status]);
}

/**
 * Why a Requirement may not be removed now, or null; the command and the actions list both read
 * it. What it waits for holds first, so no mandatory Requirement is passed by.
 */
export function removeRefusal(a: RequirementAnalysis, analysis: CaseAnalysis): Refusal | null {
  const { enforcement } = a.spec;
  if (enforcement !== "standard") return refusals.mandatory(a.spec.name, enforcement, "removed");
  if (a.status === "vetoed") return refusals.vetoed(a.spec.name);
  if (a.status !== "blocked") return null;
  return refusals.blocked(a.spec.name, "removed", waitsFor(analysis, a));
}

/** Why an Actor may not override a veto: not a person, without `project.override`, or nothing vetoed. */
export function overrideRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  const name = actorName(state.names.actors, actor.id);
  const act = `override the veto on ${a.spec.name}`;
  if (!isPerson(actor.kind)) return refusals.notHuman(name, act);
  if (!actor.permissions.includes(permissions.override)) return refusals.permission(name, act);
  return a.status === "vetoed" ? null : refusals.notVetoed(a.spec.name);
}

/**
 * Why an Actor may not take a Requirement from its pool, or null when they may (docs/case-model.md,
 * Commands, `claim-assignment`). The actions list and the command both read it, as `releaseRefusal`.
 */
export function claimRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Refusal | null {
  const who = (id: string) => actorName(state.names.actors, id);
  const name = who(actor.id);
  if (!actor.permissions.includes(permissions.complete))
    return refusals.permission(name, `take ${a.spec.name}`);
  if (a.status === "blocked") return refusals.blocked(a.spec.name, "taken", waitsFor(analysis, a));
  if (!isPending(a.status)) return refusals.notOpen(a.spec.name, "taken", statusPhrase[a.status]);
  if (!("any" in a.spec.satisfiedBy)) return refusals.claimShared(a.spec.name);
  // A `members` policy names its people; a pool is named once a reassignment asks someone eligible.
  const named =
    a.reassignment?.actorIds || "members" in a.spec.assignment ? ownAskedOf(a, state) : [];
  if (named.length) return refusals.alreadyAssigned(a.spec.name, named.map(who));
  if (!(state.eligibility[a.id] ?? []).includes(actor.id))
    return refusals.notEligible(name, `take ${a.spec.name}`);
  const other = a.barred.get(actor.id);
  return other
    ? refusals.reassignBarred(name, a.spec.name, requirementName(analysis, other))
    : null;
}

/** Why an Actor may not give back a Requirement: only their own claim, naming them alone, is. */
export function releaseRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (!isWorkable(a.status))
    return refusals.notOpen(a.spec.name, "released", statusPhrase[a.status]);
  // Named alone: a list of one joins to its id.
  if (a.reassignment?.actorIds?.join() !== actor.id)
    return refusals.notOnlyAsked(actorName(state.names.actors, actor.id), a.spec.name);
  return a.reassignment?.claimed ? null : refusals.notClaimed(a.spec.name);
}

/** The first Outcome that satisfies, the only one a Check chooses (docs/assisted-submission.md, Deciding). */
export const checkOutcome = (spec: RequirementAnalysis["spec"]): string | undefined =>
  spec.outcomes.find((o) => o.effect === "satisfies")?.name;

/**
 * What an Actor who may decide a Requirement may do now: decide it while pending, and reconfirm each
 * affected Decision while it takes one. A Check chooses the satisfying Outcome only and never
 * reconfirms.
 */
function decisionActions(a: RequirementAnalysis, actor: Actor): Action[] {
  const byCheck = actor.kind === "check";
  const outcomes = byCheck
    ? [checkOutcome(a.spec)].filter((o) => o !== undefined)
    : a.spec.outcomes.map((o) => o.name);
  const decide: Action[] = isPending(a.status)
    ? [
        {
          command: "decide",
          requirementId: a.id,
          outcomes,
          authority: byCheck ? "check" : "eligibility",
        },
      ]
    : [];
  if (byCheck || !isDecidable(a.status)) return decide;
  return [
    ...decide,
    ...[...a.decisions.affected.keys()].map(
      (decisionId): Action => ({
        command: "reconfirm",
        requirementId: a.id,
        decisionId,
        authority: "eligibility",
      }),
    ),
  ];
}

/** Giving back one's own claim, else taking the pool, where either applies (2). */
function claimAction(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Action | null {
  const release = releaseRefusal(a, actor, state) === null;
  if (!release && claimRefusal(a, actor, state, analysis)) return null;
  const claim: Action = {
    command: "claim-assignment",
    requirementId: a.id,
    authority: "eligibility",
  };
  return release ? { ...claim, release } : claim;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function actionsFor(
  analysis: CaseAnalysis,
  state: CaseState,
  actor: Actor,
  now: Date,
): Action[] {
  const has = (p: string) => actor.permissions.includes(p);
  if (analysis.ended)
    return has(permissions.route) ? [{ command: "reopen-case", authority: "route" }] : [];
  const out: Action[] = [];
  if (has(permissions.write)) out.push({ command: "add-evidence" }, { command: "set-fact" });
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    if (!isActive(a)) continue;
    const mayDecide =
      decideRefusal(a, actor, state, analysis) === null &&
      policiesInForce(state, a.spec.cites ?? [], now).missing.length === 0;
    if (mayDecide) out.push(...decisionActions(a, actor));
    if (has(permissions.waive) && !waiveRefusal(a, analysis)) {
      out.push({ command: "waive-requirement", requirementId: id, authority: "waive" });
    }
    if (
      isWorkable(a.status) &&
      a.spec.requires?.documents?.length &&
      has(permissions.write) &&
      addEvidenceRefusal(a, actor, state) === null
    ) {
      out.push({ command: "add-evidence", requirementId: id });
    }
    if (reassignRefusal(a, actor, state) === null) {
      out.push({ command: "reassign", requirementId: id, authority: reassignAuthority(actor) });
    }
    if (overrideRefusal(a, actor, state) === null)
      out.push({ command: "override-veto", requirementId: id, authority: "override" });
    const claim = claimAction(a, actor, state, analysis);
    if (claim) out.push(claim);
    if (isReopenable(a.status) && has(permissions.route)) {
      out.push({ command: "reopen-requirement", requirementId: id, authority: "route" });
    }
    if (has(permissions.route) && !removeRefusal(a, analysis)) {
      out.push({ command: "remove-requirement", requirementId: id, authority: "route" });
    }
  }
  for (const r of analysis.normalized.requirements.values()) {
    const present = analysis.requirements.get(r.id)?.present ?? false;
    if (r.discretionary && !present && mayPlan(state, actor, r.id))
      out.push({
        command: "add-requirement",
        requirementId: r.id,
        name: r.name,
        authority: "route",
      });
  }
  if (has(permissions.route)) {
    // A Requirement written for this Case alone, named in the command.
    out.push({ command: "add-requirement", authority: "route" });
    if (openAdditions(analysis).length === 0)
      out.push({ command: "close-case", authority: "route" });
    out.push({ command: "migrate-case", authority: "route" });
  }
  return out;
}

/** Requirements added by command that are still to be done; they block closing the Case. */
export const openAdditions = (analysis: CaseAnalysis): RequirementAnalysis[] =>
  [...analysis.requirements.values()].filter(
    (a) => a.origin === "added" && isActive(a) && !isHeld(a.status),
  );
