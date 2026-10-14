import { uuidv7 } from "@ofrecord/db/ids";
import type { OpenChannel } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/audit";
import { type SQL, sql } from "drizzle-orm";
import { isOutsideClient } from "../drafts/holder.ts";
import { notFound, notPermitted } from "../errors.ts";
import { implement } from "../registry/definition.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { inMyWork } from "./eligibility.ts";
import { caseIn } from "./rows.ts";

/**
 * Opened (docs/audit-package.md, Certificate): the first open of an Assignment, or of a Document
 * Version cited on a Case, by one person, kept in `case_opens` at most once each, as DocuSign's
 * certificate keeps a recipient's Viewed. A soft write: no history entry, no event, no notice, and
 * nothing a reader of the Case sees but the Audit package. An open already held stays as first
 * recorded.
 */
export interface Opener {
  organizationId: string;
  projectId: string;
  caseId: string;
  /** Who opened it: the person, whatever session the page was read under. */
  actorId: string;
  channel: OpenChannel;
  at: Date;
}

/** Inserts the first open the selection names: `assignment_id`, or the Version and its Document. */
async function insertOpen(tx: Tx, o: Opener, selection: SQL): Promise<number> {
  const inserted = await rows<{ id: string }>(
    tx,
    sql`INSERT INTO case_opens (id, organization_id, project_id, case_id, actor_id, assignment_id, document_version_id, document_id, channel, opened_at, created_by_actor_id)
        SELECT ${uuidv7()}::uuid, ${o.organizationId}::uuid, ${o.projectId}::uuid, ${o.caseId}::uuid, ${o.actorId}::uuid,
               s.assignment_id, s.document_version_id, s.document_id, ${o.channel}, ${o.at}::timestamptz, ${o.actorId}::uuid
          FROM (${selection}) s
        ON CONFLICT DO NOTHING
        RETURNING id`,
  );
  return inserted.length;
}

/**
 * The first open of each open Assignment on the Case that waits on the person, by the predicate My
 * work lists by (`inMyWork`), so a pool's Role and a delegation count as they do there; or, given
 * `assignmentId`, of that Assignment alone, which an emailed link names.
 */
export async function openAssignments(tx: Tx, o: Opener, assignmentId?: string): Promise<number> {
  const which = assignmentId ? sql`a.id = ${assignmentId}` : inMyWork(o.actorId, o.at);
  const found = await rows<{ id: string }>(
    tx,
    sql`SELECT a.id FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id JOIN cases c ON c.id = a.case_id
         WHERE a.case_id = ${o.caseId} AND a.status = 'open' AND ${which}
         ORDER BY a.id`,
  );
  // One statement per Assignment, so each first open gets its own id.
  let recorded = 0;
  for (const a of found) {
    recorded += await insertOpen(
      tx,
      o,
      sql`SELECT ${a.id}::uuid AS assignment_id, NULL::uuid AS document_version_id, NULL::uuid AS document_id`,
    );
  }
  return recorded;
}

/**
 * The first open of a document Evidence item's Version on the Case; undefined when the Case has no
 * such item, so the caller answers not found.
 */
export async function openEvidence(
  tx: Tx,
  o: Opener,
  evidenceId: string,
): Promise<number | undefined> {
  const item = await one<{ document_version_id: string; document_id: string }>(
    tx,
    sql`SELECT document_version_id, document_id FROM evidence
         WHERE id = ${evidenceId} AND case_id = ${o.caseId} AND kind = 'document'`,
  );
  if (!item) return undefined;
  return insertOpen(
    tx,
    o,
    sql`SELECT NULL::uuid AS assignment_id, ${item.document_version_id}::uuid AS document_version_id, ${item.document_id}::uuid AS document_id`,
  );
}

/**
 * `record-case-open`: the web app's first open of the Case's Assignments that wait on the caller,
 * or of one Evidence item; opened from a Teams card's link, on channel `teams`.
 */
const recordCaseOpen = implement(contracts.recordCaseOpen, {
  scope: "project",
  async handler(ctx, input) {
    // An open is the person's own sight of the Case, which the certificate prints; a client's call
    // is not one (ADR 0013, section 6).
    if (isOutsideClient(ctx.channel))
      throw notPermitted("Only OfRecord's own pages record that you opened a case.");
    const found = await caseIn(ctx.tx, input);
    const opener: Opener = {
      organizationId: ctx.session.organizationId,
      projectId: input.project_id,
      caseId: found.id,
      actorId: ctx.actor.id,
      channel: input.from === "teams" ? "teams" : "web",
      at: ctx.now,
    };
    if (input.evidence_id === undefined) return { recorded: await openAssignments(ctx.tx, opener) };
    const recorded = await openEvidence(ctx.tx, opener, input.evidence_id);
    if (recorded === undefined) throw notFound("That evidence item was not found.");
    return { recorded };
  },
});

export const openOperations = [recordCaseOpen];
