import { isPerson } from "@ofrecord/engine";
import type {
  ActorKind,
  Authority,
  HistoryCommand,
  HistoryDetail,
  OutcomeEffect,
  ProcessDefinition,
  RequirementStatus,
  StoredCheckOverride,
  StoredReturnAsk,
} from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { belongs } from "../checks/asks.ts";
import { namesDocument, openedEvidence } from "../query/evidence.ts";
import { rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

/**
 * A Process's history by `asOf`, read once for its scores and its health (docs/assisted-submission.md,
 * Scoring, Process health), under the caller's row security, so it holds only the Cases the caller
 * can see. Entries are cut by their instant, which equals each Case's sequence prefix, since an
 * entry's instant never falls (docs/audit-package.md, Determinism). A Case's end is read from its
 * entries' changes, never from `cases.final_state`.
 */
export interface ScanEntry {
  /** The history entry's id; a Decision names it as `history_id`. */
  history_id: string;
  case_id: string;
  sequence: number;
  occurred_at: Date;
  command: HistoryCommand;
  process_version_id: string;
  requirement_id: string | null;
  actor_kind: ActorKind;
  authority: Authority;
  check_run_ids: string[];
  check_overrides: StoredCheckOverride[];
  milestones_before: string[];
  milestones_after: string[];
  requirement_statuses_before: Record<string, RequirementStatus>;
  requirement_statuses_after: Record<string, RequirementStatus>;
  detail: HistoryDetail;
  /** The entry's Decision, when it records one. */
  effect: OutcomeEffect | null;
  asks: StoredReturnAsk[] | null;
  /**
   * Whether the entry's Decision names a document's Version as Evidence, whether its decider opened
   * one of those before deciding (case_opens, wave 4), and whether one is a frozen page; false with none.
   */
  names_document: boolean;
  opened_evidence: boolean;
  cites_page: boolean;
}

export interface ScanVersion {
  id: string;
  version_number: number;
  definition: ProcessDefinition;
}

export interface Scan {
  /** By Case, then sequence. */
  entries: ScanEntry[];
  /** Every version of the Process, by number. */
  versions: Map<string, ScanVersion>;
}

export const time = (at: Date | string) => new Date(at).getTime();

/** Whether a person's Return in `e` reopened `requirementId`, or with null any Requirement. */
export const returnedBy = (e: ScanEntry, requirementId: string | null) =>
  isPerson(e.actor_kind) &&
  e.detail.changes.some(
    (c) => c.kind === "returned" && (requirementId === null || c.requirementId === requirementId),
  );

/** The asks of the Return in `e` that belong to `requirementId`, by the version in force at `e`. */
export function asksFor(e: ScanEntry, requirementId: string, versions: Scan["versions"]) {
  const definition = versions.get(e.process_version_id)?.definition;
  const spec = definition?.requirements.find((r) => r.id === requirementId);
  return definition ? (e.asks ?? []).filter((a) => belongs(definition, spec, a)) : [];
}

/**
 * The history of a Process's Cases, or with no Process of the Cases named, whatever their Process
 * (an Insight over a list, wave 6), with every version of the Processes they run under.
 */
export async function scanProcess(
  tx: Tx,
  at: { projectId: string; processId?: string; asOf: Date; caseIds?: string[] },
): Promise<Scan> {
  const only = at.caseIds ? sql`AND c.id = ANY(${uuidArray(at.caseIds)})` : sql``;
  const process = at.processId ? sql`c.process_id = ${at.processId} AND` : sql``;
  const entries = await rows<ScanEntry>(
    tx,
    sql`SELECT h.id AS history_id, h.case_id, h.sequence::int AS sequence, h.occurred_at, h.command, h.process_version_id, cr.requirement_id,
               a.kind AS actor_kind, h.authority, h.check_run_ids, h.check_overrides, h.milestones_before, h.milestones_after,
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
  const versions = await rows<ScanVersion>(
    tx,
    at.processId
      ? sql`SELECT id, version_number, definition FROM process_versions WHERE process_id = ${at.processId} ORDER BY version_number`
      : sql`SELECT id, version_number, definition FROM process_versions
             WHERE process_id IN (SELECT process_id FROM cases WHERE id = ANY(${uuidArray(at.caseIds ?? [])}))
             ORDER BY process_id, version_number`,
  );
  return { entries, versions: new Map(versions.map((v) => [v.id, v])) };
}
