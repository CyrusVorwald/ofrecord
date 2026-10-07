import {
  CHECK_ADVICE,
  requesterSentence,
  reviewerSentences,
  type StoredRun,
} from "@ofrecord/engine";
import { type CheckRunView, EvidenceCheck, type ProcessDefinition } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * Check runs as every read shows them (docs/assisted-submission.md, What people see): each with the
 * engine's sentences and the newest reason a submit recorded against it, and the newest run of each
 * Check beside the Evidence item it read.
 */
export type Row = Omit<CheckRunView, "check_name" | "requester_sentence" | "reviewer_sentences">;

export const runColumns = sql`r.id, r.project_id, r.process_id, r.process_version_id, r.check_id, r.check_snapshot, r.attached_to, r.moment,
  r.case_id, r.case_requirement_id, r.decision_id, r.ask_id, r.inputs, r.input_hash, r.questions, r.answers, r.result,
  r.unavailable_reason, r.confidence, r.compared, r.steering_suspected, r.setting_authored, r.setting_in_force, r.threshold,
  r.sampled, r.adapter, r.model_name, r.model_version, r.input_units, r.output_units, r.latency_ms, r.channel,
  r.created_by_actor_id AS asked_by_actor_id, r.created_at, pv.version_number AS check_version, cr.requirement_id,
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

/** A stored run as the engine's sentences read it. */
export const storedRun = (row: Row): StoredRun => ({
  name: row.check_snapshot.name,
  advice: row.check_snapshot.advice,
  settingInForce: row.setting_in_force,
  result: row.result,
  unavailableReason: row.unavailable_reason,
  confidence: row.confidence,
  steering: row.steering_suspected,
  cut: row.inputs.some((i) => i.cut),
  document: row.inputs.find((i) => i.source === "document_text")?.label,
  compared: row.compared,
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

export const viewOf = (row: Row): CheckRunView => {
  const run = storedRun(row);
  return {
    ...row,
    check_name: run.name,
    requester_sentence: requesterSentence(run),
    reviewer_sentences: reviewerSentences(run),
  };
};

/** The runs with `ids` the caller reads, in that order. */
export async function viewsOf(tx: Tx, ids: string[]): Promise<CheckRunView[]> {
  const found = await rows<Row>(
    tx,
    sql`SELECT ${runColumns} FROM ${runsFrom()} WHERE r.id = ANY(${uuidArray(ids)})`,
  );
  return ids.flatMap((id) => {
    const row = found.find((r) => r.id === id);
    return row ? [viewOf(row)] : [];
  });
}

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
}

/** The newest run of each Check among `runs`, as a result. */
const newestOf = (runs: Row[]) =>
  [...new Map(runs.map((run) => [run.check_id, run])).values()].map((run) =>
    EvidenceCheck.parse({ ...viewOf(run), check_run_id: run.id }),
  );

/**
 * The Case's results by `asOf`, read only when `definition` carries a Check: beside a document the
 * newest run of each Check that read its Version, beside the intake Form's response each of the
 * Form's Checks, which joined the Case at its start, and on a Requirement each of its Checks that
 * read no file.
 */
export async function caseChecks(
  tx: Tx,
  { row, state: { definition } }: { row: { id: string }; state: { definition: ProcessDefinition } },
  asOf: Date | null,
): Promise<CaseChecks> {
  const parts = [...(definition.forms ?? []), ...(definition.documentTypes ?? [])];
  if (![...parts, ...definition.requirements].some((p) => p.checks?.length))
    return { of: () => [], requirements: {} };
  const found = await rows<Row & { intake_form_response_id: string | null }>(
    tx,
    sql`SELECT ${runColumns}, c.intake_form_response_id FROM ${runsFrom(asOf ?? undefined)} JOIN cases c ON c.id = r.case_id
         WHERE r.case_id = ${row.id} AND ${recordedBy(asOf)} ORDER BY r.id`,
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
  };
}

/** The line above any result, when an item or a Requirement carries one. */
export const checkAdvice = (items: { checks: unknown[] }[], checks: CaseChecks) =>
  [...items.map((i) => i.checks), ...Object.values(checks.requirements)].some((r) => r.length)
    ? CHECK_ADVICE
    : null;
