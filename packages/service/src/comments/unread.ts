import { uuidv7 } from "@ofrecord/db/ids";
import type { UnreadCaseRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { inMyWork } from "../cases/eligibility.ts";
import { eventFollowers } from "../event-followers.ts";
import { inboxChanged, readCaseGroup, writeStates } from "../inbox/state.ts";
import { followedCases } from "../notifications/follow.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { caseIn } from "../projects.ts";
import { writeEvents } from "../registry/context.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { exactlyOne, one } from "../session/index.ts";

/**
 * Unread comments (docs/api-surface.md, Collaboration; DECISIONS.md, the unread model). A person
 * follows the cases they take part in, or chose to follow, unless they unfollowed them
 * (`followedCases`, ADR 0012); opening a case follows nothing (Linear). A comment is unread to
 * them when someone else posted it after their read marker and it is not deleted; an edit is not
 * new (Slack). Each fragment reads as the session's Actor, whose own rows row-level security shows.
 */
const unreadOn = (actorId: string, caseId: SQL) =>
  sql`comments u WHERE u.case_id = ${caseId} AND u.author_actor_id <> ${actorId} AND u.deleted_at IS NULL
        AND u.created_at > COALESCE((SELECT r.read_through FROM case_reads r WHERE r.case_id = ${caseId} AND r.actor_id = ${actorId}), '-infinity')`;

/** How many comments on a case the Actor has not read: 0 unless they follow it. */
export const unreadCount = (actorId: string, caseId: SQL): SQL =>
  sql`CASE WHEN ${caseId} IN ${followedCases(actorId)} THEN (SELECT count(*)::int FROM ${unreadOn(actorId, caseId)}) ELSE 0 END`;

/**
 * The comments on a case the Actor has not read, as one row to join laterally, read in one scan as
 * `list-unread-cases` reads them: how many (`unread`), 0 unless they follow it, and the newest
 * one's instant (`last_comment_at`), which Mark as read reads through, null when none is.
 */
export const unreadOf = (actorId: string, caseId: SQL): SQL =>
  sql`(SELECT count(*)::int AS unread, max(u.created_at) AS last_comment_at
         FROM ${unreadOn(actorId, caseId)} AND ${caseId} IN ${followedCases(actorId)})`;

/**
 * The caller's marker moves to the newest comment they were shown, never back and never past now,
 * so every instant comes from the server's clock and nothing posted after they looked is read. A
 * client names an instant to the millisecond, as a JavaScript Date holds it, so the marker covers
 * the whole millisecond it names.
 */
/**
 * The reader's own streams hear their read marker of the case moved, as an inbox event only they
 * read, so the case's row and My work's rows of it read their unread count again in every tab
 * (review S5); the delta names the case's row for a case's group.
 */
async function announceRead(ctx: OperationContext, caseId: string) {
  const scope = scopeOf(ctx);
  const event = inboxChanged(ctx.actor.id, [`case:${caseId}`]);
  if (scope.emit) scope.emit([event]);
  else await writeEvents(ctx.tx, scope, [event], eventFollowers);
}

const markCaseRead = implement(contracts.markCaseRead, {
  scope: "project",
  async handler(ctx, input) {
    const found = await caseIn(ctx.tx, input);
    const was = await one<{ read_through: Date | null }>(
      ctx.tx,
      sql`SELECT read_through FROM case_reads WHERE case_id = ${found.id} AND actor_id = ${ctx.actor.id} FOR UPDATE`,
    );
    const { read_through } = await exactlyOne<{ read_through: Date }>(
      ctx.tx,
      sql`INSERT INTO case_reads (id, organization_id, project_id, case_id, actor_id, read_through, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${found.id}, ${ctx.actor.id},
                  LEAST(${input.read_through}::timestamptz + interval '999 microseconds', ${ctx.now}::timestamptz), ${ctx.actor.id})
          ON CONFLICT (case_id, actor_id) DO UPDATE SET read_through = GREATEST(case_reads.read_through, EXCLUDED.read_through)
          RETURNING read_through`,
      "case read",
    );
    const inbox = await one<{ read_through: Date | null }>(
      ctx.tx,
      sql`SELECT read_through FROM inbox_states WHERE actor_id = ${ctx.actor.id} AND group_key = ${`case:${found.id}`}`,
    );
    // Viewing the case reads its inbox group, but what asks the reader to act (ADR 0012).
    await readCaseGroup(ctx.tx, scopeOf(ctx), found.id, { sparing: true, through: read_through });
    await announceRead(ctx, found.id);
    return {
      read_through: read_through.toISOString(),
      was_read_through: was?.read_through?.toISOString() ?? null,
      was_inbox_read_through: inbox?.read_through?.toISOString() ?? null,
    };
  },
});

/**
 * Mark as read's Undo (CL-3): the caller's marker goes back to `read_through`, never forward, and
 * with none to before the case began, so every comment by someone else is unread again; given
 * `inbox_read_through`, the case's inbox group goes back where Mark as read found it too.
 */
const markCaseUnread = implement(contracts.markCaseUnread, {
  scope: "project",
  async handler(ctx, input) {
    const found = await caseIn(ctx.tx, input);
    // Nothing read goes back to before the case began, so every comment on it is unread again.
    // The marker's guard lets it back only where this transaction says so (`case_reads_guard_update`).
    const back =
      input.read_through === null
        ? sql`(SELECT LEAST(c.created_at, (SELECT min(u.created_at) FROM comments u WHERE u.case_id = c.id)) - interval '1 microsecond'
                 FROM cases c WHERE c.id = ${found.id})`
        : sql`${input.read_through}::timestamptz`;
    await ctx.tx.execute(sql`SELECT set_config('ofrecord.read_marker_back', 'on', true)`);
    const moved = await one<{ read_through: Date | null }>(
      ctx.tx,
      sql`UPDATE case_reads SET read_through = LEAST(read_through, ${back})
           WHERE case_id = ${found.id} AND actor_id = ${ctx.actor.id}
           RETURNING read_through`,
    );
    await ctx.tx.execute(sql`SELECT set_config('ofrecord.read_marker_back', 'off', true)`);
    // The case's inbox group goes back to where Mark as read found it, never forward.
    const inbox = input.inbox_read_through;
    if (inbox !== undefined)
      await writeStates(ctx.tx, scopeOf(ctx), [`case:${found.id}`], (g) => ({
        ...g.marks,
        read_through:
          inbox === null
            ? null
            : g.marks.read_through && g.marks.read_through < new Date(inbox)
              ? g.marks.read_through
              : new Date(inbox),
      }));
    await announceRead(ctx, found.id);
    return {
      read_through:
        input.read_through === null ? null : (moved?.read_through?.toISOString() ?? null),
    };
  },
});

/**
 * The followed cases with comments the caller has not read, the newest comment first; unassigned,
 * only those with no open Assignment in their My work, waiting on them or on a delegator for them,
 * by the predicate `list-assignments` with `mine` uses, so a case shows in one list or the other.
 */
const listUnreadCases = implement(contracts.listUnreadCases, {
  scope: "handler",
  async handler(ctx, input) {
    const me = ctx.actor.id;
    const unread = sql`SELECT c.id AS case_id, c.project_id, c.number, c.title, pr.name AS process_name,
             t.unread, t.last_comment_at, t.last_author_actor_id
        FROM cases c JOIN processes pr ON pr.id = c.process_id
        CROSS JOIN LATERAL (
          SELECT count(*)::int AS unread, max(u.created_at) AS last_comment_at,
                 (array_agg(u.author_actor_id ORDER BY u.created_at DESC, u.id DESC))[1] AS last_author_actor_id
            FROM ${unreadOn(me, sql`c.id`)}) t
       WHERE c.id IN ${followedCases(me)} AND t.unread > 0
         AND ${ctx.permissions.projectFilter("project.read", sql`c.project_id`)}
         AND ${input.unassigned ? sql`NOT EXISTS (SELECT 1 FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id WHERE a.case_id = c.id AND a.status = 'open' AND ${inMyWork(me, ctx.now)})` : sql`true`}`;
    const found = await pagedRowsBy<z.input<typeof UnreadCaseRow> & { total: number }>(
      ctx.tx,
      input,
      {
        name: contracts.listUnreadCases.name,
        direction: "desc",
        keys: [
          instantKey(sql`x.last_comment_at`),
          { ...idKey(sql`x.case_id`), cursor: { field: "case_id" } },
        ],
      },
      (p) =>
        sql`SELECT x.*${p.keys}, count(*) OVER ()::int AS total FROM (${unread}) x WHERE ${p.after} ${p.tail}`,
    );
    return { ...found, total: input.cursor === undefined ? (found.items[0]?.total ?? 0) : null };
  },
});

export const unreadOperations = [markCaseRead, markCaseUnread, listUnreadCases];
