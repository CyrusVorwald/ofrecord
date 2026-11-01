import {
  type CaseState,
  CHECK_ADVICE,
  type ShownResult,
  takenSentence,
  withChecksLine,
  withSummary,
} from "@ofrecord/engine";
import { type Evaluation, EvidenceCheck } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { uuidArray } from "../sql.ts";
import { trackRecords } from "./accuracy.ts";
import { checksOfType } from "./sources.ts";
import { versionChecks } from "./upload-job.ts";
import { hidden, type Row, recordedBy, runColumns, runsFrom, storedRun, viewOf } from "./views.ts";

/** A Case's Check results: beside each Evidence item, and by Requirement for its Checks that read no file. */
export interface CaseChecks {
  of: (item: {
    document_version_id: string | null;
    form_response_id: string | null;
  }) => EvidenceCheck[];
  requirements: Record<string, EvidenceCheck[]>;
  /**
   * The runs read, oldest first, each with whether its result is hidden: the newest of each Check
   * on each file, on the intake Form's response, and on each Requirement with no file, and each
   * Requirement's newest `decide` run of each Check, which its decide note reads (service C-5).
   */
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

/** The Versions a run over an upload became once its upload was bound, as text. */
const boundVersions = sql`COALESCE((SELECT array_agg(e.document_version_id::text) FROM evidence e
  WHERE e.case_id = r.case_id AND e.upload_id IS NOT NULL
    AND e.upload_id::text IN (SELECT jsonb_array_elements_text(i->'ref'->'file_ids') FROM jsonb_array_elements(r.inputs) i)), '{}')`;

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
  const found = await rows<
    Row & { intake_form_response_id: string | null; bound_version_ids: string[] }
  >(
    ctx.tx,
    // A run over an upload before it bound (`ref.file_ids`) is the Version's it became (review B2).
    // Only the newest run of each Check in each place it shows is read, and each Requirement's
    // newest `decide` run, so the hidden and override reads run on those alone (service C-5).
    sql`WITH bound AS (
          SELECT r.id, r.check_id, r.attached_to, r.setting_in_force, cr.requirement_id,
                 ARRAY(SELECT jsonb_array_elements_text(i->'ref'->'document_version_ids') FROM jsonb_array_elements(r.inputs) i)
                 || ${boundVersions} AS files
            FROM check_runs r LEFT JOIN case_requirements cr ON cr.id = r.case_requirement_id
           WHERE r.case_id = ${row.id} AND r.attached_to <> 'return_ask' AND ${recordedBy(asOf)}
        ), placed AS (
          SELECT id, check_id, 'version:' || f AS place FROM bound, unnest(files) f
          UNION ALL SELECT id, check_id, 'form' FROM bound WHERE attached_to = 'form'
          UNION ALL SELECT id, check_id, 'requirement:' || requirement_id FROM bound
                     WHERE requirement_id IS NOT NULL AND cardinality(files) = 0
          UNION ALL SELECT id, check_id, 'decide:' || requirement_id FROM bound
                     WHERE requirement_id IS NOT NULL AND attached_to = 'requirement' AND setting_in_force = 'decide'
        ), newest AS (
          SELECT DISTINCT ON (place, check_id) id FROM placed ORDER BY place, check_id, id DESC
        )
        SELECT ${runColumns}, c.intake_form_response_id, ${hidden(asOf)} AS hidden, ${boundVersions} AS bound_version_ids
          FROM ${runsFrom(asOf ?? undefined)} JOIN cases c ON c.id = r.case_id
         WHERE r.id IN (SELECT id FROM newest) ORDER BY r.id`,
  );
  const files = (run: (typeof found)[number]) => [
    ...run.inputs.flatMap((i) => i.ref.document_version_ids ?? []),
    ...run.bound_version_ids,
  ];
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
        taken: run.hidden ? null : takenOf(run),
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

/** The engine's "Amount was taken from the quote." for a run that compared a value with itself. */
const takenOf = (run: Row): string | null => {
  const stored = storedRun(run);
  return stored.compared?.taken && stored.document !== undefined
    ? takenSentence(stored.compared.label, stored.document)
    : null;
};

/** The line above any result, when an item or a Requirement carries one. */
export const checkAdvice = (items: { checks: unknown[] }[], checks: CaseChecks) =>
  [...items.map((i) => i.checks), ...Object.values(checks.requirements)].some((r) => r.length)
    ? CHECK_ADVICE
    : null;

/** The Check results shown on a Case's evidence: each current item's, never a superseded one's. */
export const onCurrentEvidence = (
  evidence: { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
) => evidence.filter((item) => item.superseded_by_evidence_id === null).flatMap((i) => i.checks);

/**
 * The runs whose concern a case shows: each result on a current item and on a Requirement, as
 * `withChecks` counts them (wave 7, outside O23; service C-5), a hidden result left out. The emailed
 * page says each, and a notice that asks to decide names their Checks (clarity critique, decider).
 */
export function shownConcerns(
  checks: Pick<CaseChecks, "runs" | "requirements">,
  evidence: { superseded_by_evidence_id: string | null; checks: EvidenceCheck[] }[],
): CaseChecks["runs"] {
  const shown = new Set(
    [...onCurrentEvidence(evidence), ...Object.values(checks.requirements).flat()].map(
      (run) => run.check_run_id,
    ),
  );
  return checks.runs.filter((run) => shown.has(run.id) && !run.hidden && run.result === "concern");
}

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
  const onEvidence = onCurrentEvidence(evidence);
  const running: ShownResult[] = checks.running.map((name) => ({ name, result: "running" }));
  const resultsOf = (runs: EvidenceCheck[]): ShownResult[] => [
    ...runs.flatMap((run) =>
      run.result
        ? [{ name: run.check_name, result: run.result, ...(run.taken ? { taken: run.taken } : {}) }]
        : [],
    ),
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

/** What a case's Checks found for one requirement's row (wave 7, IW-3): concerns, not sure or could not run, and nothing. */
export interface CheckCounts {
  concerns: number;
  unsettled: number;
  clear: number;
  /** Checks still running on a current file of the case, whose job has not finished. */
  running: number;
  /** Whether any Check is set up for the case's files, its intake Form, or the requirement itself. */
  set_up: boolean;
}

const NO_CHECKS: CheckCounts = { concerns: 0, unsettled: 0, clear: 0, running: 0, set_up: false };

/** Whether `definition` sets up any Check a row of Requirement `requirementId` could show. */
const checksSetUp = (definition: CaseState["definition"] | undefined, requirementId: string) =>
  !!definition &&
  [
    ...(definition.forms ?? []),
    ...(definition.documentTypes ?? []),
    ...definition.requirements.filter((r) => r.id === requirementId),
  ].some((p) => (p.checks?.length ?? 0) > 0);

type CountedRun = {
  case_id: string;
  check_id: string;
  name: string;
  result: string;
  attached_to: string;
  requirement_id: string | null;
  versions: string[];
  form_response: string | null;
  hidden: boolean;
};

/**
 * What the Checks found on each of `caseIds`, by case and requirement, as a list counts them: of
 * the newest result of each Check on each current file and on the intake Form's response, and of
 * each of the requirement's own Checks that read no file, by Check name, the categories the
 * decision's Checks' line names (`withChecks`): found a concern; was not sure or could not run;
 * found nothing. A hidden sampled result is left out. One read for the page, of the stored results
 * alone: no model and no evaluation.
 */
export async function checkCountsOf(
  ctx: Pick<OperationContext, "tx">,
  definitions: ReadonlyMap<string, CaseState["definition"]>,
): Promise<(caseId: string, requirementId: string) => CheckCounts> {
  const caseIds = [...definitions.keys()];
  if (caseIds.length === 0) return () => NO_CHECKS;
  const ids = uuidArray(caseIds);
  // The files whose Checks' job has not finished, each a run still to come.
  const pending = await rows<{ case_id: string; type: string }>(
    ctx.tx,
    sql`SELECT j.payload->>'case_id' AS case_id, d.document_type_slug AS type FROM jobs j
          JOIN document_versions v ON v.id = (j.payload->>'document_version_id')::uuid
          JOIN documents d ON d.id = v.document_id
         WHERE j.kind = ${versionChecks.name} AND j.completed_at IS NULL
           AND (j.payload->>'case_id')::uuid = ANY(${ids})`,
  );
  const runs = await rows<CountedRun>(
    ctx.tx,
    sql`SELECT r.case_id, r.check_id, r.check_snapshot->>'name' AS name, r.result, r.attached_to, cr.requirement_id,
               COALESCE((SELECT array_agg(DISTINCT v) FROM jsonb_array_elements(r.inputs) i,
                           jsonb_array_elements_text(COALESCE(i->'ref'->'document_version_ids', '[]'::jsonb)) v), '{}') AS versions,
               c.intake_form_response_id AS form_response, ${hidden()} AS hidden
          FROM check_runs r JOIN cases c ON c.id = r.case_id LEFT JOIN case_requirements cr ON cr.id = r.case_requirement_id
         WHERE r.case_id = ANY(${ids}) AND r.attached_to <> 'return_ask' AND r.moment <> 'return'
         ORDER BY r.id`,
  );
  const current = await rows<{ case_id: string; version: string | null; response: string | null }>(
    ctx.tx,
    sql`SELECT e.case_id, e.document_version_id::text AS version, e.form_response_id::text AS response FROM evidence e
         WHERE e.case_id = ANY(${ids}) AND NOT EXISTS (SELECT 1 FROM evidence n WHERE n.supersedes_evidence_id = e.id)`,
  );
  const byCase = Map.groupBy(runs, (r) => r.case_id);
  const files = Map.groupBy(current, (e) => e.case_id);
  /** The newest run of each Check among `list`, as `caseChecks` shows one. */
  const newest = (list: CountedRun[]) => [...new Map(list.map((r) => [r.check_id, r])).values()];
  return (caseId, requirementId) => {
    const found = byCase.get(caseId) ?? [];
    const evidence = files.get(caseId) ?? [];
    const onFiles = evidence.flatMap((e) =>
      e.version
        ? newest(found.filter((r) => r.versions.includes(e.version as string)))
        : e.response
          ? newest(found.filter((r) => r.attached_to === "form" && r.form_response === e.response))
          : [],
    );
    const own = newest(
      found.filter((r) => r.requirement_id === requirementId && r.versions.length === 0),
    );
    const shown = [...onFiles, ...own].filter((r) => !r.hidden);
    const named = (results: string[]) =>
      new Set(shown.filter((r) => results.includes(r.result)).map((r) => r.name)).size;
    const definition = definitions.get(caseId);
    return {
      concerns: named(["concern"]),
      unsettled: named(["unsure", "unavailable"]),
      clear: named(["clear"]),
      running: new Set(
        pending
          .filter((p) => p.case_id === caseId && definition)
          .flatMap((p) =>
            checksOfType(definition as CaseState["definition"], p.type).map((c) => c.name),
          ),
      ).size,
      set_up: checksSetUp(definition, requirementId),
    };
  };
}
