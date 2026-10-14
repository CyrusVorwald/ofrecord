import {
  type CaseState,
  CHECK_ADVICE,
  type ShownResult,
  withChecksLine,
  withSummary,
} from "@ofrecord/engine";
import { type Evaluation, EvidenceCheck } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { trackRecords } from "./accuracy.ts";
import { checksOfType } from "./sources.ts";
import { versionChecks } from "./upload-job.ts";
import { hidden, type Row, recordedBy, runColumns, runsFrom, viewOf } from "./views.ts";

/** A Case's Check results: beside each Evidence item, and by Requirement for its Checks that read no file. */
export interface CaseChecks {
  of: (item: {
    document_version_id: string | null;
    form_response_id: string | null;
  }) => EvidenceCheck[];
  requirements: Record<string, EvidenceCheck[]>;
  /** Every run read, oldest first, each with whether its result is hidden. */
  runs: Row[];
  /**
   * The names of the Checks still running on a file of the case, now: those of each file whose
   * Checks' job has not finished. None in a read as of an instant.
   */
  running: string[];
}

/** The Checks of each file on the case whose Checks' job is still to finish. */
async function stillRunning(
  ctx: Pick<OperationContext, "tx">,
  caseId: string,
  definition: CaseState["definition"],
): Promise<string[]> {
  if (!definition.documentTypes?.some((t) => t.checks?.length)) return [];
  const pending = await rows<{ type: string }>(
    ctx.tx,
    sql`SELECT d.document_type_slug AS type FROM jobs j
          JOIN document_versions v ON v.id = (j.payload->>'document_version_id')::uuid
          JOIN documents d ON d.id = v.document_id
         WHERE j.kind = ${versionChecks.name} AND j.completed_at IS NULL AND j.payload->>'case_id' = ${caseId}`,
  );
  return [...new Set(pending.flatMap((p) => checksOfType(definition, p.type).map((c) => c.name)))];
}

/**
 * The Case's results by `asOf`, read only when `definition` carries a Check, a Return's asks aside
 * (asks-standing.ts): beside a document the newest run of each Check that read its Version, beside
 * the intake Form's response each of the Form's Checks, which joined the Case at its start, and on
 * a Requirement each of its Checks that read no file; a hidden sampled result is left out of each.
 * Each shown run carries its Check's track record (accuracy.ts), but a hidden one and one on a
 * submission the reader is asked for.
 */
export async function caseChecks(
  ctx: Pick<OperationContext, "tx" | "session" | "now" | "actor">,
  { row, state }: { row: { id: string }; state: Pick<CaseState, "definition" | "eligibility"> },
  asOf: Date | null,
): Promise<CaseChecks> {
  const { definition } = state;
  const parts = [...(definition.forms ?? []), ...(definition.documentTypes ?? [])];
  if (![...parts, ...definition.requirements].some((p) => p.checks?.length))
    return { of: () => [], requirements: {}, runs: [], running: [] };
  const running = asOf ? [] : await stillRunning(ctx, row.id, definition);
  const found = await rows<Row & { intake_form_response_id: string | null }>(
    ctx.tx,
    sql`SELECT ${runColumns}, c.intake_form_response_id, ${hidden(asOf)} AS hidden FROM ${runsFrom(asOf ?? undefined)} JOIN cases c ON c.id = r.case_id
         WHERE r.case_id = ${row.id} AND r.attached_to <> 'return_ask' AND ${recordedBy(asOf)} ORDER BY r.id`,
  );
  const files = (run: Row) => run.inputs.flatMap((i) => i.ref.document_version_ids ?? []);
  const forms = found.filter((run) => run.attached_to === "form");
  const fileless = Map.groupBy(
    found.filter((run) => run.requirement_id !== null && !files(run).length),
    (run) => run.requirement_id,
  );
  /** The newest run of each Check among `runs`. */
  const newest = (runs: Row[]) => [...new Map(runs.map((run) => [run.check_id, run])).values()];
  const shown = [
    ...[...new Set(found.flatMap(files))].map((v) => found.filter((r) => files(r).includes(v))),
    forms,
    ...fileless.values(),
  ].flatMap(newest);
  // A hidden result carries no sentences, and beside the reader's own submission the requester's shows.
  const own = (id: string | null) =>
    definition.requirements.some((r) => r.id === id && r.kind === "submission") &&
    state.eligibility[id ?? ""]?.includes(ctx.actor.id);
  const lines = await trackRecords(
    ctx,
    shown.filter((run) => !run.hidden && !own(run.requirement_id)),
    asOf ?? ctx.now,
  );
  const newestOf = (runs: Row[]) =>
    newest(runs).map((run) =>
      EvidenceCheck.parse({
        ...viewOf(run),
        check_run_id: run.id,
        track_record: lines.get(run.id) ?? null,
      }),
    );
  return {
    of: ({ document_version_id: version, form_response_id: response }) =>
      newestOf(
        version
          ? found.filter((run) => files(run).includes(version))
          : forms.filter((run) => response !== null && run.intake_form_response_id === response),
      ),
    requirements: Object.fromEntries([...fileless].map(([id, runs]) => [id, newestOf(runs)])),
    runs: found,
    running,
  };
}

/** The line above any result, when an item or a Requirement carries one. */
export const checkAdvice = (items: { checks: unknown[] }[], checks: CaseChecks) =>
  [...items.map((i) => i.checks), ...Object.values(checks.requirements)].some((r) => r.length)
    ? CHECK_ADVICE
    : null;

/**
 * The evaluation with each requirement still to be worked given its Checks' line among the
 * conditions of its decision (`checklist`): the newest shown result of each Check on the case's
 * current evidence and on the requirement itself, and each Check still running on a file, which
 * keeps the line from saying the checks found no concern (GitHub's "Some checks haven't completed
 * yet"). A result the sample hides is left out.
 */
export function withChecks(
  evaluation: Evaluation,
  evidence: { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
  checks: Pick<CaseChecks, "requirements" | "running">,
): Evaluation {
  const own = checks.requirements;
  const onEvidence = evidence
    .filter((item) => item.superseded_by_evidence_id === null)
    .flatMap((item) => item.checks);
  const running: ShownResult[] = checks.running.map((name) => ({ name, result: "running" }));
  const resultsOf = (runs: EvidenceCheck[]): ShownResult[] => [
    ...runs.flatMap((run) => (run.result ? [{ name: run.check_name, result: run.result }] : [])),
    ...running,
  ];
  return {
    ...evaluation,
    requirements: evaluation.requirements.map((r) =>
      r.checklist.length === 0
        ? r
        : {
            ...r,
            ...withSummary(
              withChecksLine(r.checklist, resultsOf([...onEvidence, ...(own[r.id] ?? [])])),
            ),
          },
    ),
  };
}
