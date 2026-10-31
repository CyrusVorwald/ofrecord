import {
  caseLabel,
  checkedFor,
  decisionEvidenceIds,
  decisionSentence,
  evaluate,
  permissions,
  whoMayReassign,
} from "@ofrecord/engine";
import type {
  AssignmentRow,
  CaseDetail,
  Evaluation,
  ProcessDefinition,
  RequirementKind,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { returnedAsks } from "../checks/asks-standing.ts";
import { caseChecks, checkAdvice, withChecks } from "../checks/case-checks.ts";
import { checksCeilingInForce } from "../checks/ceiling.ts";
import { checksOfType } from "../checks/sources.ts";
import { decideNotes } from "../checks/views.ts";
import { actorNames } from "../members.ts";
import { deliveryNotes } from "../notifications/delivery-notes.ts";
import { following } from "../notifications/follow.ts";
import { citedVersions, citedVersionText } from "../policies/cited.ts";
import { recordNames } from "../records/display-name.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { accessCodeStates } from "./access-codes.ts";
import { actorFor } from "./actor.ts";
import { assignmentsAsOf, decisionsAsOf, openAssignments } from "./as-of.ts";
import { RequirementCatalog } from "./catalog.ts";
import { evidenceItems } from "./evidence-items.ts";
import { factSources } from "./fact-sources.ts";
import type { LoadedCase } from "./load-state.ts";
import { causeSentence, type StoredCause } from "./no-one.ts";
import { caseFacts } from "./summary.ts";
import { unattendedAt, unattendedCauseAt } from "./unattended-at.ts";

/**
 * The Checks a submission runs, the Requirement's own then each document type's it asks for, each
 * once; none for another kind of Requirement or while Checks are off.
 */
export async function submissionChecks(
  ctx: OperationContext,
  definition: ProcessDefinition,
  requirement: { id: string; kind: string },
) {
  if (requirement.kind !== "submission") return [];
  const { ceiling } = await checksCeilingInForce(ctx.tx, ctx, ctx.session.organizationId);
  if (ceiling === "off") return [];
  const spec = definition.requirements.find((r) => r.id === requirement.id);
  const checks = [
    ...(spec?.checks ?? []),
    ...(spec?.requires?.documents ?? []).flatMap((d) => checksOfType(definition, d.type)),
  ];
  return [...new Map(checks.map((c) => [c.id, { check_id: c.id, name: c.name }])).values()];
}

/**
 * The one representation of a Case (docs/api-surface.md, `get-case`): `get-case` answers it, every
 * command answers it read in its own transaction under the Case lock, and a 409 carries it as
 * `current`. As of an instant, every part reads back to what it was then.
 */
interface DetailInput {
  loaded: LoadedCase;
  /** Set for a read as of an instant; `loaded` was read as of the same instant. */
  asOf: Date | null;
  /** The instant the evaluation is read at: `asOf`, or the read's or the entry's instant. */
  at: Date;
}

/** An Assignment row as the Case's tables hold it, before the names a read adds. */
export type AssignmentBase = Omit<
  z.input<typeof AssignmentRow>,
  "project_id" | "case_number" | "case_title" | "requirement_name" | "requirement_kind" | "overdue"
>;

/** The names an Assignment row carries beside its ids. */
interface AssignmentNames {
  project_id: string;
  case_number: number;
  case_title: string;
  requirement_name: string;
  requirement_kind: RequirementKind;
}

/** One Assignment with its names, overdue when its deadline passed before `at`. */
export const namedAssignment = (
  row: AssignmentBase,
  names: AssignmentNames,
  at: Date,
): z.input<typeof AssignmentRow> => ({
  ...row,
  ...names,
  overdue: row.due_at !== null && new Date(row.due_at).getTime() < at.getTime(),
});

/**
 * How near a deadline is "due soon" on My work. Two days, so a person who opens My work once a day
 * sees an open Assignment marked due soon on at least two visits before it is overdue, or on one if
 * they skip a day; a shorter window could pass between visits unseen.
 */
export const DUE_SOON_HOURS = 48;

/** Whether an Assignment is open, not overdue at `at`, and due within `DUE_SOON_HOURS` of it. */
export const dueSoon = (
  row: { status: string; due_at: string | Date | null },
  at: Date,
): boolean => {
  if (row.status !== "open" || row.due_at === null) return false;
  const left = new Date(row.due_at).getTime() - at.getTime();
  return left >= 0 && left <= DUE_SOON_HOURS * 3_600_000;
};

/**
 * The case's open Requirements no one is able to act on, by the engine's stored verdict as of the
 * read (wave 7, CL-1 and CP-4), each with why, for a reader who manages assignments in the Project
 * and so may reassign it, and who may, for anyone else: the way out the Case page names under its
 * headline.
 */
async function noOneAbleOn(
  ctx: OperationContext,
  input: { caseId: string; projectId: string; asOf: Date | undefined; evaluation: Evaluation },
) {
  const found = await rows<{ requirement_id: string; cause: StoredCause | null }>(
    ctx.tx,
    sql`SELECT cr.requirement_id, ${unattendedCauseAt(input.asOf)} AS cause
          FROM case_requirements cr
         WHERE cr.case_id = ${input.caseId} AND ${unattendedAt(input.asOf)}
         ORDER BY cr.requirement_id`,
  );
  const workable = input.evaluation.requirements.filter(
    (r) => r.status === "open" || r.status === "needs_reconfirmation",
  );
  const open = found.flatMap((f) => {
    const r = workable.find((w) => w.id === f.requirement_id);
    return r ? [{ ...f, name: r.name }] : [];
  });
  if (!open.length) return [];
  const manages = ctx.permissions.project(input.projectId).has(permissions.manageAssignments);
  const [project] = await rows<{ name: string }>(
    ctx.tx,
    sql`SELECT name FROM projects WHERE id = ${input.projectId}`,
  );
  const starters = open.flatMap((f) =>
    f.cause?.kind === "starter_only" ? [f.cause.starter_actor_id] : [],
  );
  const actors = starters.length ? await actorNames(ctx.tx, starters) : {};
  // In the evaluation's order, as the headline names them.
  const order = new Map(input.evaluation.requirements.map((r, n) => [r.id, n]));
  return open
    .sort((a, b) => (order.get(a.requirement_id) ?? 0) - (order.get(b.requirement_id) ?? 0))
    .map((f) => ({
      requirement_id: f.requirement_id,
      reason: manages && f.cause ? causeSentence(f.cause, actors) : null,
      who_may_fix: whoMayReassign(project?.name ?? "this project", f.name),
    }));
}

/** The facts as a person reads them, each with where its value came from when not typed (wave 7). */
async function sourcedFacts(
  ctx: Pick<OperationContext, "tx">,
  loaded: LoadedCase,
  asOf: Date | null,
) {
  const sources = asOf ? new Map<string, string>() : await factSources(ctx, loaded);
  return (await caseFacts(ctx.tx, loaded, asOf)).map(({ value, ...f }) => {
    const source = sources.get(f.slug);
    return { ...f, text: value, ...(source ? { source } : {}) };
  });
}

export async function caseDetail(
  ctx: OperationContext,
  input: DetailInput,
): Promise<z.input<typeof CaseDetail>> {
  const { loaded, asOf, at } = input;
  const { state } = loaded;
  const caseId = loaded.row.id;
  // Now, the title stored on the Case, as the list shows it; as of an instant, the name it had then.
  const caseTitle = asOf
    ? ((await recordNames(ctx.tx, [loaded.row.record_id], asOf)).text(loaded.row.record_id) ??
      caseLabel(loaded.row.number))
    : loaded.title;
  const catalog = RequirementCatalog.of(loaded.definition, state.changes);
  // As of an instant, Assignments and supersessions read back to what they were then.
  // A read sees each statement's newest commit, so an Assignment a command opened after the case
  // was loaded, on a Requirement it added then, belongs to the next read, not this one.
  const assignments = (
    asOf
      ? await assignmentsAsOf(ctx.tx, caseId, asOf, { onlyOpen: true })
      : await openAssignments(ctx.tx, caseId)
  ).filter((a) => catalog.spec(a.requirement_id) !== undefined);
  // The Decisions recorded by the loaded state's last entry, now as of an instant: one read, and a
  // command committed after the load belongs to the next read, as its Assignments do.
  const decisions = await decisionsAsOf(ctx.tx, caseId, state.lastSequence);
  // Each Decision names the Policy versions it cited, read once for all of them.
  const cited = new Map(
    (
      await citedVersions(
        ctx.tx,
        decisions.flatMap((d) => d.policy_version_ids),
      )
    ).map((v) => [
      v.id,
      {
        policy_version_id: v.id,
        policy_id: v.policy_id,
        policy_name: v.policy_name,
        citation: v.policy_citation,
        version_number: v.version_number,
        effective_from: v.effective_from,
        text: citedVersionText(v),
      },
    ]),
  );
  const requirementOf = (requirementId: string) => {
    const spec = catalog.spec(requirementId);
    if (!spec) throw new Error("An assignment names a requirement its case does not know.");
    return { requirement_name: spec.name, requirement_kind: spec.kind };
  };
  const checks = await caseChecks(ctx, loaded, asOf);
  const evidence = await evidenceItems(ctx, { caseId, state, asOf }, checks);
  // Addressed to the caller now; a read as of an instant, like an Audit package, names everyone.
  const reader = asOf ? undefined : ctx.actor.id;
  const evaluation = withChecks(
    evaluate(state, at, actorFor(ctx, loaded.projectId), reader),
    evidence,
    checks,
  );
  return {
    case: loaded.row,
    title: caseTitle,
    process_name: loaded.processName,
    process_version_number: loaded.versionNumber,
    facts: await sourcedFacts(ctx, loaded, asOf),
    // What a fact's field opens with to change it, as of the read (wave 7, CMP-2).
    values: loaded.values,
    no_one_able: await noOneAbleOn(ctx, {
      caseId,
      projectId: loaded.projectId,
      asOf: asOf ?? undefined,
      evaluation,
    }),
    evaluation,
    // An Assignment's deadline is its Requirement's, as of the read's instant.
    assignments: assignments.map((a) =>
      namedAssignment(
        {
          ...a,
          due_at: evaluation.requirements.find((r) => r.id === a.requirement_id)?.dueAt ?? null,
        },
        {
          project_id: loaded.projectId,
          case_number: loaded.row.number,
          case_title: caseTitle,
          ...requirementOf(a.requirement_id),
        },
        at,
      ),
    ),
    evidence,
    decision_evidence_ids: decisionEvidenceIds(state),
    check_advice: checkAdvice(evidence, checks),
    requirement_checks: checks.requirements,
    // As of an instant there is no note: it speaks of now.
    requirement_check_notes: asOf
      ? {}
      : await decideNotes(ctx, state, evaluation.requirements, checks.runs),
    return_asks_setting: loaded.definition.returnAsks?.setting ?? null,
    returned_asks: await returnedAsks(ctx.tx, loaded, asOf, reader),
    // What each submission is checked for, read with the case so its line opens the step at once
    // (re-check minor 2); as of an instant there is none: it speaks of now.
    checked_for: asOf ? {} : await checkedForEach(ctx, loaded, evaluation),
    // As of an instant there is none: what to do speaks of now.
    delivery_failures: asOf
      ? {}
      : await deliveryNotes(ctx.tx, {
          caseId,
          evaluation,
          readerIsMember: ctx.actor.kind === "member",
          now: ctx.now,
        }),
    // The caller's own, as it stands now whatever the instant read (ADR 0012).
    following: await following(ctx.tx, ctx.actor.id, caseId),
    // As of an instant, a read names no one's code: it is today's state alone (wave 7).
    access_codes: asOf ? [] : await accessCodeStates(ctx, loaded),
    decisions: decisions.map((d) => ({
      ...d,
      // As of an instant the decider is named as the Decision recorded them, as the Audit package does.
      sentence: decisionSentence(
        asOf
          ? { ...state.names.actors, [d.actor_id]: d.actor_display_name_snapshot }
          : state.names.actors,
        {
          actorId: d.actor_id,
          deciderId: d.on_behalf_of_actor_id ?? d.actor_id,
          outcome: d.outcome,
          kind: d.reconfirms_decision_id ? "reconfirm" : "decide",
          at: new Date(d.occurred_at),
        },
        reader,
        state.calendar?.timeZone,
      ),
      policy_versions: d.policy_version_ids.flatMap((id) => cited.get(id) ?? []),
    })),
  };
}

/** By submission Requirement id, what it is checked for, as its Assignment's read says it. */
async function checkedForEach(ctx: OperationContext, loaded: LoadedCase, evaluation: Evaluation) {
  const lines: Record<string, string> = {};
  for (const r of evaluation.requirements) {
    if (r.kind !== "submission") continue;
    const line = checkedFor((await submissionChecks(ctx, loaded.definition, r)).map((c) => c.name));
    if (line) lines[r.id] = line;
  }
  return lines;
}
