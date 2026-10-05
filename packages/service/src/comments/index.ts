import { uuidv7 } from "@ofrecord/db/ids";
import type { CommentRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { idTaken, invalid, notFound } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { idKey, instantKey, type KeysetSort, pagedRowsBy } from "../pagination.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one, rows, type Tx } from "../session/index.ts";

/**
 * Comments (docs/api-surface.md, Collaboration). A deleted Comment keeps its row and loses its body
 * in every read, so the API and the Audit package show it the same way.
 */
const columns = sql`id, project_id, case_id, record_id, parent_comment_id, CASE WHEN deleted_at IS NULL THEN body END AS body, author_actor_id, channel, deleted_at, created_at`;

/**
 * The columns as of an instant (docs/api-surface.md, `as_of`): a Comment deleted later reads as not
 * deleted, with its body, since at that instant it was not; one deleted by then has no body. Rows
 * created later are filtered out by `createdBy`.
 */
const columnsAsOf = (at: Date | null) => {
  const deletedBy = sql`(deleted_at IS NOT NULL AND (${at}::timestamptz IS NULL OR deleted_at <= ${at}::timestamptz))`;
  return sql`id, project_id, case_id, record_id, parent_comment_id,
      CASE WHEN ${deletedBy} THEN NULL ELSE body END AS body, author_actor_id, channel,
      CASE WHEN ${deletedBy} THEN deleted_at END AS deleted_at, created_at`;
};
const createdBy = (at: Date | null) =>
  sql`(${at}::timestamptz IS NULL OR created_at <= ${at}::timestamptz)`;

/**
 * Every Comment on a Case as of an instant, in thread order (docs/audit-package.md, section 10):
 * by creation time, then id, top-level and replies alike. A Comment its author deleted at or before
 * the instant keeps its row and loses its body.
 */
export async function commentsAsOf(tx: Tx, caseId: string, at: Date) {
  return rows<z.input<typeof CommentRow>>(
    tx,
    sql`SELECT ${columnsAsOf(at)} FROM comments WHERE case_id = ${caseId} AND ${createdBy(at)} ORDER BY created_at, id`,
  );
}

/** A Comment the caller just wrote or touched, so it must exist. */
const loadComment = (ctx: OperationContext, id: string) =>
  exactlyOne<z.input<typeof CommentRow>>(
    ctx.tx,
    sql`SELECT ${columns} FROM comments WHERE id = ${id}`,
    "comment",
  );

async function subjectProject(
  ctx: OperationContext,
  input: { case_id?: string | undefined; record_id?: string | undefined },
) {
  if ((input.case_id === undefined) === (input.record_id === undefined))
    throw invalid("Name a case or a record.");
  if (input.case_id) {
    const c = await one<{ project_id: string }>(
      ctx.tx,
      sql`SELECT project_id FROM cases WHERE id = ${input.case_id}`,
    );
    if (!c) throw notFound("That case was not found.");
    return c.project_id;
  }
  const r = await one<{ project_id: string | null }>(
    ctx.tx,
    sql`SELECT project_id FROM records WHERE id = ${input.record_id}`,
  );
  if (!r) throw notFound("That record was not found.");
  return r.project_id;
}

export const createComment = implement(contracts.createComment, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = await subjectProject(ctx, input);
    ctx.require("project.write", projectId);
    if (input.parent_comment_id) {
      const parent = await one<{ case_id: string | null; record_id: string | null }>(
        ctx.tx,
        sql`SELECT case_id, record_id FROM comments WHERE id = ${input.parent_comment_id}`,
      );
      if (
        !parent ||
        parent.case_id !== (input.case_id ?? null) ||
        parent.record_id !== (input.record_id ?? null)
      ) {
        throw notFound("That comment was not found.");
      }
    }
    // A client may mint the id (docs/client-architecture.md); one already taken is a conflict.
    const id = input.id ?? uuidv7();
    const inserted = await rows<{ id: string }>(
      ctx.tx,
      sql`INSERT INTO comments (id, organization_id, project_id, case_id, record_id, parent_comment_id, body, author_actor_id, channel, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.case_id ?? null}, ${input.record_id ?? null}, ${input.parent_comment_id ?? null}, ${input.body}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted.length === 0) throw idTaken();
    await emitEvents(ctx.tx, scopeOf(ctx), [
      {
        type: "comment.created",
        subjectId: id,
        projectId,
        ...(input.case_id ? { caseId: input.case_id } : {}),
        payload: {
          comment_id: id,
          case_id: input.case_id ?? null,
          record_id: input.record_id ?? null,
        },
      },
    ]);
    return loadComment(ctx, id);
  },
});

/**
 * A thread's order, the one the Audit package prints (section 10): by the instant the server
 * recorded, then the id, since a client's id says nothing about when the Comment was written.
 */
const threadOrder = (list: string): KeysetSort => ({
  name: list,
  direction: "asc",
  keys: [instantKey(sql`created_at`), idKey(sql`id`)],
});

export const listComments = implement(contracts.listComments, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = await subjectProject(ctx, input);
    ctx.permissions.requireOn(projectId, "read");
    return pagedRowsBy<z.input<typeof CommentRow>>(
      ctx.tx,
      input,
      threadOrder(contracts.listComments.name),
      (p) => sql`SELECT ${columnsAsOf(input.as_of ?? null)}${p.keys} FROM comments
           WHERE case_id IS NOT DISTINCT FROM ${input.case_id ?? null}::uuid AND record_id IS NOT DISTINCT FROM ${input.record_id ?? null}::uuid
             AND parent_comment_id IS NULL AND ${createdBy(input.as_of ?? null)} AND ${p.after} ${p.tail}`,
    );
  },
});

export const listCommentReplies = implement(contracts.listCommentReplies, {
  scope: "handler",
  async handler(ctx, input) {
    const parent = await one<{ id: string; project_id: string | null }>(
      ctx.tx,
      sql`SELECT id, project_id FROM comments WHERE id = ${input.comment_id}`,
    );
    if (!parent) throw notFound("That comment was not found.");
    ctx.permissions.requireOn(parent.project_id, "read");
    return pagedRowsBy<z.input<typeof CommentRow>>(
      ctx.tx,
      input,
      threadOrder(contracts.listCommentReplies.name),
      (p) =>
        sql`SELECT ${columnsAsOf(input.as_of ?? null)}${p.keys} FROM comments WHERE parent_comment_id = ${parent.id} AND ${createdBy(input.as_of ?? null)} AND ${p.after} ${p.tail}`,
    );
  },
});

export const deleteComment = implement(contracts.deleteComment, {
  scope: "handler",
  async handler(ctx, input) {
    // Only the author may delete, and anyone else learns nothing (not found, never forbidden).
    const [updated] = await rows<{ project_id: string | null }>(
      ctx.tx,
      sql`UPDATE comments SET deleted_at = ${ctx.now} WHERE id = ${input.comment_id} AND author_actor_id = ${ctx.actor.id} AND deleted_at IS NULL RETURNING project_id`,
    );
    if (!updated) throw notFound("That comment was not found.");
    ctx.require("project.write", updated.project_id);
    return loadComment(ctx, input.comment_id);
  },
});

export const commentOperations = [createComment, listComments, listCommentReplies, deleteComment];
