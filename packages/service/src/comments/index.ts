import { uuidv7 } from "@ofrecord/db/ids";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalid, notFound } from "../errors.ts";
import { emitEvents } from "../events.ts";
import { decodeCursor, page, pageInput, toPage } from "../pagination.ts";
import { defineOperation, type OperationContext } from "../registry/definition.ts";
import { one, rows } from "../session/index.ts";

/** Comments (docs/api-surface.md, Collaboration): threaded remarks on a Case or Record; the author may delete their own. */
export const CommentRow = z.object({
  id: z.string(),
  project_id: z.string().nullable(),
  case_id: z.string().nullable(),
  record_id: z.string().nullable(),
  parent_comment_id: z.string().nullable(),
  body: z.string(),
  author_actor_id: z.string(),
  channel: z.string(),
  deleted_at: z.string().nullable(),
  created_at: z.string(),
});

const columns = sql`id, project_id, case_id, record_id, parent_comment_id, body, author_actor_id, channel, deleted_at, created_at`;

async function subjectProject(
  ctx: OperationContext,
  input: { case_id?: string | undefined; record_id?: string | undefined },
) {
  if ((input.case_id === undefined) === (input.record_id === undefined))
    throw invalid("Name a case or a record, not both.");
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

export const createComment = defineOperation({
  name: "create-comment",
  group: "collaboration",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/comments",
  input: z
    .object({
      case_id: z.string().optional(),
      record_id: z.string().optional(),
      parent_comment_id: z.string().optional(),
      body: z.string().min(1),
    })
    .refine(
      (v) => (v.case_id === undefined) !== (v.record_id === undefined),
      "Name a case or a record, not both.",
    ),
  output: CommentRow,
  status: 201,
  permissions: ["project.write"],
  confirmation: "Post the comment.",
  phase: 1,
  description: "Posts a comment on a case or a record, optionally as a reply.",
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
    const id = uuidv7();
    await ctx.tx.execute(
      sql`INSERT INTO comments (id, organization_id, project_id, case_id, record_id, parent_comment_id, body, author_actor_id, channel, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.case_id ?? null}, ${input.record_id ?? null}, ${input.parent_comment_id ?? null}, ${input.body}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.actor.id})`,
    );
    await emitEvents(
      ctx.tx,
      { organizationId: ctx.session.organizationId, actorId: ctx.actor.id, now: ctx.now },
      [
        {
          type: "comment.created",
          subjectId: id,
          ...(input.case_id ? { caseId: input.case_id } : {}),
          payload: {
            comment_id: id,
            case_id: input.case_id ?? null,
            record_id: input.record_id ?? null,
          },
        },
      ],
    );
    return one<z.input<typeof CommentRow>>(
      ctx.tx,
      sql`SELECT ${columns} FROM comments WHERE id = ${id}`,
    ) as Promise<z.input<typeof CommentRow>>;
  },
});

export const listComments = defineOperation({
  name: "list-comments",
  group: "collaboration",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/comments",
  input: z.object({
    case_id: z.string().optional(),
    record_id: z.string().optional(),
    ...pageInput,
  }),
  output: page(CommentRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The top-level comments on a case or a record.",
  async handler(ctx, input) {
    const projectId = await subjectProject(ctx, input);
    if (projectId) ctx.require("project.read", projectId);
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof CommentRow>>(
      ctx.tx,
      sql`SELECT ${columns} FROM comments
           WHERE case_id IS NOT DISTINCT FROM ${input.case_id ?? null}::uuid AND record_id IS NOT DISTINCT FROM ${input.record_id ?? null}::uuid
             AND parent_comment_id IS NULL AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const listCommentReplies = defineOperation({
  name: "list-comment-replies",
  group: "collaboration",
  kind: "read",
  scope: "handler",
  tier: 1,
  method: "GET",
  path: "/comments/{comment_id}/replies",
  input: z.object({ comment_id: z.string(), ...pageInput }),
  output: page(CommentRow),
  permissions: ["project.read"],
  phase: 1,
  description: "The replies to a comment.",
  async handler(ctx, input) {
    const parent = await one<{ id: string; project_id: string | null }>(
      ctx.tx,
      sql`SELECT id, project_id FROM comments WHERE id = ${input.comment_id}`,
    );
    if (!parent) throw notFound("That comment was not found.");
    if (parent.project_id) ctx.require("project.read", parent.project_id);
    const after = decodeCursor(input.cursor);
    const items = await rows<z.input<typeof CommentRow>>(
      ctx.tx,
      sql`SELECT ${columns} FROM comments WHERE parent_comment_id = ${parent.id} AND (${after}::uuid IS NULL OR id > ${after}::uuid) ORDER BY id LIMIT ${input.limit + 1}`,
    );
    return toPage(items, input.limit);
  },
});

export const deleteComment = defineOperation({
  name: "delete-comment",
  group: "collaboration",
  kind: "write",
  scope: "handler",
  tier: 2,
  method: "POST",
  path: "/comments/{comment_id}/delete",
  input: z.object({ comment_id: z.string() }),
  output: CommentRow,
  permissions: ["project.write"],
  confirmation: "Delete your comment.",
  destructive: true,
  phase: 1,
  description: "Deletes the caller's own comment; the row is kept.",
  async handler(ctx, input) {
    // Only the author may delete, and anyone else learns nothing (not found, never forbidden).
    const updated = await rows<{ id: string }>(
      ctx.tx,
      sql`UPDATE comments SET deleted_at = ${ctx.now} WHERE id = ${input.comment_id} AND author_actor_id = ${ctx.actor.id} AND deleted_at IS NULL RETURNING id`,
    );
    if (updated.length === 0) throw notFound("That comment was not found.");
    return one<z.input<typeof CommentRow>>(
      ctx.tx,
      sql`SELECT ${columns} FROM comments WHERE id = ${input.comment_id}`,
    ) as Promise<z.input<typeof CommentRow>>;
  },
});

export const commentOperations = [createComment, listComments, listCommentReplies, deleteComment];
