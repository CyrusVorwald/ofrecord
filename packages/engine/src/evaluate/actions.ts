import type { Action, ActorKind, Authority, Refusal } from "@ofrecord/schemas";
import { refusals, statusPhrase } from "../refusals.ts";
import type { Actor, CaseState } from "../state.ts";
import { isActive, isDecidable, isHeld, isPending, isSettled, isWorkable } from "../status.ts";
import { actorName, requirementName, waitsFor } from "./names.ts";
import { policiesInForce } from "./policies.ts";
import type { CaseAnalysis, RequirementAnalysis } from "./requirements.ts";

/** Permissions from docs/tenancy-and-authorization.md. */
export const permissions = {
  complete: "project.assignments.complete",
  manageAssignments: "project.assignments.manage",
  route: "project.route",
  waive: "project.waive",
  write: "project.write",
} as const;
export type Permission = (typeof permissions)[keyof typeof permissions];

/** Only a person may make a judgement (docs/tenancy-and-authorization.md, Actors). */
export const isPerson = (kind: ActorKind): boolean =>
  kind === "member" || kind === "external_participant";

/** The authority a reassignment rests on: managing assignments, or being asked when the Requirement allows it. */
export const reassignAuthority = (actor: Actor): Authority =>
  actor.permissions.includes(permissions.manageAssignments) ? "assignments.manage" : "assignee";

/** The reassignment in force since the Requirement's last reset, if any. */
export const reassignmentOf = (a: RequirementAnalysis, state: CaseState) =>
  [...state.reassignments]
    .filter((r) => r.requirementId === a.id && r.sequence > a.decisions.lastReset)
    .sort((x, y) => y.sequence - x.sequence)[0];

/** Actor ids currently asked: reassignment first, else the eligible set. */
export function askedOf(a: RequirementAnalysis, state: CaseState): string[] {
  const eligible = state.eligibility[a.id] ?? [];
  const reassignment = reassignmentOf(a, state);
  if (reassignment?.actorIds) return reassignment.actorIds.filter((id) => eligible.includes(id));
  return eligible;
}

/** A review or approval is a judgement, which only a person may make (docs/tenancy-and-authorization.md, Actors). */
export const isJudgement = (kind: RequirementAnalysis["spec"]["kind"]): boolean =>
  kind === "review" || kind === "approval";

/**
 * Why an Actor may not decide a Requirement, or null when they may: a person for judgements, with the
 * permission, eligible, and not barred by separation of duties (docs/case-model.md, Authority). The
 * actions list and the `decide` refusal both come from here, so they cannot disagree.
 */
export function decideRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Refusal | null {
  const name = actorName(state.names.actors, actor.id);
  if (!isPerson(actor.kind) && isJudgement(a.spec.kind)) {
    return refusals.notHuman(name, a.spec.name);
  }
  if (!actor.permissions.includes(permissions.complete)) {
    return refusals.permission(name, `decide ${a.spec.name}`);
  }
  if (!(state.eligibility[a.id] ?? []).includes(actor.id)) {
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
    return refusals.notWorkable(a.spec.name, "reassigned", statusPhrase[a.status]);
  }
  if ("all" in a.spec.satisfiedBy) return refusals.reassignAll(a.spec.name);
  if (actor.permissions.includes(permissions.manageAssignments)) return null;
  if (a.spec.reassignableByAssignee && askedOf(a, state).includes(actor.id)) return null;
  return refusals.reassignNotAllowed(actorName(state.names.actors, actor.id), a.spec.name);
}

/** Why a Requirement may not be waived now, or null; the command and the actions list both read it. */
export function waiveRefusal(a: RequirementAnalysis, analysis: CaseAnalysis): Refusal | null {
  if (a.status === "blocked") return refusals.waiveBlocked(a.spec.name, waitsFor(analysis, a));
  if (isPending(a.status)) return null;
  return refusals.notWorkable(a.spec.name, "waived", statusPhrase[a.status]);
}

/**
 * Why a Requirement may not be removed now, or null; the command and the actions list both read
 * it. What it waits for holds first, so no mandatory Requirement is passed by.
 */
export function removeRefusal(a: RequirementAnalysis, analysis: CaseAnalysis): Refusal | null {
  if (a.spec.enforcement !== "standard") return refusals.mandatoryRemoval(a.spec.name);
  if (a.status !== "blocked") return null;
  return refusals.blocked(a.spec.name, "removed", waitsFor(analysis, a));
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function actionsFor(
  analysis: CaseAnalysis,
  state: CaseState,
  actor: Actor,
  now: Date,
): Action[] {
  if (analysis.ended) return [];
  const out: Action[] = [];
  const has = (p: string) => actor.permissions.includes(p);
  if (has(permissions.write)) out.push({ command: "add-evidence" }, { command: "set-fact" });
  for (const id of analysis.order) {
    const a = analysis.requirements.get(id) as RequirementAnalysis;
    if (!isActive(a)) continue;
    const pending = isPending(a.status);
    const mayDecide = decideRefusal(a, actor, state, analysis) === null;
    const inForce = policiesInForce(state, a.spec.cites ?? [], now).missing.length === 0;
    if (pending && inForce && mayDecide) {
      out.push({
        command: "decide",
        requirementId: id,
        outcomes: a.spec.outcomes.map((o) => o.name),
        authority: "eligibility",
      });
    }
    if (isDecidable(a.status) && inForce && mayDecide) {
      for (const decisionId of a.decisions.affected.keys()) {
        out.push({ command: "reconfirm", requirementId: id, decisionId, authority: "eligibility" });
      }
    }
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
    if (isSettled(a.status) && has(permissions.route)) {
      out.push({ command: "reopen-requirement", requirementId: id, authority: "route" });
    }
    if (has(permissions.route) && !removeRefusal(a, analysis)) {
      out.push({ command: "remove-requirement", requirementId: id, authority: "route" });
    }
  }
  if (has(permissions.route)) {
    for (const r of analysis.normalized.requirements.values()) {
      const existing = analysis.requirements.get(r.id);
      if (r.discretionary && !(existing?.present ?? false)) {
        out.push({
          command: "add-requirement",
          requirementId: r.id,
          name: r.name,
          authority: "route",
        });
      }
    }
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
