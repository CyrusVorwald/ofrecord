import type { Scan, ScanEntry, ScanVersion } from "@ofrecord/engine";
import { sql } from "drizzle-orm";
import { belongs } from "../checks/asks.ts";
import { namesDocument, openedEvidence } from "../query/evidence.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/** The asks of the Return in `e` that belong to `requirementId`, by the version in force at `e`. */
export function asksFor(e: ScanEntry, requirementId: string, versions: Scan["versions"]) {
  const definition = versions.get(e.process_version_id)?.definition;
  const spec = definition?.requirements.find((r) => r.id === requirementId);
  return definition ? (e.asks ?? []).filter((a) => belongs(definition, spec, a)) : [];
}

/**
 * A Process's history by `asOf`, read once for its scores and its health (docs/assisted-submission.md,
 * Scoring, Process health), under the caller's row security, so it holds only the Cases the caller
 * can see. Entries are cut by their instant, which equals each Case's sequence prefix, since an
 * entry's instant never falls (docs/audit-package.md, Determinism). A Case's end is read from its
 * entries' changes, never from `cases.final_state`.
 *
 * The history of a Process's Cases, or with no Process of the Cases named, whatever their Process
 * (an Insight over a list, wave 6), with every version of the Processes they run under.
 */
export async function scanProcess(
  tx: Tx,
  at: {
    projectId: string;
    processId?: string;
    asOf: Date;
    caseIds?: string[];
    /** The Process's versions, when the caller has read them already (`processVersions`). */
    versions?: Scan["versions"];
  },
): Promise<Scan> {
  const only = at.caseIds ? sql`AND c.id = ANY(${uuidArray(at.caseIds)})` : sql``;
  const process = at.processId ? sql`c.process_id = ${at.processId} AND` : sql``;
  const entries = await rows<ScanEntry>(
    tx,
    sql`SELECT h.id AS history_id, h.case_id, h.sequence::int AS sequence, h.occurred_at, h.command, h.process_version_id, cr.requirement_id,
               a.kind AS actor_kind, h.authority, h.check_run_ids, h.check_overrides, h.milestones_before, h.milestones_after, h.stages_after,
               h.requirement_statuses_before, h.requirement_statuses_after, h.detail, d.effect, d.asks,
               ${namesDocument()} AS names_document, ${openedEvidence()} AS opened_evidence,
               EXISTS (SELECT 1 FROM evidence e JOIN document_versions v ON v.id = e.document_version_id
                        WHERE e.id = ANY(d.evidence_ids) AND v.source = 'authored') AS cites_page
          FROM case_history h JOIN cases c ON c.id = h.case_id LEFT JOIN actors a ON a.id = h.actor_id
          LEFT JOIN case_requirements cr ON cr.id = h.case_requirement_id
          LEFT JOIN decisions d ON d.history_id = h.id
         WHERE ${process} c.project_id = ${at.projectId} AND h.occurred_at <= ${at.asOf} ${only}
         ORDER BY h.case_id, h.sequence`,
  );
  if (at.versions) return { entries, versions: at.versions };
  if (at.processId) return { entries, versions: await processVersions(tx, at.processId) };
  const versions = await rows<ScanVersion>(
    tx,
    sql`SELECT id, version_number, definition FROM process_versions
         WHERE process_id IN (SELECT process_id FROM cases WHERE id = ANY(${uuidArray(at.caseIds ?? [])}))
         ORDER BY process_id, version_number`,
  );
  return { entries, versions: new Map(versions.map((v) => [v.id, v])) };
}

/** Every version of a Process, in order, as a scan holds them. */
export async function processVersions(tx: Tx, processId: string): Promise<Scan["versions"]> {
  const versions = await rows<ScanVersion>(
    tx,
    sql`SELECT id, version_number, definition FROM process_versions WHERE process_id = ${processId} ORDER BY version_number`,
  );
  return new Map(versions.map((v) => [v.id, v]));
}
