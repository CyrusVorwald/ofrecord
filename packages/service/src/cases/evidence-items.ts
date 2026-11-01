import { type CaseState, evidenceStanding, typeSourceSentence } from "@ofrecord/engine";
import type { EvidenceItem } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { type CaseChecks, caseChecks } from "../checks/case-checks.ts";
import { fileText, versionText } from "../documents/files.ts";
import type { EffectivePermissions } from "../permissions.ts";
import type { OperationContext } from "../registry/definition.ts";
import { rows, type Tx } from "../session/index.ts";
import { currentVersionAt } from "./load-state.ts";
import { evidenceColumns } from "./rows.ts";

/**
 * Evidence items as reads answer them (docs/api-surface.md, `get-case`): each row with the Document
 * and Version it binds, the Form a response answers, the file and version as text, and its
 * standing. The Document's fields are null for a caller who cannot see the Document
 * (docs/documents.md, Access), and for Evidence that is not a Document Version. Standing comes from
 * the engine, the one definition the evaluation's sentences use, so a read as of an instant agrees
 * with the evaluation at that instant, and so do the Check runs beside each (A). The emailed page
 * reads the same items.
 */
export type EvidenceItemRow = Omit<
  z.input<typeof EvidenceItem>,
  | "file_text"
  | "version_text"
  | "stale"
  | "stale_sentence"
  | "superseded_by_evidence_id"
  | "superseded_sentence"
  | "checks"
  | "type_sentence"
> & {
  /** The version of the same Document the item superseded, for `version_text`. */
  replaces_version_number: number | null;
};

/**
 * The SELECT of Evidence items over `evidence e` joined to its history entry `h`, the Documents
 * and Versions as of `asOf` (or now); the caller adds the WHERE clause and the order.
 */
export function evidenceItemSelect(
  ctx: { permissions: EffectivePermissions },
  asOf: Date | null,
): SQL {
  const seen = sql`(d.id IS NOT NULL AND (d.project_id IS NULL OR ${ctx.permissions.projectFilter("project.read", sql`d.project_id`)}))`;
  const shown = (value: SQL) => sql`CASE WHEN ${seen} THEN ${value} END`;
  return sql`SELECT ${evidenceColumns},
                    ${shown(sql`d.id`)} AS document_id,
                    ${shown(sql`d.name`)} AS document_name,
                    ${shown(sql`d.document_type_slug`)} AS document_type_slug,
                    ${shown(sql`dt.name`)} AS document_type_name,
                    ${shown(sql`dv.version_number`)} AS version_number,
                    ${shown(currentVersionAt(sql`d`, asOf))} AS current_version_id,
                    ${shown(sql`dv.status`)} AS version_status,
                    ${shown(sql`f.content_type`)} AS content_type,
                    ${shown(sql`f.size_bytes::float8`)} AS size_bytes,
                    ${shown(sql`dv.original_name`)} AS original_name,
                    ${shown(sql`EXISTS (SELECT 1 FROM renditions rn WHERE rn.document_version_id = dv.id AND rn.kind = 'text')`)} AS has_text,
                    ${shown(sql`rv.version_number`)} AS replaces_version_number,
                    fv.form_id, fm.name AS form_name, e.type_source
               FROM evidence e
               JOIN case_history h ON h.id = e.history_id
               LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
               LEFT JOIN document_versions dv ON dv.id = e.document_version_id
               LEFT JOIN evidence re ON re.id = e.supersedes_evidence_id
               LEFT JOIN document_versions rv ON rv.id = re.document_version_id AND rv.document_id = dv.document_id
               LEFT JOIN documents d ON d.id = dv.document_id
               LEFT JOIN document_types dt ON dt.organization_id = d.organization_id AND dt.slug = d.document_type_slug
               LEFT JOIN files f ON f.id = dv.file_id
               LEFT JOIN form_responses fr ON fr.id = e.form_response_id
               LEFT JOIN form_versions fv ON fv.id = fr.form_version_id
               LEFT JOIN forms fm ON fm.id = fv.form_id`;
}

/** One row with its file and version as text and its standing among the Case's. */
export const shownEvidenceItem = (
  { replaces_version_number, ...item }: EvidenceItemRow,
  standing: ReturnType<typeof evidenceStanding>,
  actors: Readonly<Record<string, string>>,
): Omit<z.input<typeof EvidenceItem>, "checks"> => {
  const found = standing.get(item.id);
  const by = actors[item.created_by_actor_id] ?? "someone";
  return {
    ...item,
    // How its type was set, when not by a rule (wave 7), on the row an approver reads.
    type_sentence: item.type_source ? typeSourceSentence(item.type_source, by) : null,
    file_text:
      item.content_type !== null && item.size_bytes !== null
        ? fileText(item.content_type, item.size_bytes)
        : null,
    version_text: versionText({ ...item, replaces_version_number }),
    stale: found?.stale ?? null,
    stale_sentence: found?.staleSentence ?? null,
    superseded_by_evidence_id: found?.supersededBy ?? null,
    superseded_sentence: found?.supersededSentence ?? null,
  };
};

/** Each row as a reader sees it: its standing in the Case's state, and its results from `checks`. */
export function asShown(
  items: readonly EvidenceItemRow[],
  state: CaseState,
  checks: CaseChecks | undefined,
): z.input<typeof EvidenceItem>[] {
  const standing = evidenceStanding(state);
  return items.map((item) => ({
    ...shownEvidenceItem(item, standing, state.names.actors),
    checks: checks?.of(item) ?? [],
  }));
}

/**
 * A Case's Evidence items through the state's last entry, in id order; `requirementRowId` keeps
 * those bound toward that Requirement or toward none, as an Assignment shows them, with their
 * results from `checks`, absent for a page that shows none.
 */
export async function evidenceItems(
  ctx: { tx: Tx; permissions: EffectivePermissions },
  input: { caseId: string; state: CaseState; asOf: Date | null; requirementRowId?: string },
  checks?: CaseChecks,
): Promise<z.input<typeof EvidenceItem>[]> {
  const found = await rows<EvidenceItemRow>(
    ctx.tx,
    sql`${evidenceItemSelect(ctx, input.asOf)}
         WHERE e.case_id = ${input.caseId} AND h.sequence <= ${input.state.lastSequence}
           ${input.requirementRowId ? sql`AND (e.case_requirement_id = ${input.requirementRowId} OR e.case_requirement_id IS NULL)` : sql``}
         ORDER BY e.id`,
  );
  return asShown(found, input.state, checks);
}

/**
 * A case's Checks' views and the Evidence it shows now with their results, read once for what a
 * person reads of both: the emailed page's conditions, a notice's concerns, and the decision held
 * to them (`concernsFrom`).
 */
export async function currentEvidence(
  ctx: OperationContext,
  loaded: { row: { id: string }; state: CaseState },
): Promise<{ checks: CaseChecks; shown: z.input<typeof EvidenceItem>[] }> {
  const checks = await caseChecks(ctx, loaded, null);
  const shown = await evidenceItems(
    ctx,
    { caseId: loaded.row.id, state: loaded.state, asOf: null },
    checks,
  );
  return { checks, shown };
}
