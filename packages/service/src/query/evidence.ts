import { type SQL, sql } from "drizzle-orm";

/**
 * Whether Decision `d` names a document's Version as Evidence, and whether its decider opened one
 * of those before deciding (case_opens, wave 4): one definition, read by the history scan behind
 * Process health (slice M) and by the Decision field `evidence` of the case query (wave 6).
 */
export const namesDocument = (d: SQL = sql`d`) =>
  sql`EXISTS (SELECT 1 FROM evidence e WHERE e.id = ANY(${d}.evidence_ids) AND e.document_version_id IS NOT NULL)`;

export const openedEvidence = (d: SQL = sql`d`) =>
  sql`EXISTS (SELECT 1 FROM evidence e JOIN case_opens o
                ON o.case_id = e.case_id AND o.document_version_id = e.document_version_id
               WHERE e.id = ANY(${d}.evidence_ids) AND o.actor_id = ${d}.actor_id AND o.opened_at < ${d}.occurred_at)`;

/** The Decision's `evidence` value: opened, named_not_opened, or none_named. */
export const evidenceState = (d: SQL = sql`d`) =>
  sql`(CASE WHEN ${openedEvidence(d)} THEN 'opened' WHEN ${namesDocument(d)} THEN 'named_not_opened' ELSE 'none_named' END)`;
