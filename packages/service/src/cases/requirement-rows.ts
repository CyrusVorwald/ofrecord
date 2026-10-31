import { type CaseState, storedStatus } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import type { Tx } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { RequirementCatalog } from "./catalog.ts";

/**
 * A `case_requirements` row as the evaluation decides it (docs/data-model.md, Projections): what a
 * command writes and what the projection report compares, so the two read one mapping.
 */
export interface RequirementRow {
  id: string | null;
  requirement_id: string;
  kind: string;
  enforcement: string;
  status: string;
  awaiting: boolean;
  origin: string;
  spec: unknown;
  opened_at: string | null;
  due_at: string | null;
  name: string;
  paused_at: string | null;
}

/** One row per Requirement the evaluation knows, with the stored status and the id of its row. */
export function requirementRows(
  state: CaseState,
  evaluation: Evaluation,
  rowIdOf: (requirementId: string) => string | null,
): RequirementRow[] {
  const catalog = RequirementCatalog.of(state.definition, state.changes);
  return evaluation.requirements.map((r) => ({
    id: rowIdOf(r.id),
    requirement_id: r.id,
    kind: r.kind,
    enforcement: r.enforcement,
    status: storedStatus(r.status),
    awaiting: r.status === "needs_reconfirmation",
    origin: r.origin,
    spec: r.origin === "definition" ? null : (catalog.changedSpec(r.id) ?? null),
    opened_at: state.openedAt[r.id]?.toISOString() ?? null,
    due_at: r.dueAt ?? null,
    name: r.name,
    paused_at: r.pausedSince ?? null,
  }));
}

/** The rows as a record set `u`, typed as the table types them, so Postgres compares them. */
export const requirementRecordset = (wanted: readonly RequirementRow[]): SQL =>
  sql`jsonb_to_recordset(${jsonb(wanted)}) AS u(id uuid, requirement_id text, kind text, enforcement text, status text, awaiting boolean, origin text, spec jsonb, opened_at timestamptz, due_at timestamptz, name text, paused_at timestamptz)`;

/** Each column the evaluation decides, as the table names it and as the wanted row does. */
const COMPARED = [
  ["status", "status"],
  ["awaiting_reconfirmation", "awaiting"],
  ["enforcement", "enforcement"],
  ["kind", "kind"],
  ["origin", "origin"],
  ["opened_at", "opened_at"],
  ["due_at", "due_at"],
  ["name", "name"],
  ["paused_at", "paused_at"],
  ["spec", "spec"],
] as const;

/**
 * Whether the stored row `cr` differs from the wanted row `u` in one column: by Postgres's own
 * `IS DISTINCT FROM`, so instants and jsonb compare as values, and `spec` only where the wanted row
 * carries one, since a definition's Requirement keeps none.
 */
const columnDiffers = ([stored, wanted]: (typeof COMPARED)[number]): SQL => {
  const differs = sql`cr.${sql.raw(stored)} IS DISTINCT FROM u.${sql.raw(wanted)}`;
  return wanted === "spec" ? sql`(u.spec IS NOT NULL AND ${differs})` : differs;
};

/**
 * Whether the stored row `cr` differs from the wanted row `u` in any column the evaluation decides.
 * Which entry closed a row is history's, not the evaluation's, so it is not compared here.
 */
export const requirementDiffers = sql`(${sql.join(COMPARED.map(columnDiffers), sql` OR `)})`;

/** The names of the columns in which `cr` differs from `u`, as an array. */
export const differingColumns = sql`array_remove(ARRAY[${sql.join(
  COMPARED.map((c) => sql`CASE WHEN ${columnDiffers(c)} THEN ${c[0]}::text END`),
  sql`, `,
)}]::text[], NULL)`;

/**
 * Writes the wanted rows over the stored ones that differ. A row is closed by `historyId` when it
 * leaves `open` or `not_applicable`, and keeps the entry that closed it otherwise. A command passes
 * its entry, and also rewrites a row whose closing entry is out of step with its status; a repair
 * has no entry, so a row it closes names none until the next command's entry fills it.
 */
export async function updateRequirementRows(
  tx: Tx,
  wanted: readonly RequirementRow[],
  historyId: string | null,
): Promise<void> {
  if (wanted.length === 0) return;
  const closingOutOfStep = historyId
    ? sql` OR (cr.closed_by_history_id IS NULL) IS DISTINCT FROM (u.status IN ('open', 'not_applicable'))`
    : sql``;
  await tx.execute(
    sql`UPDATE case_requirements cr
           SET status = u.status, awaiting_reconfirmation = u.awaiting, enforcement = u.enforcement, kind = u.kind, origin = u.origin,
               spec = COALESCE(u.spec, cr.spec), opened_at = u.opened_at, due_at = u.due_at, name = u.name, paused_at = u.paused_at,
               closed_by_history_id = CASE WHEN u.status IN ('open', 'not_applicable') THEN NULL
                 WHEN cr.status IN ('open', 'not_applicable') OR cr.closed_by_history_id IS NULL THEN ${historyId}::uuid
                 ELSE cr.closed_by_history_id END
          FROM ${requirementRecordset(wanted)}
         WHERE cr.id = u.id AND (${requirementDiffers}${closingOutOfStep})`,
  );
}
