import { type CaseState, CHECK_ADVICE } from "@ofrecord/engine";
import { EvidenceCheck } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { trackRecords } from "./accuracy.ts";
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
    return { of: () => [], requirements: {}, runs: [] };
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
  };
}

/** The line above any result, when an item or a Requirement carries one. */
export const checkAdvice = (items: { checks: unknown[] }[], checks: CaseChecks) =>
  [...items.map((i) => i.checks), ...Object.values(checks.requirements)].some((r) => r.length)
    ? CHECK_ADVICE
    : null;
