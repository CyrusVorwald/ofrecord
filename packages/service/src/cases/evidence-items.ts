import { type CaseState, evidenceStanding } from "@ofrecord/engine";
import type { EvidenceItem } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import type { OperationContext } from "../registry/definition.ts";
import { rows } from "../session/index.ts";
import { currentVersionAt } from "./load-state.ts";
import { evidenceColumns } from "./rows.ts";

/**
 * Evidence items as reads answer them (docs/api-surface.md, `get-case`): each row with the Document
 * and Version it binds, the Form a response answers, and its standing. The Document's fields are
 * null for a caller who cannot see the Document (docs/documents.md, Access), and for Evidence that
 * is not a Document Version. Standing comes from the engine, the one definition the evaluation's
 * sentences use, so a read as of an instant agrees with the evaluation at that instant.
 */
export type EvidenceItemRow = Omit<
  z.input<typeof EvidenceItem>,
  "stale" | "stale_sentence" | "superseded_by_evidence_id"
>;

/**
 * The SELECT of Evidence items over `evidence e` joined to its history entry `h`, the Documents
 * and Versions as of `asOf` (or now); the caller adds the WHERE clause and the order.
 */
export function evidenceItemSelect(
  ctx: Pick<OperationContext, "permissions">,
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
                    ${shown(sql`f.original_name`)} AS original_name,
                    ${shown(sql`EXISTS (SELECT 1 FROM renditions rn WHERE rn.document_version_id = dv.id AND rn.kind = 'text')`)} AS has_text,
                    fv.form_id, fm.name AS form_name
               FROM evidence e
               JOIN case_history h ON h.id = e.history_id
               LEFT JOIN case_requirements cr ON cr.id = e.case_requirement_id
               LEFT JOIN document_versions dv ON dv.id = e.document_version_id
               LEFT JOIN documents d ON d.id = dv.document_id
               LEFT JOIN document_types dt ON dt.organization_id = d.organization_id AND dt.slug = d.document_type_slug
               LEFT JOIN files f ON f.id = dv.file_id
               LEFT JOIN form_responses fr ON fr.id = e.form_response_id
               LEFT JOIN form_versions fv ON fv.id = fr.form_version_id
               LEFT JOIN forms fm ON fm.id = fv.form_id`;
}

/** One row with its standing among the Case's: why it is stale, and what superseded it. */
const standingOf = (
  item: EvidenceItemRow,
  standing: ReturnType<typeof evidenceStanding>,
): z.input<typeof EvidenceItem> => {
  const found = standing.get(item.id);
  return {
    ...item,
    stale: found?.stale ?? null,
    stale_sentence: found?.staleSentence ?? null,
    superseded_by_evidence_id: found?.supersededBy ?? null,
  };
};

/** Each row with its standing in the Case's state. */
export function withStanding(
  items: readonly EvidenceItemRow[],
  state: CaseState,
): z.input<typeof EvidenceItem>[] {
  const standing = evidenceStanding(state);
  return items.map((item) => standingOf(item, standing));
}

/** One row with its standing in the Case's state. */
export const itemWithStanding = (
  item: EvidenceItemRow,
  state: CaseState,
): z.input<typeof EvidenceItem> => standingOf(item, evidenceStanding(state));

/**
 * A Case's Evidence items through the state's last entry, in id order; `requirementRowId` keeps
 * those bound toward that Requirement or toward none, as an Assignment shows them.
 */
export async function evidenceItems(
  ctx: Pick<OperationContext, "tx" | "permissions">,
  input: { caseId: string; state: CaseState; asOf: Date | null; requirementRowId?: string },
): Promise<z.input<typeof EvidenceItem>[]> {
  const found = await rows<EvidenceItemRow>(
    ctx.tx,
    sql`${evidenceItemSelect(ctx, input.asOf)}
         WHERE e.case_id = ${input.caseId} AND h.sequence <= ${input.state.lastSequence}
           ${input.requirementRowId ? sql`AND (e.case_requirement_id = ${input.requirementRowId} OR e.case_requirement_id IS NULL)` : sql``}
         ORDER BY e.id`,
  );
  return withStanding(found, input.state);
}
