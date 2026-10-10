import { uuidv7 } from "@ofrecord/db/ids";
import type { UnreadCaseRow } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { type SQL, sql } from "drizzle-orm";
import type { z } from "zod";
import { inMyWork } from "../cases/eligibility.ts";
import { notFound } from "../errors.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { implement } from "../registry/definition.ts";
import { exactlyOne, one } from "../session/index.ts";

/**
 * Unread comments (docs/api-surface.md, Collaboration; DECISIONS.md, the unread model). A person
 * follows the cases they take part in (started, were asked on, or decided), commented on, or had a
 * mention or a reply notice about; opening a case follows nothing (Linear). A comment is unread to
 * them when someone else posted it after their read marker and it is not deleted; an edit is not
 * new (Slack). Each fragment reads as the session's Actor, whose own rows row-level security shows.
 */
export const followedCases = (actorId: string): SQL =>
  sql`(SELECT p.case_id FROM case_participants p WHERE p.actor_id = ${actorId}
       UNION SELECT f.case_id FROM comments f WHERE f.author_actor_id = ${actorId} AND f.case_id IS NOT NULL
       UNION SELECT n.case_id FROM notifications n WHERE n.actor_id = ${actorId} AND n.kind IN ('mentioned', 'replied'))`;

const unreadOn = (actorId: string, caseId: SQL) =>
  sql`comments u WHERE u.case_id = ${caseId} AND u.author_actor_id <> ${actorId} AND u.deleted_at IS NULL
        AND u.created_at > COALESCE((SELECT r.read_through FROM case_reads r WHERE r.case_id = ${caseId} AND r.actor_id = ${actorId}), '-infinity')`;

/** How many comments on a case the Actor has not read: 0 unless they follow it. */
export const unreadCount = (actorId: string, caseId: SQL): SQL =>
  sql`CASE WHEN ${caseId} IN ${followedCases(actorId)} THEN (SELECT count(*)::int FROM ${unreadOn(actorId, caseId)}) ELSE 0 END`;

/**
 * The caller's marker moves to the newest comment they were shown, never back and never past now,
 * so every instant comes from the server's clock and nothing posted after they looked is read. A
 * client names an instant to the millisecond, as a JavaScript Date holds it, so the marker covers
 * the whole millisecond it names.
 */
const markCaseRead = implement(contracts.markCaseRead, {
  scope: "project",
  async handler(ctx, input) {
    const found = await one<{ id: string }>(
      ctx.tx,
      sql`SELECT id FROM cases WHERE id = ${input.case_id} AND project_id = ${input.project_id}`,
    );
    if (!found) throw notFound("That case was not found.");
    const { read_through } = await exactlyOne<{ read_through: Date }>(
      ctx.tx,
      sql`INSERT INTO case_reads (id, organization_id, project_id, case_id, actor_id, read_through, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${found.id}, ${ctx.actor.id},
                  LEAST(${input.read_through}::timestamptz + interval '999 microseconds', ${ctx.now}::timestamptz), ${ctx.actor.id})
          ON CONFLICT (case_id, actor_id) DO UPDATE SET read_through = GREATEST(case_reads.read_through, EXCLUDED.read_through)
          RETURNING read_through`,
      "case read",
    );
    return { read_through: read_through.toISOString() };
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

export const unreadOperations = [markCaseRead, listUnreadCases];
