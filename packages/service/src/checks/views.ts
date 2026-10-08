import {
  type AskKind,
  type CaseState,
  CHECK_ADVICE,
  checkDecideNote,
  isPending,
  requesterSentence,
  reviewerSentences,
  type StoredRun,
} from "@ofrecord/engine";
import {
  type CheckRunResult,
  type CheckRunView,
  EvidenceCheck,
  type ProcessDefinition,
  type RequirementStatus,
} from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { decidingRequirementIds } from "./ceiling.ts";

/**
 * Check runs as every read shows them (docs/assisted-submission.md, What people see): each with the
 * engine's sentences and the newest reason a submit recorded against it, and the newest run of each
 * Check beside the Evidence item it read.
 */
export type Row = Omit<
  CheckRunView,
  "check_name" | "requester_sentence" | "reviewer_sentences" | "result"
> & {
  result: CheckRunResult;
  /** Selected where a read may keep a sampled result hidden (`hidden`). */
  hidden?: boolean;
  /** For a Return's ask, its sentence from the Decision, never the run's; a read's output drops it. */
  ask_text?: string | null;
};

/** The sentence of the ask run `r` checks, from the Return that carries it. */
export const askTextOf = sql`(SELECT a->>'text' FROM decisions d, jsonb_array_elements(d.asks) a
  WHERE d.id = r.decision_id AND a->>'id' = r.ask_id)`;

export const runColumns = sql`r.id, r.project_id, r.process_id, r.process_version_id, r.check_id, r.check_snapshot, r.attached_to, r.moment,
  r.case_id, r.case_requirement_id, r.decision_id, r.ask_id, r.inputs, r.input_hash, r.questions, r.answers, r.result,
  r.unavailable_reason, r.confidence, r.compared, r.steering_suspected, r.setting_authored, r.setting_in_force, r.threshold,
  r.sampled, r.adapter, r.model_name, r.model_version, r.input_units, r.output_units, r.latency_ms, r.channel,
  r.created_by_actor_id AS asked_by_actor_id, r.created_at, pv.version_number AS check_version, cr.requirement_id, ${askTextOf} AS ask_text,
  COALESCE((SELECT q->>'name' FROM jsonb_array_elements(pv.definition->'requirements') q WHERE q->>'id' = cr.requirement_id),
           cr.spec->>'name') AS requirement_name,
  CASE WHEN ov.id IS NULL THEN NULL ELSE jsonb_build_object('history_id', ov.id, 'actor_id', ov.actor_id,
    'actor_name', oa.display_name, 'reason_kind', ov.o->>'reason_kind', 'reason', ov.o->'reason') END AS override`;
/** The runs, each with the newest reason a submit recorded against it by `asOf`. */
export const runsFrom = (
  asOf?: Date,
) => sql`check_runs r JOIN process_versions pv ON pv.id = r.process_version_id
  LEFT JOIN case_requirements cr ON cr.id = r.case_requirement_id
  LEFT JOIN LATERAL (SELECT h.id, h.actor_id, o FROM case_history h, jsonb_array_elements(h.check_overrides) o
                      WHERE h.case_id = r.case_id AND o->>'check_run_id' = r.id::text
                        AND (${asOf ?? null}::timestamptz IS NULL OR h.occurred_at <= ${asOf ?? null}::timestamptz)
                      ORDER BY h.sequence DESC LIMIT 1) ov ON true
  LEFT JOIN actors oa ON oa.id = ov.actor_id`;

/** A stored run as the engine's sentences read it; a hidden result is never read. */
export const storedRun = (
  row: Omit<Row, "result"> & { result: CheckRunResult | null },
): StoredRun => ({
  name: row.ask_text ?? row.check_snapshot.name,
  advice: row.check_snapshot.advice,
  settingInForce: row.setting_in_force,
  result: row.result as CheckRunResult,
  unavailableReason: row.unavailable_reason,
  confidence: row.confidence,
  steering: row.steering_suspected,
  cut: row.inputs.some((i) => i.cut),
  document: row.inputs.find((i) => i.source === "document_text")?.label,
  compared: row.compared,
  ...(row.attached_to === "return_ask"
    ? {
        ask: {
          text: row.ask_text ?? row.check_snapshot.name,
          suggestion: row.moment === "return",
          answered: row.answers !== null,
          kind: row.check_id.split(":")[1] as AskKind,
        },
      }
    : {}),
  ...(row.override
    ? {
        override: {
          person: row.override.actor_name,
          reasonKind: row.override.reason_kind,
          reason: row.override.reason,
        },
      }
    : {}),
});

/** A run as a read shows it; a hidden one shows with its result and what it answered left out. */
export const viewOf = ({ hidden: blind, ...row }: Row): CheckRunView => {
  const run = storedRun(row);
  const left = { result: null, confidence: null, compared: null, answers: null };
  return {
    ...row,
    ...(blind ? { ...left, steering_suspected: false } : {}),
    check_name: run.name,
    requester_sentence: blind ? null : requesterSentence(run),
    reviewer_sentences: blind ? [] : reviewerSentences(run),
  };
};

/**
 * Whether run `r`'s result is hidden by `asOf` (docs/assisted-submission.md, Sampling): a sampled
 * run of the same Check over the same inputs on the Case, `r` itself or a twin, was recorded clear
 * or not sure, and no Decision on its Case Requirement came after it while the Requirement is open,
 * blocked, or awaiting reconfirmation. A result that holds a submit is never hidden.
 */
export const hidden = (asOf?: Date | null) => {
  const by = (column: SQL) =>
    sql`(${asOf ?? null}::timestamptz IS NULL OR ${column} <= ${asOf ?? null}::timestamptz)`;
  return sql`EXISTS (SELECT 1 FROM check_runs s JOIN case_requirements sr ON sr.id = s.case_requirement_id
    WHERE s.sampled AND s.result IN ('clear', 'unsure') AND s.case_id = r.case_id AND s.check_id = r.check_id
      AND s.process_version_id = r.process_version_id AND s.input_hash = r.input_hash AND ${by(sql`s.created_at`)}
      AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.case_requirement_id = s.case_requirement_id
                        AND d.occurred_at >= s.created_at AND ${by(sql`d.occurred_at`)})
      AND COALESCE((SELECT h.requirement_statuses_after ->> sr.requirement_id FROM case_history h
                     WHERE h.case_id = s.case_id AND ${by(sql`h.occurred_at`)} ORDER BY h.sequence DESC LIMIT 1)
                   IN ('open', 'blocked', 'needs_reconfirmation'), false))`;
};

/** The runs with `ids` the caller reads, in that order; with `blind`, a result `hidden` now left out. */
export async function viewsOf(tx: Tx, ids: string[], blind = false): Promise<CheckRunView[]> {
  const found = await rows<Row>(
    tx,
    sql`SELECT ${runColumns}, ${blind ? hidden() : sql`false`} AS hidden FROM ${runsFrom()} WHERE r.id = ANY(${uuidArray(ids)})`,
  );
  return ids.flatMap((id) => {
    const row = found.find((r) => r.id === id);
    return row ? [viewOf(row)] : [];
  });
}

/**
 * A Return's suggestion is read by the Actor who asked for it alone, until a Return that keeps it
 * is recorded, by `asOf` (Return asks, Ownership); with no Actor, as the Audit package reads it,
 * only once kept.
 */
export const suggestionShown = (actorId: string | null, asOf: Date | null | undefined) =>
  sql`(r.moment <> 'return' OR r.created_by_actor_id = ${actorId}::uuid OR EXISTS (
        SELECT 1 FROM decisions d, jsonb_array_elements(d.asks) a WHERE d.case_id = r.case_id
           AND a->>'check_run_id' = r.id::text AND (${asOf ?? null}::timestamptz IS NULL OR d.occurred_at <= ${asOf ?? null}::timestamptz)))`;

/** Runs recorded by `asOf`, and none on a Case that had not started by then. */
export const recordedBy = (asOf: Date | null | undefined) =>
  asOf
    ? sql`r.created_at <= ${asOf} AND (r.case_id IS NULL OR (SELECT c.started_at FROM cases c WHERE c.id = r.case_id) <= ${asOf})`
    : sql`true`;

/** A Case's Check results: beside each Evidence item, and by Requirement for its Checks that read no file. */
export interface CaseChecks {
  of: (item: {
    document_version_id: string | null;
    form_response_id: string | null;
  }) => EvidenceCheck[];
  requirements: Record<string, EvidenceCheck[]>;
  /** Every run read, oldest first, each with whether its result is hidden. */
  runs: Row[];
}

/** The newest run of each Check among `runs`, as a result. */
const newestOf = (runs: Row[]) =>
  [...new Map(runs.map((run) => [run.check_id, run])).values()].map((run) =>
    EvidenceCheck.parse({ ...viewOf(run), check_run_id: run.id }),
  );

/**
 * The Case's results by `asOf`, read only when `definition` carries a Check, a Return's asks aside
 * (asks-standing.ts): beside a document the newest run of each Check that read its Version, beside
 * the intake Form's response each of the Form's Checks, which joined the Case at its start, and on
 * a Requirement each of its Checks that read no file; a hidden sampled result is left out of each.
 */
export async function caseChecks(
  tx: Tx,
  { row, state: { definition } }: { row: { id: string }; state: { definition: ProcessDefinition } },
  asOf: Date | null,
): Promise<CaseChecks> {
  const parts = [...(definition.forms ?? []), ...(definition.documentTypes ?? [])];
  if (![...parts, ...definition.requirements].some((p) => p.checks?.length))
    return { of: () => [], requirements: {}, runs: [] };
  const found = await rows<Row & { intake_form_response_id: string | null }>(
    tx,
    sql`SELECT ${runColumns}, c.intake_form_response_id, ${hidden(asOf)} AS hidden FROM ${runsFrom(asOf ?? undefined)} JOIN cases c ON c.id = r.case_id
         WHERE r.case_id = ${row.id} AND r.attached_to <> 'return_ask' AND ${recordedBy(asOf)} ORDER BY r.id`,
  );
  const files = (run: Row) => run.inputs.flatMap((i) => i.ref.document_version_ids ?? []);
  const fileless = Map.groupBy(
    found.filter((run) => run.requirement_id !== null && !files(run).length),
    (run) => run.requirement_id,
  );
  return {
    of: ({ document_version_id: version, form_response_id: response }) =>
      newestOf(
        found.filter((run) =>
          version
            ? files(run).includes(version)
            : response !== null &&
              run.attached_to === "form" &&
              run.intake_form_response_id === response,
        ),
      ),
    requirements: Object.fromEntries([...fileless].map(([id, runs]) => [id, newestOf(runs)])),
    runs: found,
  };
}

/** The line above any result, when an item or a Requirement carries one. */
export const checkAdvice = (items: { checks: unknown[] }[], checks: CaseChecks) =>
  [...items.map((i) => i.checks), ...Object.values(checks.requirements)].some((r) => r.length)
    ? CHECK_ADVICE
    : null;

/**
 * The engine's note on each pending Requirement a Check may decide (docs/assisted-submission.md,
 * A Check that decides), from the newest of its `decide` runs since it opened among `runs`: none
 * yet; one hidden in the sample, the spot check to a reader it waits on and the second line to
 * anyone else; or any other.
 */
export async function decideNotes(
  ctx: Pick<OperationContext, "tx" | "defaults" | "ports" | "session" | "actor">,
  state: Pick<CaseState, "definition" | "openedAt">,
  requirements: { id: string; status: RequirementStatus; waitingOn: string[] }[],
  runs: Row[],
): Promise<Record<string, string>> {
  const deciding = await decidingRequirementIds(ctx, state.definition);
  return Object.fromEntries(
    requirements
      .filter((r) => deciding.has(r.id) && isPending(r.status))
      .map((r) => {
        const opened = state.openedAt[r.id]?.getTime() ?? 0;
        const newest = runs.findLast(
          (run) =>
            run.requirement_id === r.id &&
            run.attached_to === "requirement" &&
            run.setting_in_force === "decide" &&
            new Date(run.created_at).getTime() >= opened,
        );
        const sampled = !!newest?.hidden && r.waitingOn.includes(ctx.actor.id);
        return [r.id, checkDecideNote({ ran: !!newest, sampled })];
      }),
  );
}
