import type { Refusal } from "@ofrecord/schemas";
import { EVIDENCE_PER_CASE_MAX } from "@ofrecord/schemas/limits";
import { sameCalendar, type WorkingCalendar } from "../calendar.ts";
import { sameInstant } from "../dates.ts";
import { addEvidenceRefusal, commandAuthority } from "../evaluate/actions.ts";
import { fileTarget } from "../evaluate/case-evidence.ts";
import { evidenceLabel, supersedes, the } from "../evaluate/evidence.ts";
import { actorName } from "../evaluate/names.ts";
import { analyze } from "../evaluate/requirements.ts";
import { refusals } from "../refusals.ts";
import type { Actor, CaseState, EvidenceItem } from "../state.ts";
import {
  type Context,
  endedRefusal,
  type Handler,
  type Input,
  isRefusal,
  requirementOf,
  withFactChanges,
} from "./context.ts";

/** The current item a binding takes the place of: its Document's or Form's toward the same Requirement and role. */
const replaced = (ctx: Context<Input<"add-evidence">>) =>
  ctx.state.evidence.find(
    (e) => !ctx.analysis.evidence.superseded.has(e.id) && supersedes(ctx.input, e),
  );

/** Whether the Case holds as many current Evidence items, none replaced, as it may (runtime R5-1). */
const evidenceFull = (ctx: Pick<Context, "state" | "analysis">) =>
  ctx.state.evidence.filter((e) => !ctx.analysis.evidence.superseded.has(e.id)).length >=
  EVIDENCE_PER_CASE_MAX;

/**
 * Why the Actor may not add evidence toward the Requirement, or toward the Case when none is named,
 * or null: `add-evidence`'s own check, which the service also runs before it reads a file.
 */
function addEvidenceDenied(
  ctx: Pick<Context, "state" | "analysis" | "actor">,
  requirementId: string | undefined,
): Refusal | null {
  const denied = commandAuthority(ctx, "add-evidence");
  if (denied) return denied;
  // An External Participant adds evidence only toward a Requirement they are asked on (2).
  if (!requirementId)
    return ctx.actor.kind === "external_participant"
      ? refusals.permission(actorName(ctx.state.names.actors, ctx.actor.id), "add evidence")
      : null;
  const a = requirementOf(ctx, requirementId);
  if (isRefusal(a)) return a;
  if (!a.applies) return refusals.evidenceTargetClosed(a.spec.name, a.status);
  return addEvidenceRefusal(a, ctx.actor, ctx.state);
}

/** `add-evidence` is the only path from a Document onto a Case (docs/documents.md). */
export const addEvidence: Handler<Input<"add-evidence">> = {
  check(ctx) {
    const denied = addEvidenceDenied(ctx, ctx.input.requirementId);
    if (denied) return denied;
    // The Version bound in its place already is no newer Version (docs/documents.md).
    const current = replaced(ctx);
    // A new item past the most a Case holds is refused; one replacing another adds none (runtime R5-1).
    if (!current && evidenceFull(ctx)) return refusals.evidenceFull(EVIDENCE_PER_CASE_MAX);
    if (!current?.documentVersionId || current.documentVersionId !== ctx.input.documentVersionId)
      return null;
    const toward = ctx.input.requirementId;
    return refusals.evidenceAlreadyAdded(
      the(evidenceLabel(current, ctx.state.names)),
      toward && ctx.analysis.requirements.get(toward)?.spec.name,
    );
  },
  apply(ctx) {
    const { command: _, evidenceId, ...rest } = ctx.input;
    const item: EvidenceItem = {
      id: evidenceId,
      sequence: ctx.sequence,
      at: ctx.now,
      ...rest,
      addedBy: ctx.actor.id,
    };
    const superseded = replaced(ctx);
    return {
      state: { ...ctx.state, evidence: [...ctx.state.evidence, item], lastSequence: ctx.sequence },
      // An External Participant's rests on being asked (2).
      authority: ctx.actor.kind === "external_participant" ? "eligibility" : "project.write",
      ...(ctx.input.requirementId ? { requirementId: ctx.input.requirementId } : {}),
      evidence: item,
      ...(superseded ? { supersedesEvidenceId: superseded.id } : {}),
    };
  },
};

export const setFact: Handler<Input<"set-fact">> = {
  check(ctx) {
    if (!Object.hasOwn(ctx.state.names.attributes, ctx.input.attribute))
      return refusals.unknownAttribute(ctx.input.attribute);
    return null;
  },
  apply(ctx) {
    const { attribute, value } = ctx.input;
    // A cleared value leaves no row for the entry to name, so the entry names its Attribute.
    const cleared = value === null || (Array.isArray(value) && value.length === 0);
    return {
      ...(cleared ? { changedAttributes: [attribute] } : {}),
      state: withFactChanges(
        ctx,
        { ...ctx.state, facts: { ...ctx.state.facts, [attribute]: value } },
        [attribute],
      ),
      authority: "project.write",
    };
  },
};

/** The state counting its deadlines in `calendar`, or with null in UTC, every day. */
function onCalendar(state: CaseState, calendar: WorkingCalendar | null): CaseState {
  const { calendar: _, ...rest } = state;
  return calendar ? { ...rest, calendar } : rest;
}

/**
 * Recorded only when a Record Attribute change alters applicability, affects a Decision, or moves a
 * deadline or an opening day (docs/case-model.md), or a Requirement opens (2).
 */
export const reevaluate: Handler<Input<"reevaluate">> = {
  check() {
    return null;
  },
  apply(ctx) {
    const { calendar } = ctx.input;
    const was = ctx.state.calendar ?? null;
    // A recount onto another calendar is recorded even when no deadline moves: deadlines still to
    // open count in it, and a read as of an instant needs the calendar in force then.
    const recount = calendar !== undefined && !sameCalendar(was, calendar);
    const counted = recount ? onCalendar(ctx.state, calendar) : ctx.state;
    const next = withFactChanges(
      ctx,
      { ...counted, facts: { ...ctx.state.facts, ...ctx.input.facts } },
      ctx.input.changedAttributes,
    );
    const after = analyze(next, ctx.now);
    // A re-evaluation changes no definition, so a Requirement missing before is a recount's. An
    // App's uninstalling is recorded whatever else changed, so the Case says why its work stopped.
    const { uninstalled } = ctx.input;
    const changed =
      recount ||
      uninstalled !== undefined ||
      [...after.requirements.values()].some((a) => {
        const before = ctx.analysis.requirements.get(a.id);
        if (!before) return true;
        return (
          before.applies !== a.applies ||
          before.decisions.affected.size !== a.decisions.affected.size ||
          !sameInstant(before.dueAt, a.dueAt) ||
          !sameInstant(before.blockedUntil, a.blockedUntil)
        );
      });
    return {
      state: next,
      authority: "system",
      changed,
      changedAttributes: ctx.input.changedAttributes,
      ...(recount ? { calendar: { from: was, to: calendar } } : {}),
      ...(uninstalled ? { uninstalled } : {}),
    };
  },
};

/**
 * Why the Actor may not add a file toward a Requirement, by `add-evidence`'s own check, so the
 * service refuses before it reads the file; null when they may. Given the file's type, a new item
 * on a Case already holding the most it may is refused too; one replacing another is taken.
 */
export function addFileRefusal(
  state: CaseState,
  requirementId: string,
  actor: Actor,
  now: Date,
  file?: { type: string; asNew?: boolean },
): Refusal | null {
  const analysis = analyze(state, now);
  // Before the file is read, as `run` puts the end first: an ended Case refuses before anything
  // about the file.
  const denied =
    endedRefusal(state, analysis) ?? addEvidenceDenied({ state, analysis, actor }, requirementId);
  if (denied || !file || !evidenceFull({ state, analysis })) return denied;
  const target = fileTarget(state, requirementId, file.type, actor, file.asNew);
  // A target refused is the command's to say, with its own reason.
  if ("code" in target || target.replaces) return null;
  return refusals.evidenceFull(EVIDENCE_PER_CASE_MAX);
}
