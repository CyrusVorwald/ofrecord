import { uuidv7 } from "@ofrecord/db/ids";
import { SOMEONE } from "@ofrecord/engine";
import type { CommentRow, CommentVersionRow } from "@ofrecord/schemas";
import { type CommentNode, commentTree, mentionIds } from "@ofrecord/schemas/comment-markdown";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { byCodeUnit } from "@ofrecord/schemas/order";
import { sql } from "drizzle-orm";
import type { z } from "zod";
import { caseReaders } from "../cases/eligibility.ts";
import { caseNotFound, idTaken, invalidFields, notFound } from "../errors.ts";
import type { OutboundEvent } from "../events.ts";
import { actorNames } from "../members.ts";
import { followedCases, noticeCommented } from "../notifications/follow.ts";
import { createNotice, noticeKey } from "../notifications/index.ts";
import { referencesOfText } from "../pages/references.ts";
import { idKey, instantKey, type KeysetSort, pagedRowsBy } from "../pagination.ts";
import { refuseArchived } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { lockTx, uuidArray } from "../sql.ts";
import { commentNow, commentRowsAt } from "./reads.ts";

/**
 * Comments (docs/api-surface.md, Collaboration). Every body a Comment has had is a row of
 * `comment_versions`, its first included, and its body as of an instant is the newest by then. A
 * deleted Comment keeps its row and loses its body in every read, so the API and the Audit package
 * show it the same way.
 */

const loadComment = (ctx: OperationContext, id: string) =>
  commentNow(ctx.tx, id).then((c) => c ?? Promise.reject(notFound("That comment was not found.")));

/**
 * The instant a write to a Comment records: now, or when the clock reads earlier, just after its
 * newest body for a body and at it for a deletion, so ties and a slow clock cannot hide a body or
 * put one after the deletion (DECISIONS.md). Taken under the Comment's row lock.
 */
const after = (ctx: OperationContext, commentId: string, gap = sql`interval '1 microsecond'`) =>
  sql`GREATEST(${ctx.now}::timestamptz, (SELECT max(created_at) FROM comment_versions WHERE comment_id = ${commentId}) + ${gap})`;

async function subjectProject(
  ctx: OperationContext,
  input: { case_id?: string | undefined; record_id?: string | undefined },
  write = false,
) {
  if (input.case_id) {
    const c = await one<{ project_id: string }>(
      ctx.tx,
      sql`SELECT project_id FROM cases WHERE id = ${input.case_id}`,
    );
    if (!c) throw caseNotFound();
    return c.project_id;
  }
  // A comment's Record is held until it commits, and is never one an import's Undo archived
  // (eow-c C1, C15): an Undo that waits for it then finds the comment and keeps the Record.
  const r = await one<{ project_id: string | null }>(
    ctx.tx,
    write
      ? sql`SELECT project_id FROM records WHERE id = ${input.record_id} AND archived_at IS NULL FOR KEY SHARE`
      : sql`SELECT project_id FROM records WHERE id = ${input.record_id}`,
  );
  if (!r) throw notFound("That record was not found.");
  return r.project_id;
}

/** Whether a comment renders any text: past markdown's nesting limit a body renders none. */
const holdsText = (nodes: CommentNode[]): boolean =>
  nodes.some((n) =>
    typeof n === "string"
      ? n.trim() !== ""
      : "mention" in n || "citation" in n || holdsText(n.children),
  );

/**
 * The Comments on the one subject the input names, by its own column, so the index on it serves
 * both the condition and the thread's order.
 */
const onSubject = (input: { case_id?: string | undefined; record_id?: string | undefined }) =>
  input.case_id ? sql`case_id = ${input.case_id}` : sql`record_id = ${input.record_id}`;

/**
 * The comment a reply answers: on its subject, and no reply itself, since a thread is one level.
 * Answers its author, whom the reply tells.
 */
async function checkParent(
  ctx: OperationContext,
  input: z.output<typeof contracts.createComment.input>,
): Promise<string | undefined> {
  if (!input.parent_comment_id) return undefined;
  const parent = await one<{ parent_comment_id: string | null; author_actor_id: string }>(
    ctx.tx,
    sql`SELECT parent_comment_id, author_actor_id FROM comments WHERE id = ${input.parent_comment_id} AND ${onSubject(input)}`,
  );
  if (!parent) throw notFound("That comment was not found.");
  if (parent.parent_comment_id)
    throw invalidFields([
      { path: ["parent_comment_id"], message: "Reply to the first comment of the thread." },
    ]);
  return parent.author_actor_id;
}

/** What a write checks of a body: that it renders some text. */
function checkBody(body: string) {
  if (!holdsText(commentTree(body)))
    throw invalidFields([{ path: ["body"], message: contracts.EMPTY_COMMENT }]);
}

/** The Comment a write touches and the subject it is on. */
interface Commented {
  id: string;
  projectId: string | null;
  caseId: string | null;
  recordId: string | null;
}

const commented = (
  id: string,
  row: { project_id: string | null; case_id: string | null; record_id: string | null },
): Commented => ({
  id,
  projectId: row.project_id,
  caseId: row.case_id,
  recordId: row.record_id,
});

/**
 * A body of a Comment, and the references its cite links write with it (ADR 0016, section 2): each
 * one the writer reads, refused at `body` otherwise.
 */
async function insertVersion(ctx: OperationContext, c: Commented, id: string, body: string) {
  await ctx.tx.execute(
    sql`INSERT INTO comment_versions (id, organization_id, project_id, case_id, record_id, comment_id, body, created_at, created_by_actor_id)
        VALUES (${id}, ${ctx.session.organizationId}, ${c.projectId}, ${c.caseId}, ${c.recordId}, ${c.id}, ${body}, ${after(ctx, c.id)}, ${ctx.actor.id})`,
  );
  await referencesOfText(
    { tx: ctx.tx, organizationId: ctx.session.organizationId, now: ctx.now },
    { kind: "comment_version", id, projectId: c.projectId, caseId: c.caseId, recordId: c.recordId },
    body,
    "body",
  );
}

const commentEvent = (
  type:
    | "comment.created"
    | "comment.updated"
    | "comment.deleted"
    | "comment.resolved"
    | "comment.unresolved",
  c: Commented,
): OutboundEvent => ({
  type,
  subjectId: c.id,
  projectId: c.projectId,
  ...(c.caseId ? { caseId: c.caseId } : {}),
  payload: { comment_id: c.id, case_id: c.caseId, record_id: c.recordId },
});

const UNREAD_FOR_MS = 5 * 60_000;

/**
 * The mention step of a write (docs/api-surface.md, Collaboration), in its transaction: everyone a
 * write adds a mention of must read its Case, and each but the writer is told once per Comment, by
 * the key; a new reply tells its parent's author, unless they wrote it or it mentions them. Each
 * notice waits, and is dropped once its reader has read the comment. Nobody gains access by a
 * mention, so nobody is told about a Case they cannot read.
 */
async function noticeMentions(
  ctx: OperationContext,
  c: Commented,
  ids: string[],
  parentAuthorId?: string,
) {
  if (ids.length > 0 && !c.caseId)
    throw invalidFields([{ path: ["body"], message: "Mentions are for comments on a case." }]);
  if (!c.caseId) return;
  const readers = new Set(
    (
      await rows<{ actor_id: string }>(
        ctx.tx,
        sql`SELECT r.actor_id FROM ${caseReaders(c.caseId)} WHERE r.actor_id = ANY(${uuidArray(ids)})`,
      )
    ).map((r) => r.actor_id),
  );
  const strangers = ids.filter((id) => !readers.has(id));
  if (strangers.length > 0) {
    const named = Object.values(await actorNames(ctx.tx, strangers)).sort(byCodeUnit);
    throw invalidFields(
      (named.length ? named : [SOMEONE]).map((name) => ({
        path: ["body"],
        message: `${name} cannot see this case.`,
      })),
    );
  }
  const told = [
    ...ids.map((id) => ["mentioned", id] as const),
    ...(parentAuthorId && !ids.includes(parentAuthorId)
      ? [["replied", parentAuthorId] as const]
      : []),
  ];
  for (const [kind, actorId] of told) {
    if (actorId === ctx.actor.id) continue;
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind,
      key: noticeKey.of(kind, c.id, actorId),
      actorId,
      projectId: c.projectId,
      caseId: c.caseId,
      assignmentId: null,
      sendAfter: new Date(ctx.now.getTime() + UNREAD_FOR_MS),
      detail: { comment_id: c.id, by_actor_id: ctx.actor.id },
    });
  }
}

export const createComment = implement(contracts.createComment, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = await subjectProject(ctx, input, true);
    ctx.require("project.write", projectId);
    checkBody(input.body);
    await refuseArchived(ctx.tx, projectId);
    const parentAuthorId = await checkParent(ctx, input);
    // A client may mint the id (docs/client-architecture.md); one already taken is a conflict.
    const id = input.id ?? uuidv7();
    const inserted = await rows<{ id: string }>(
      ctx.tx,
      sql`INSERT INTO comments (id, organization_id, project_id, case_id, record_id, parent_comment_id, body, author_actor_id, channel, created_at, created_by_actor_id)
          VALUES (${id}, ${ctx.session.organizationId}, ${projectId}, ${input.case_id ?? null}, ${input.record_id ?? null}, ${input.parent_comment_id ?? null}, ${input.body}, ${ctx.actor.id}, ${ctx.channel}, ${ctx.now}, ${ctx.actor.id})
          ON CONFLICT DO NOTHING RETURNING id`,
    );
    if (inserted.length === 0) throw idTaken();
    const c = { id, projectId, caseId: input.case_id ?? null, recordId: input.record_id ?? null };
    // The first body is its first version, under the Comment's own id.
    await insertVersion(ctx, c, id, input.body);
    // A reply on a resolved thread reopens it, so a new word is never folded away (review B1).
    if (input.parent_comment_id) {
      await lockThread(ctx, input.parent_comment_id);
      if (await threadResolved(ctx, input.parent_comment_id))
        await setThread(ctx, { ...c, id: input.parent_comment_id }, false);
    }
    const mentioned = mentionIds(input.body);
    await noticeMentions(ctx, c, mentioned, parentAuthorId);
    if (c.caseId && projectId) {
      await noticeCommented(ctx.tx, scopeOf(ctx), {
        projectId,
        caseId: c.caseId,
        commentId: id,
        told: [...mentioned, ...(parentAuthorId ? [parentAuthorId] : [])],
        sendAfter: new Date(ctx.now.getTime() + UNREAD_FOR_MS),
      });
    }
    ctx.emit([commentEvent("comment.created", c)]);
    return loadComment(ctx, id);
  },
});

/**
 * The author changes their own live Comment at any time, as Linear allows, and every earlier body
 * is kept (DECISIONS.md); anyone else learns nothing. An unchanged body writes nothing. The row is
 * locked first, so a delete or another edit waits, and the body read after it is the newest.
 */
const updateComment = implement(contracts.updateComment, {
  scope: "handler",
  async handler(ctx, input) {
    await ctx.tx.execute(sql`SELECT 1 FROM comments WHERE id = ${input.comment_id} FOR UPDATE`);
    const found = await commentNow(ctx.tx, input.comment_id);
    if (!found?.body || found.author_actor_id !== ctx.actor.id)
      throw notFound("That comment was not found.");
    ctx.require("project.write", found.project_id);
    checkBody(input.body);
    await refuseArchived(ctx.tx, found.project_id);
    if (found.body === input.body) return found;
    const c = commented(found.id, found);
    await insertVersion(ctx, c, uuidv7(), input.body);
    const kept = new Set(mentionIds(found.body));
    const added = mentionIds(input.body).filter((id) => !kept.has(id));
    await noticeMentions(ctx, c, added);
    ctx.emit([commentEvent("comment.updated", c)]);
    return loadComment(ctx, c.id);
  },
});

/** Every body a Comment has had by an instant, newest first; none once it was deleted by then. */
const listCommentVersions = implement(contracts.listCommentVersions, {
  scope: "handler",
  async handler(ctx, input) {
    const at = input.as_of ?? null;
    const comment = await one<{ id: string; project_id: string | null; gone: boolean }>(
      ctx.tx,
      sql`SELECT id, project_id, deleted_at <= COALESCE(${at}::timestamptz, 'infinity') AS gone FROM comments WHERE id = ${input.comment_id}`,
    );
    if (!comment) throw notFound("That comment was not found.");
    ctx.permissions.requireOn(comment.project_id, "read");
    if (comment.gone) return { items: [], next_cursor: null };
    return pagedRowsBy<z.input<typeof CommentVersionRow>>(
      ctx.tx,
      input,
      {
        name: contracts.listCommentVersions.name,
        direction: "desc",
        keys: [instantKey(sql`v.created_at`), idKey(sql`v.id`)],
      },
      (p) => sql`SELECT v.id, v.comment_id, v.body, v.created_at${p.keys} FROM comment_versions v
          WHERE v.comment_id = ${comment.id} AND (${at}::timestamptz IS NULL OR v.created_at <= ${at}::timestamptz)
            AND ${p.after} ${p.tail}`,
    );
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

const listComments = implement(contracts.listComments, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = await subjectProject(ctx, input);
    ctx.permissions.requireOn(projectId, "read");
    // A follower who has never marked a case has read nothing since it started.
    const caseId = sql`${input.case_id ?? null}::uuid`;
    const read = await one<{ read_through: Date | null }>(
      ctx.tx,
      sql`SELECT COALESCE((SELECT read_through FROM case_reads WHERE case_id = ${caseId} AND actor_id = ${ctx.actor.id}),
                          (SELECT created_at FROM cases WHERE id = ${caseId} AND id IN ${followedCases(ctx.actor.id)})) AS read_through`,
    );
    const found = await pagedRowsBy<z.input<typeof CommentRow>>(
      ctx.tx,
      input,
      threadOrder(contracts.listComments.name),
      (p) =>
        sql`${commentRowsAt(input.as_of ?? null, sql`${onSubject(input)} AND (${input.replies ?? false}::boolean OR parent_comment_id IS NULL) AND ${p.after}`, p.keys)} ${p.tail}`,
    );
    return { ...found, read_through: read?.read_through?.toISOString() ?? null };
  },
});

const listCommentReplies = implement(contracts.listCommentReplies, {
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
        sql`${commentRowsAt(input.as_of ?? null, sql`parent_comment_id = ${parent.id} AND ${p.after}`, p.keys)} ${p.tail}`,
    );
  },
});

/**
 * The author deletes their own Comment, and whoever manages its Project deletes anyone's (Slack's
 * and Linear's administrators do); anyone else learns nothing (not found, never forbidden).
 */
const deleteComment = implement(contracts.deleteComment, {
  scope: "handler",
  async handler(ctx, input) {
    const found = await one<{
      project_id: string | null;
      case_id: string | null;
      record_id: string | null;
      author_actor_id: string;
    }>(
      ctx.tx,
      sql`SELECT project_id, case_id, record_id, author_actor_id FROM comments WHERE id = ${input.comment_id} AND deleted_at IS NULL FOR UPDATE`,
    );
    const manages = found?.project_id
      ? ctx.permissions.project(found.project_id).has("project.manage")
      : false;
    if (!found || (found.author_actor_id !== ctx.actor.id && !manages))
      throw notFound("That comment was not found.");
    ctx.require("project.write", found.project_id);
    await refuseArchived(ctx.tx, found.project_id);
    await ctx.tx.execute(
      sql`UPDATE comments SET deleted_at = ${after(ctx, input.comment_id, sql`interval '0'`)}, deleted_by_actor_id = ${ctx.actor.id} WHERE id = ${input.comment_id}`,
    );
    ctx.emit([commentEvent("comment.deleted", commented(input.comment_id, found))]);
    return loadComment(ctx, input.comment_id);
  },
});

/**
 * Whether the thread of first comment `id` stands resolved now, read under its thread lock
 * (`lockThread`), which every resolve, reopen, and reply takes first.
 */
async function threadResolved(ctx: OperationContext, id: string): Promise<boolean> {
  const row = await one<{ resolved: boolean }>(
    ctx.tx,
    sql`SELECT resolved FROM comment_resolutions WHERE comment_id = ${id} ORDER BY created_at DESC, id DESC LIMIT 1`,
  );
  return row?.resolved ?? false;
}

/**
 * Serializes the writes to one thread's state: an advisory lock every writer can take, since the
 * comments' row policy lets only its author or a manager lock the row (review S1).
 */
const lockThread = (ctx: OperationContext, id: string) => lockTx(ctx.tx, "comment-thread", id);

/** Appends a resolve or reopen of thread `c`, after the last, and tells the change feed and webhooks. */
async function setThread(ctx: OperationContext, c: Commented, resolved: boolean) {
  await ctx.tx.execute(
    sql`INSERT INTO comment_resolutions (id, organization_id, project_id, case_id, record_id, comment_id, resolved, created_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${c.projectId}, ${c.caseId}, ${c.recordId}, ${c.id}, ${resolved},
                GREATEST(${ctx.now}::timestamptz, (SELECT max(created_at) FROM comment_resolutions WHERE comment_id = ${c.id}) + interval '1 microsecond'), ${ctx.actor.id})`,
  );
  ctx.emit([commentEvent(resolved ? "comment.resolved" : "comment.unresolved", c)]);
}

/**
 * A thread resolved or reopened (wave 7, CMP-6), by anyone who may comment on its subject, as
 * Linear's Resolve thread is anyone's: on its first comment, a deleted one included, since it still
 * heads its thread; under the thread's lock, appended with who and when so the thread reads as it
 * stood at any instant. A thread already in that state writes nothing, however many press at once.
 */
const resolveComment = implement(contracts.resolveComment, {
  scope: "handler",
  async handler(ctx, input) {
    const found = await loadComment(ctx, input.comment_id);
    ctx.require("project.write", found.project_id);
    if (found.parent_comment_id)
      throw invalidFields([
        { path: ["comment_id"], message: "Resolve the first comment of the thread." },
      ]);
    await refuseArchived(ctx.tx, found.project_id);
    await lockThread(ctx, found.id);
    if ((await threadResolved(ctx, found.id)) === input.resolved) return loadComment(ctx, found.id);
    await setThread(ctx, commented(found.id, found), input.resolved);
    return loadComment(ctx, found.id);
  },
});

/**
 * Each resolve and reopen of a subject's threads, oldest first, as of an instant (wave 7, final
 * review CMP-6): what the case's History tells in its place in time.
 */
const listThreadResolutions = implement(contracts.listThreadResolutions, {
  scope: "handler",
  async handler(ctx, input) {
    const projectId = await subjectProject(ctx, input);
    ctx.permissions.requireOn(projectId, "read");
    const at = input.as_of ?? null;
    return pagedRowsBy<z.input<typeof contracts.ThreadResolutionRow>>(
      ctx.tx,
      input,
      threadOrder(contracts.listThreadResolutions.name),
      (p) =>
        sql`SELECT id, comment_id, resolved, created_by_actor_id AS actor_id, created_at${p.keys}
              FROM comment_resolutions
             WHERE ${onSubject(input)} AND (${at}::timestamptz IS NULL OR created_at <= ${at}::timestamptz)
               AND ${p.after} ${p.tail}`,
    );
  },
});

export const commentOperations = [
  createComment,
  listComments,
  listCommentReplies,
  updateComment,
  listCommentVersions,
  deleteComment,
  resolveComment,
  listThreadResolutions,
];
