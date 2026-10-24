import type { CommentRow } from "@ofrecord/schemas";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { one, rows, type Tx } from "../session/index.ts";
import { uuidArray } from "../sql.ts";

// Comment reads (docs/api-surface.md, Collaboration), which the writes, the notices, the emailed
// page, and the Audit package share.

/**
 * The Comments with their body as of an instant (now when null): the newest version by then, as
 * `body_at` and `current_body`, and its thread's newest resolve or reopen by then (`res`, wave 7
 * CMP-6), beside the Comment's own columns.
 */
export const commentsAt = (at: Date | null) =>
  sql`comments LEFT JOIN LATERAL (
        SELECT v.body AS current_body, v.created_at AS body_at FROM comment_versions v
         WHERE v.comment_id = comments.id AND (${at}::timestamptz IS NULL OR v.created_at <= ${at}::timestamptz)
         ORDER BY v.created_at DESC, v.id DESC LIMIT 1) v ON true
      LEFT JOIN LATERAL (
        SELECT r.resolved, r.created_at AS resolution_at, r.created_by_actor_id AS resolution_by
          FROM comment_resolutions r
         WHERE r.comment_id = comments.id AND (${at}::timestamptz IS NULL OR r.created_at <= ${at}::timestamptz)
         ORDER BY r.created_at DESC, r.id DESC LIMIT 1) res ON true`;

/**
 * The columns as of an instant (docs/api-surface.md, `as_of`), now when null: a Comment deleted
 * later reads as not deleted, with its body then, since at that instant it was not; one deleted by
 * then has no body. It was edited when its body then is not its first. Rows created later are
 * filtered out by `createdBy`.
 */
export const columnsAsOf = (at: Date | null) => {
  const deletedBy = sql`(deleted_at IS NOT NULL AND (${at}::timestamptz IS NULL OR deleted_at <= ${at}::timestamptz))`;
  return sql`id, project_id, case_id, record_id, parent_comment_id,
      CASE WHEN ${deletedBy} THEN NULL ELSE current_body END AS body, author_actor_id, channel,
      CASE WHEN ${deletedBy} THEN deleted_at END AS deleted_at,
      CASE WHEN ${deletedBy} THEN deleted_by_actor_id END AS deleted_by_actor_id,
      CASE WHEN NOT ${deletedBy} AND body_at > created_at THEN body_at END AS edited_at, created_at,
      CASE WHEN res.resolved THEN res.resolution_at END AS resolved_at,
      CASE WHEN res.resolved THEN res.resolution_by END AS resolved_by_actor_id`;
};
export const createdBy = (at: Date | null) =>
  sql`(${at}::timestamptz IS NULL OR created_at <= ${at}::timestamptz)`;

/** The Comments as of an instant created by then that `where` keeps, `keys` after the columns. */
export const commentRowsAt = (at: Date | null, where: SQL, keys: SQL = sql``) =>
  sql`SELECT ${columnsAsOf(at)}${keys} FROM ${commentsAt(at)} WHERE ${where} AND ${createdBy(at)}`;

/**
 * Every Comment on a Case as of an instant, in thread order (docs/audit-package.md, section 10):
 * by creation time, then id, top-level and replies alike. A Comment its author deleted at or before
 * the instant keeps its row and loses its body.
 */
export async function commentsAsOf(tx: Tx, caseId: string, at: Date) {
  return rows<z.input<typeof CommentRow>>(
    tx,
    sql`${commentRowsAt(at, sql`case_id = ${caseId}`)} ORDER BY created_at, id`,
  );
}

/** Every body of each of a Case's Comments by an instant, oldest first, for the Audit package. */
export function commentVersionsAsOf(tx: Tx, caseId: string, at: Date) {
  return rows<{ comment_id: string; body: string; created_at: Date | string }>(
    tx,
    sql`SELECT comment_id, body, created_at FROM comment_versions
         WHERE comment_id IN (SELECT id FROM comments WHERE case_id = ${caseId}) AND created_at <= ${at} ORDER BY comment_id, created_at, id`,
  );
}

/** A Comment as it is now, or undefined when the session cannot see it. */
export const commentNow = (tx: Tx, id: string) =>
  one<z.input<typeof CommentRow>>(tx, commentRowsAt(null, sql`id = ${id}`));

/** Comments as they are now by id, those the session cannot see or `where` refuses left out. */
export const commentsNow = (tx: Tx, ids: readonly string[], where: SQL) =>
  rows<z.input<typeof CommentRow>>(
    tx,
    sql`${commentRowsAt(null, sql`id = ANY(${uuidArray([...ids])}) AND ${where}`)} ORDER BY id`,
  );

/**
 * Every resolve and reopen of a Case's threads by an instant, in order (wave 7, CMP-6), for the
 * Audit package, which prints each beside its thread's first comment.
 */
export function commentResolutionsAsOf(tx: Tx, caseId: string, at: Date) {
  return rows<{
    comment_id: string;
    resolved: boolean;
    created_at: Date | string;
    created_by_actor_id: string;
  }>(
    tx,
    sql`SELECT comment_id, resolved, created_at, created_by_actor_id FROM comment_resolutions
         WHERE case_id = ${caseId} AND created_at <= ${at} ORDER BY comment_id, created_at, id`,
  );
}
