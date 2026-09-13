import type { Action } from "@ofrecord/schemas";
import type { Actor, CaseState } from "../state.ts";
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

const humanKinds = new Set(["member", "external_participant"]);

/** Actor ids currently asked: reassignment first, else the eligible set. */
export function askedOf(a: RequirementAnalysis, state: CaseState): string[] {
  const eligible = state.eligibility[a.id] ?? [];
  const reassignment = [...state.reassignments]
    .filter((r) => r.requirementId === a.id && r.sequence > a.decisions.lastReset)
    .sort((x, y) => y.sequence - x.sequence)[0];
  if (reassignment?.actorIds) return reassignment.actorIds.filter((id) => eligible.includes(id));
  return eligible;
}

/** Whether an Actor may decide a Requirement: a person, with the permission, eligible, and not barred. */
export function mayDecide(a: RequirementAnalysis, actor: Actor, state: CaseState): boolean {
  if (!humanKinds.has(actor.kind) && (a.spec.kind === "review" || a.spec.kind === "approval")) {
    return false;
  }
  if (!actor.permissions.includes(permissions.complete)) return false;
  if (!(state.eligibility[a.id] ?? []).includes(actor.id)) return false;
  return !a.barred.has(actor.id);
}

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
    if (!a.present || !a.applies) continue;
    const workable = a.status === "open" || a.status === "needs_reconfirmation";
    const decidable =
      workable && policiesInForce(state, a.spec.cites ?? [], now).missing.length === 0;
    if (decidable && mayDecide(a, actor, state)) {
      out.push({
        command: "decide",
        requirementId: id,
        outcomes: a.spec.outcomes.map((o) => o.name),
        authority: "eligibility",
      });
    }
    if (a.status !== "blocked" && mayDecide(a, actor, state)) {
      for (const decisionId of a.decisions.affected.keys()) {
        out.push({ command: "reconfirm", requirementId: id, decisionId, authority: "eligibility" });
      }
    }
    if (workable && has(permissions.waive)) {
      out.push({ command: "waive-requirement", requirementId: id, authority: "waive" });
    }
    if ((workable || a.status === "blocked") && !("all" in a.spec.satisfiedBy)) {
      const assignee = a.spec.reassignableByAssignee && askedOf(a, state).includes(actor.id);
      if (has(permissions.manageAssignments) || assignee) {
        out.push({
          command: "reassign",
          requirementId: id,
          authority: has(permissions.manageAssignments) ? "assignments.manage" : "assignee",
        });
      }
    }
    if ((a.status === "satisfied" || a.status === "waived") && has(permissions.route)) {
      out.push({ command: "reopen-requirement", requirementId: id, authority: "route" });
    }
    if (a.spec.enforcement === "standard" && has(permissions.route)) {
      out.push({ command: "remove-requirement", requirementId: id, authority: "route" });
    }
  }
  if (has(permissions.route)) {
    for (const r of analysis.normalized.requirements.values()) {
      const existing = analysis.requirements.get(r.id);
      if (r.discretionary && !(existing?.present ?? false)) {
        out.push({ command: "add-requirement", requirementId: r.id, authority: "route" });
      }
    }
    const addedOpen = [...analysis.requirements.values()].some(
      (a) =>
        a.origin === "added" &&
        a.present &&
        a.applies &&
        !["satisfied", "waived"].includes(a.status),
    );
    if (!addedOpen) out.push({ command: "close-case", authority: "route" });
    out.push({ command: "migrate-case", authority: "route" });
  }
  return out;
}
