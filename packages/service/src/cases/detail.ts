import { decisionEvidenceIds, decisionSentence, evaluate, withChecksLine } from "@ofrecord/engine";
import type {
  AssignmentRow,
  CaseDetail,
  Evaluation,
  EvidenceCheck,
  requirementKinds,
} from "@ofrecord/schemas";
import type { z } from "zod";
import { returnedAsks } from "../checks/asks-standing.ts";
import { caseChecks, checkAdvice } from "../checks/case-checks.ts";
import { decideNotes } from "../checks/views.ts";
import { following } from "../notifications/follow.ts";
import { citedVersions, citedVersionText } from "../policies/cited.ts";
import { recordDisplayNames } from "../records/display-name.ts";
import type { OperationContext } from "../registry/definition.ts";
import { actorFor } from "./actor.ts";
import { allDecisions, assignmentsAsOf, decisionsAsOf, openAssignments } from "./as-of.ts";
import { RequirementCatalog } from "./catalog.ts";
import { evidenceItems } from "./evidence-items.ts";
import type { LoadedCase } from "./load-state.ts";
import { caseFacts } from "./summary.ts";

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
  requirement_kind: (typeof requirementKinds)[number];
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

export async function caseDetail(
  ctx: OperationContext,
  input: DetailInput,
): Promise<z.input<typeof CaseDetail>> {
  const { loaded, asOf, at } = input;
  const { state } = loaded;
  const caseId = loaded.row.id;
  // Now, the title stored on the Case, as the list shows it; as of an instant, the name it had then.
  const caseTitle = asOf
    ? (await recordDisplayNames(ctx.tx, [loaded.row], asOf))(loaded.row)
    : loaded.title;
  const catalog = RequirementCatalog.of(loaded.definition, state.changes);
  // As of an instant, Assignments and supersessions read back to what they were then.
  const assignments = asOf
    ? await assignmentsAsOf(ctx.tx, caseId, asOf, { onlyOpen: true })
    : await openAssignments(ctx.tx, caseId);
  const decisions = asOf
    ? await decisionsAsOf(ctx.tx, caseId, state.lastSequence)
    : await allDecisions(ctx.tx, caseId);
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
    checks.requirements,
  );
  return {
    case: loaded.row,
    title: caseTitle,
    process_name: loaded.processName,
    process_version_number: loaded.versionNumber,
    facts: (await caseFacts(ctx.tx, loaded, asOf)).map((f) => ({
      slug: f.slug,
      label: f.label,
      text: f.value,
    })),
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
    // The caller's own, as it stands now whatever the instant read (ADR 0016).
    following: await following(ctx.tx, ctx.actor.id, caseId),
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
      ),
      policy_versions: d.policy_version_ids.flatMap((id) => cited.get(id) ?? []),
    })),
  };
}

/**
 * The evaluation with each requirement still to be worked given its Checks' line among the
 * conditions of its decision (`checklist`): the newest shown result of each Check on the case's
 * current evidence and on the requirement itself.
 */
function withChecks(
  evaluation: Evaluation,
  evidence: { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
  own: Record<string, EvidenceCheck[]>,
): Evaluation {
  const onEvidence = evidence
    .filter((item) => item.superseded_by_evidence_id === null)
    .flatMap((item) => item.checks);
  const resultsOf = (runs: EvidenceCheck[]) =>
    runs.flatMap((run) => (run.result ? [{ name: run.check_name, result: run.result }] : []));
  return {
    ...evaluation,
    requirements: evaluation.requirements.map((r) =>
      r.checklist.length === 0
        ? r
        : {
            ...r,
            checklist: withChecksLine(
              r.checklist,
              resultsOf([...onEvidence, ...(own[r.id] ?? [])]),
            ),
          },
    ),
  };
}
