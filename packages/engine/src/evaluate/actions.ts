import type { Action, Authority, PermissionName, Refusal } from "@ofrecord/schemas";
import { isJudgement } from "@ofrecord/schemas/lists";
import type { CommandInput } from "../commands/context.ts";
import { refusals } from "../refusals.ts";
import type { Actor, CaseState } from "../state.ts";
import {
  isActive,
  isDecidable,
  isHeld,
  isPending,
  isReopenable,
  isWorkable,
  noOneCanAct,
} from "../status.ts";
import { conditionHolds, provideOf } from "./conditions.ts";
import { SUBMITTED } from "./decisions.ts";
import { delegatorsOf } from "./delegations.ts";
import { takesAnyType } from "./evidence.ts";
import { actorName, heldBy, requirementName, waitsFor } from "./names.ts";
import { policiesInForce } from "./policies.ts";
import { type CaseAnalysis, type RequirementAnalysis, waitingOn } from "./requirements.ts";

/** Permissions from docs/tenancy-and-authorization.md. */
export const permissions = {
  /** An Organization owner's, who alone may act past separation of duties, audited. */
  orgManage: "org.manage",
  complete: "project.assignments.complete",
  manageAssignments: "project.assignments.manage",
  override: "project.override",
  route: "project.route",
  waive: "project.waive",
  write: "project.write",
} as const satisfies Record<string, PermissionName>;
type Permission = (typeof permissions)[keyof typeof permissions];

/**
 * The permission each command rests on before anything about it is read, with the verb its refusal
 * completes "does not have permission to" with. A decision rests on who is asked, a reassignment
 * on managing assignments or being asked, a claim on being in the pool, and adding a Requirement
 * on `route` or the Requirement's `plannableBy`, so their handlers check those, a non-person first.
 */
export const commandPermissions: Partial<
  Record<CommandInput["command"] | "claim-assignment", readonly [Permission, string]>
> = {
  "add-evidence": [permissions.write, "add evidence"],
  "set-fact": [permissions.write, "change this case"],
  "remove-requirement": [permissions.route, "remove a step"],
  "waive-requirement": [permissions.waive, "waive a step"],
  "override-veto": [permissions.override, "override a veto"],
  "reopen-requirement": [permissions.route, "reopen a step"],
  "close-case": [permissions.route, "close this case"],
  "reopen-case": [permissions.route, "reopen this case"],
  "migrate-case": [permissions.route, "migrate this case"],
};

/**
 * The refusal when the Actor lacks the permission a command rests on, or null: `run` checks it
 * before the command's own check, and the service before it reads anything a command's body
 * names, so a caller without it learns nothing more (docs/case-model.md, Execution core).
 */
export function commandAuthority(
  ctx: { actor: Actor; state: CaseState },
  command: CommandInput["command"] | "claim-assignment",
): Refusal | null {
  // An External Participant adds evidence by being asked, which `add-evidence`'s own check holds (2).
  if (command === "add-evidence" && ctx.actor.kind === "external_participant") return null;
  const [permission, verb] = commandPermissions[command] ?? [];
  if (!permission || ctx.actor.permissions.includes(permission)) return null;
  return refusals.permission(actorName(ctx.state.names.actors, ctx.actor.id), verb as string);
}

/** Whether the Actor may add this discretionary Requirement: `route`, or a Role its `plannableBy` names. */
export const mayPlan = (state: CaseState, actor: Actor, requirementId: string): boolean =>
  actor.permissions.includes(permissions.route) ||
  (state.plannable[requirementId] ?? []).includes(actor.id);

/** Only a person may make a judgement (docs/tenancy-and-authorization.md, Actors). */
export const isPerson = (kind: Actor["kind"]): boolean =>
  kind === "member" || kind === "external_participant";

/** Whether an Actor may act past separation of duties: a person holding `org.manage`, and no one else. */
const mayBypassSeparation = (actor: Actor): boolean =>
  isPerson(actor.kind) && actor.permissions.includes(permissions.orgManage);

/** The authority a reassignment rests on: managing assignments, or being asked when the Requirement allows it. */
export const reassignAuthority = (actor: Actor): Authority =>
  actor.permissions.includes(permissions.manageAssignments) ? "assignments.manage" : "assignee";

/**
 * Why an Actor may not decide a Requirement, or null when they may: a person for a judgement (a
 * review or approval, docs/tenancy-and-authorization.md, Actors), with the permission, eligible,
 * and not barred by separation of duties (docs/case-model.md, Authority). The Check Actor decides
 * only a Requirement that carries a `decide` Check (docs/assisted-submission.md, Deciding). On
 * behalf of another Actor (2), the delegate needs a delegation in force from them for the
 * Requirement's kind, the delegator must be eligible, either one barred bars the decision, and
 * either one holding a place already refuses it. The actions list and the `decide` refusal both
 * come from here, so they cannot disagree.
 */
function personRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
  now: Date,
  onBehalfOf?: string,
): Refusal | null {
  const who = (id: string) => actorName(state.names.actors, id);
  const name = who(actor.id);
  if (!isPerson(actor.kind) && isJudgement(a.spec.kind))
    return refusals.notHuman(name, `decide ${a.spec.name}`);
  if (actor.kind === "check" && !a.spec.checks?.some((c) => c.setting === "decide"))
    return refusals.noDecidingCheck(name, a.spec.name);
  // An App submits or acknowledges only where the Process names it (ADR 0014, section 1).
  if (actor.kind === "app" && !("app" in a.spec.assignment))
    return refusals.appNotNamed(name, a.spec.name);
  if (!actor.permissions.includes(permissions.complete))
    return refusals.permission(name, `decide ${a.spec.name}`);
  if (
    onBehalfOf &&
    !delegatorsOf(state, actor.id, a.spec.kind, now).some((d) => d.from === onBehalfOf)
  )
    return refusals.noDelegation(name, who(onBehalfOf), a.spec.name);
  const decider = onBehalfOf ?? actor.id;
  if (!a.eligible.includes(decider))
    return refusals.notEligible(who(decider), `decide ${a.spec.name}`);
  const barred = [actor.id, decider].find((id) => a.barred.has(id));
  if (barred) return barredRefusal(analysis, a, barred, who(barred));
  // Under `atLeast` and `all` a person holds one place; a decider whose Decision is affected holds
  // none, so is asked again, to reconfirm or decide anew (docs/case-model.md, Evaluation).
  const placed =
    !("any" in a.spec.satisfiedBy) && [actor.id, decider].find((id) => a.decisions.placed.has(id));
  return placed ? refusals.alreadyDecided(who(placed), a.spec.name) : null;
}

/** `personRefusal`, after a task an operation completes, which takes a Decision from the System alone (wave 7). */
export const decideRefusal = (
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
  now: Date,
  onBehalfOf?: string,
): Refusal | null =>
  a.spec.completedBy
    ? operationRefusal(a, actor)
    : personRefusal(a, actor, state, analysis, now, onBehalfOf);

/**
 * A task only an operation completes (wave 7): the System records its end, completing it once the
 * operation is done; no one else decides, waives, or removes it.
 */
const operationRefusal = (a: RequirementAnalysis, actor: Actor): Refusal | null =>
  actor.kind === "system" ? null : refusals.completedByOperation(a.spec.name);

/** The authority a Decision rests on: a Check's own (A), a delegation (2), else eligibility. */
export const decisionAuthority = (byCheck: boolean, onBehalfOf?: string): Authority =>
  byCheck ? "check" : onBehalfOf ? "delegation" : "eligibility";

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
  // Managing the route lets a Member add evidence toward any Requirement; never a participant (2).
  const routes =
    actor.kind !== "external_participant" && actor.permissions.includes(permissions.route);
  // An App granted `add-evidence` adds it toward any Requirement, where a person decides (ADR 0014).
  if (a.asked.includes(actor.id) || routes || actor.kind === "app") return null;
  const name = actorName(state.names.actors, actor.id);
  return refusals.notEligible(name, `add evidence toward ${a.spec.name}`);
}

/**
 * Why an Actor may not reassign a Requirement, or null when they may: workable, not asking everyone
 * named, and they manage assignments or, where it allows that, are asked and could decide it, not
 * barred by separation of duties. The actions list and the `reassign` refusal both come from here.
 */
export function reassignRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (!isWorkable(a.status)) return refusals.notOpen(a.spec.name, "reassigned", a.status);
  if ("all" in a.spec.satisfiedBy) return refusals.reassignAll(a.spec.name);
  if (actor.permissions.includes(permissions.manageAssignments)) return null;
  if (a.spec.reassignableByAssignee && a.asked.includes(actor.id) && !a.barred.has(actor.id))
    return null;
  return refusals.reassignNotAllowed(actorName(state.names.actors, actor.id), a.spec.name);
}

/**
 * Why separation of duties keeps an Actor from waiving, removing, or overriding the veto on a
 * Requirement they may not decide (docs/case-model.md, Authority), so no one passes a review they
 * are barred from by setting it aside instead; null when they are not barred, or when a person
 * holds `org.manage`, whose act past the rule is recorded and audited as a bypass, as GitHub records
 * a bypass of a branch rule. An Actor that is not a person, an Agent above all, never bypasses it,
 * whatever its grants, so an Agent never inherits the bypass from its Sponsor (ADR 0017, section 5).
 */
function separationRefusal(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  actor: Actor,
  state: CaseState,
  act: string,
): Refusal | null {
  const other = a.barred.get(actor.id);
  if (other === undefined || mayBypassSeparation(actor)) return null;
  const name = actorName(state.names.actors, actor.id);
  return other === SUBMITTED
    ? refusals.submitterBarred(name, a.spec.name, "they", act)
    : refusals.separationOfDuties(name, requirementName(analysis, other), a.spec.name, "they", act);
}

/**
 * What an Organization owner's waiver, removal, or override past separation of duties went past:
 * the Requirement they decided, or null for having submitted the case; undefined when not barred.
 */
export function separationBypass(
  a: RequirementAnalysis,
  actor: Actor,
): { requirementId: string | null } | undefined {
  const other = a.barred.get(actor.id);
  if (other === undefined) return undefined;
  return { requirementId: other === SUBMITTED ? null : other };
}

/**
 * Why a Requirement may not be waived now, or null; the command and the actions list both read it.
 * One held only by its opening day may be, since it waits on no Requirement (2).
 */
export function waiveRefusal(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (a.spec.completedBy && actor.kind !== "system") return operationRefusal(a, actor);
  if (a.spec.enforcement === "strict") return refusals.mandatory(a.spec.name, "strict", "waived");
  if (a.status === "vetoed") return refusals.vetoed(a.spec.name);
  const held = heldBy(analysis, a);
  if (held.length) return refusals.waiveBlocked(a.spec.name, held);
  if (!isWorkable(a.status)) return refusals.notOpen(a.spec.name, "waived", a.status);
  return separationRefusal(a, analysis, actor, state, "waive");
}

/**
 * Why a Requirement may not be removed now, or null; the command and the actions list both read
 * it. What it waits for holds first, so no mandatory Requirement is passed by; its opening day
 * alone does not (2).
 */
export function removeRefusal(
  a: RequirementAnalysis,
  analysis: CaseAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  const { enforcement } = a.spec;
  if (a.spec.completedBy && actor.kind !== "system") return operationRefusal(a, actor);
  if (enforcement !== "standard") return refusals.mandatory(a.spec.name, enforcement, "removed");
  if (a.status === "vetoed") return refusals.vetoed(a.spec.name);
  const held = heldBy(analysis, a);
  if (held.length) return refusals.blocked(a.spec.name, "removed", held);
  return separationRefusal(a, analysis, actor, state, "remove");
}

/**
 * Why an Actor may not override a veto: not a person, without `project.override`, nothing vetoed,
 * or barred by separation of duties.
 */
export function overrideRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Refusal | null {
  const name = actorName(state.names.actors, actor.id);
  const act = `override the veto on ${a.spec.name}`;
  if (!isPerson(actor.kind)) return refusals.notHuman(name, act);
  if (!actor.permissions.includes(permissions.override)) return refusals.permission(name, act);
  if (a.status !== "vetoed") return refusals.notVetoed(a.spec.name);
  return separationRefusal(a, analysis, actor, state, "override the veto on");
}

/**
 * Why an Actor may not assign themselves a Requirement from its pool, or null when they may (docs/case-model.md,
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
    return refusals.permission(name, `be assigned ${a.spec.name}`);
  if (a.status === "blocked")
    return refusals.blocked(a.spec.name, "assigned", waitsFor(analysis, a));
  if (!isPending(a.status)) return refusals.notOpen(a.spec.name, "assigned", a.status);
  if (!("any" in a.spec.satisfiedBy)) return refusals.claimShared(a.spec.name);
  // A `members` policy names its people; a pool is named once a reassignment asks someone.
  if ((a.reassignment?.actorIds || "members" in a.spec.assignment) && a.asked.length)
    return refusals.alreadyAssigned(a.spec.name, a.asked.map(who));
  if (!a.eligible.includes(actor.id))
    return refusals.notEligible(name, `be assigned ${a.spec.name}`);
  // The reader alone may act and is already asked, as a requester is of their own submission:
  // assigning it would change nothing.
  if (a.eligible.length === 1 && a.asked.length === 1 && a.asked[0] === actor.id)
    return refusals.onlyYou(name, a.spec.name);
  return reassignBarredRefusal(analysis, a, actor.id, name);
}

/**
 * Why separation of duties bars `actorId` from deciding: they decided another Requirement, or
 * submitted the case (`distinctFromSubmitter`); `pronoun` is "you" for the reader.
 */
export function barredRefusal(
  analysis: CaseAnalysis,
  a: RequirementAnalysis,
  actorId: string,
  name: string,
  pronoun = "they",
): Refusal {
  const other = a.barred.get(actorId) as string;
  return other === SUBMITTED
    ? refusals.submitterBarred(name, a.spec.name, pronoun)
    : refusals.separationOfDuties(name, requirementName(analysis, other), a.spec.name, pronoun);
}

/** Why a reassignment may not ask `actorId`, separation of duties barring them, or null. */
export function reassignBarredRefusal(
  analysis: CaseAnalysis,
  a: RequirementAnalysis,
  actorId: string,
  name: string,
): Refusal | null {
  const other = a.barred.get(actorId);
  if (!other) return null;
  return other === SUBMITTED
    ? refusals.reassignSubmitter(name, a.spec.name)
    : refusals.reassignBarred(name, a.spec.name, requirementName(analysis, other));
}

/** Why an Actor may not give back a Requirement: only their own claim, which names them alone, is. */
export function releaseRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (!isWorkable(a.status)) return refusals.notOpen(a.spec.name, "unassigned", a.status);
  return a.reassignment?.byClaim && a.reassignment.actorIds?.[0] === actor.id
    ? null
    : refusals.notClaimed(actorName(state.names.actors, actor.id), a.spec.name);
}

/**
 * Why `actor` may not step aside from a Requirement (wave 7, outside O25): it is not open, they are
 * not among those it asks, or no one else is asked, so stepping aside would leave it with no one.
 */
export function asideRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Refusal | null {
  const name = actorName(state.names.actors, actor.id);
  if (!actor.permissions.includes(permissions.complete))
    return refusals.permission(name, `step aside from ${a.spec.name}`);
  if (!isPending(a.status)) return refusals.notOpen(a.spec.name, "reassigned", a.status);
  if (!a.asked.includes(actor.id)) return refusals.asideNotAsked(name, a.spec.name);
  return asideOthers(a, actor.id, state, analysis) === null
    ? refusals.asideTooFew(name, a.spec.name)
    : null;
}

/**
 * Who would still decide a Requirement if `actorId` stepped aside (wave 7, review B1): the others it
 * asks who are eligible, not barred by separation of duties, and have not decided it, when they are
 * enough for its rule, one under "any one", what "at least n" still needs; null when they are too
 * few, and always under "all", since everyone it asks must decide.
 */
export function asideOthers(
  a: RequirementAnalysis,
  actorId: string,
  state: CaseState,
  analysis: CaseAnalysis,
): string[] | null {
  if ("all" in a.spec.satisfiedBy) return null;
  const others = a.asked.filter(
    (id) =>
      id !== actorId &&
      a.eligible.includes(id) &&
      !a.decisions.deciders.has(id) &&
      !reassignBarredRefusal(analysis, a, id, actorName(state.names.actors, id)),
  );
  const decided = [...a.decisions.deciders].filter((id) => id !== actorId).length;
  return others.length > 0 && others.length >= a.decisions.needed - decided ? others : null;
}

/** The first Outcome that satisfies, the only one a Check chooses (docs/assisted-submission.md, Deciding). */
export const checkOutcome = (spec: RequirementAnalysis["spec"]): string | undefined =>
  spec.outcomes.find((o) => o.effect === "satisfies")?.name;

/**
 * What an Actor who may decide a Requirement may do now, for themselves or on behalf of a delegator
 * (2): decide it while pending, and reconfirm each affected Decision while it takes one. A Check
 * chooses the satisfying Outcome only and never reconfirms.
 */
function decisionActions(a: RequirementAnalysis, actor: Actor, onBehalfOf?: string): Action[] {
  const byCheck = actor.kind === "check";
  const base = {
    requirementId: a.id,
    authority: decisionAuthority(byCheck, onBehalfOf),
    ...(onBehalfOf ? { onBehalfOf } : {}),
  };
  const outcomes = byCheck
    ? [checkOutcome(a.spec)].filter((o) => o !== undefined)
    : a.spec.outcomes.map((o) => o.name);
  const decide: Action[] = isPending(a.status) ? [{ command: "decide", outcomes, ...base }] : [];
  if (byCheck || !isDecidable(a.status)) return decide;
  const affected = [...a.decisions.affected.keys()];
  return [
    ...decide,
    ...affected.map((decisionId): Action => ({ command: "reconfirm", decisionId, ...base })),
  ];
}

/**
 * The decisions open to the Actor on a Requirement: their own, then one set for each Actor whose
 * delegation in force lets them decide it (2); none while a cited Policy has no version in force.
 */
function decideActions(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
  now: Date,
): Action[] {
  if (policiesInForce(state, a.spec.cites ?? [], now).missing.length) return [];
  const delegators = new Set(delegatorsOf(state, actor.id, a.spec.kind, now).map((d) => d.from));
  return [undefined, ...delegators].flatMap((from) =>
    decideRefusal(a, actor, state, analysis, now, from) === null
      ? decisionActions(a, actor, from)
      : [],
  );
}

/** Giving back one's own claim, else taking the pool, where either applies (2). */
function claimActions(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
): Action[] {
  const release = releaseRefusal(a, actor, state) === null;
  if (!release && claimRefusal(a, actor, state, analysis)) return [];
  const claim: Action = {
    command: "claim-assignment",
    requirementId: a.id,
    authority: "eligibility",
  };
  return [release ? { ...claim, release } : claim];
}

/**
 * Whether `actor` may remind on a case at all: they started it (`submitterId`), or they manage
 * assignments where it is. The case list says it on each row (`summary.may_remind`).
 */
export const mayRemind = (
  submitterId: string | null | undefined,
  actor: Pick<Actor, "id" | "permissions">,
): boolean => submitterId === actor.id || actor.permissions.includes(permissions.manageAssignments);

/**
 * Why `actor` may not remind the people a Requirement waits on (wave 7, CL-3): it is not pending,
 * the actor neither started the case nor manages assignments, or it waits on no one. What the
 * command alone knows, whom the reminder reaches and when the last one went, is the command's.
 */
export function remindRefusal(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
): Refusal | null {
  if (!isPending(a.status)) return refusals.notOpen(a.spec.name, "reminded", a.status);
  if (!mayRemind(state.submitterId, actor))
    return refusals.remindNotAllowed(actorName(state.names.actors, actor.id), a.spec.name);
  if (noOneCanAct({ status: a.status, waitingOn: waitingOn(a) }))
    return refusals.remindNoOne(a.spec.name);
  return null;
}

/** The basis a reminder takes: managing assignments, else reading the case the Actor started. */
export const remindAuthority = (actor: Actor): Authority =>
  actor.permissions.includes(permissions.manageAssignments) ? "assignments.manage" : "project.read";

/** What the Actor may do now on one active Requirement. */
function requirementActions(
  a: RequirementAnalysis,
  actor: Actor,
  state: CaseState,
  analysis: CaseAnalysis,
  now: Date,
): Action[] {
  const { id } = a;
  const has = (p: Permission) => actor.permissions.includes(p);
  const out = decideActions(a, actor, state, analysis, now);
  if (has(permissions.waive) && !waiveRefusal(a, analysis, actor, state))
    out.push({ command: "waive-requirement", requirementId: id, authority: "waive" });
  if (
    isWorkable(a.status) &&
    (a.spec.requires?.documents?.length || takesAnyType(a.spec)) &&
    commandAuthority({ actor, state }, "add-evidence") === null &&
    addEvidenceRefusal(a, actor, state) === null
  )
    out.push({ command: "add-evidence", requirementId: id });
  if (reassignRefusal(a, actor, state) === null)
    out.push({ command: "reassign", requirementId: id, authority: reassignAuthority(actor) });
  if (remindRefusal(a, actor, state) === null)
    out.push({ command: "remind", requirementId: id, authority: remindAuthority(actor) });
  if (overrideRefusal(a, actor, state, analysis) === null)
    out.push({ command: "override-veto", requirementId: id, authority: "override" });
  out.push(...claimActions(a, actor, state, analysis));
  if (isReopenable(a.status) && has(permissions.route))
    out.push({ command: "reopen-requirement", requirementId: id, authority: "route" });
  if (has(permissions.route) && !removeRefusal(a, analysis, actor, state))
    out.push({ command: "remove-requirement", requirementId: id, authority: "route" });
  return out;
}

export function actionsFor(
  analysis: CaseAnalysis,
  state: CaseState,
  actor: Actor,
  now: Date,
): Action[] {
  const has = (p: Permission) => actor.permissions.includes(p);
  if (analysis.ended)
    return has(permissions.route) ? [{ command: "reopen-case", authority: "route" }] : [];
  const out: Action[] = [];
  if (has(permissions.write)) out.push({ command: "add-evidence" }, { command: "set-fact" });
  const all = analysis.order.map((id) => analysis.requirements.get(id) as RequirementAnalysis);
  out.push(
    ...all.filter(isActive).flatMap((a) => requirementActions(a, actor, state, analysis, now)),
  );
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
    if (openAdditions(analysis).length === 0 && openClosureConditions(analysis).length === 0)
      out.push({ command: "close-case", authority: "route" });
    out.push({ command: "migrate-case", authority: "route" });
  }
  return out;
}

/** Requirements added by command that are still to be done; they block closing the Case. */
export const openAdditions = (analysis: CaseAnalysis): RequirementAnalysis[] =>
  [...analysis.requirements.values()].filter(
    // A nudge asks someone to act and holds nothing, closure included (wave 4).
    (a) => a.origin === "added" && isActive(a) && !isHeld(a.status) && a.spec.nudge !== true,
  );

/** The text of each open Condition that blocks closure (2). */
export const openClosureConditions = (analysis: CaseAnalysis): string[] =>
  [...analysis.requirements.values()].flatMap((a) =>
    a.condition && conditionHolds(a, (b) => "closure" in b)
      ? [requirementName(analysis, provideOf(a.condition.id))]
      : [],
  );
