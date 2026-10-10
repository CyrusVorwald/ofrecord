import { uuidv7 } from "@ofrecord/db/ids";
import type { snoozedFilters } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/assignments";
import { type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { invalidFields, notFound } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";
import { inMyWork, uuid } from "./eligibility.ts";

/**
 * Snoozes (docs/api-surface.md, Assignments and Decisions; docs/data-model.md, Collaboration): a
 * Member hides an open Assignment of their My work until a time, as Linear's and Superhuman's
 * snooze hide a row of an inbox. A soft write of the Member's own, which changes no Case. Nothing
 * is silently overdue (principle 2): a snooze never outlasts the deadline, and an Assignment that
 * falls overdue shows again whatever the snooze says.
 */

/**
 * Until when the Actor snoozed open Assignment `a` of Requirement `cr`, while that hides it from
 * their My work at `now`: the snooze stands, its time is to come, and the Assignment is not overdue
 * (the `overdue` filter's rule); else null.
 */
export const snoozedUntil = (actorId: string, now: Date): SQL =>
  sql`(SELECT s.snoozed_until_at FROM assignment_snoozes s
        WHERE s.assignment_id = a.id AND s.actor_id = ${uuid(actorId)} AND s.cleared_at IS NULL
          AND s.snoozed_until_at > ${now} AND NOT (cr.due_at IS NOT NULL AND cr.due_at < ${now}))`;

/** Which snoozed rows a list keeps: by default, `mine` leaves them out and other lists keep them. */
export function snoozedFilter(
  input: { mine?: boolean | undefined; snoozed?: (typeof snoozedFilters)[number] | undefined },
  until: SQL,
): SQL {
  const filter = input.snoozed ?? (input.mine ? "exclude" : "include");
  if (filter === "exclude") return sql`${until} IS NULL`;
  return filter === "only" ? sql`${until} IS NOT NULL` : sql`true`;
}

type Target = { id: string; project_id: string; case_id: string; due_at: Date | null };

/**
 * The event that reads the Member's lists again: their own, since no one else's changes. Its
 * payload names the Member, the only one who reads it (ADR 0011), as the snooze row is theirs alone.
 */
const announce = (
  ctx: OperationContext,
  row: Pick<Target, "id" | "project_id" | "case_id">,
  actorId: string,
) =>
  ctx.emit([
    {
      type: "assignment.snoozed",
      subjectId: row.id,
      projectId: row.project_id,
      caseId: row.case_id,
      payload: { assignment_id: row.id, actor_id: actorId },
    },
  ]);

/**
 * At the time a snooze ends, an event so the Member's open tabs read My work again and the row
 * shows; one snoozed again, unsnoozed, or closed since has nothing to say. A failure is not raised:
 * the row shows on the next read all the same.
 */
export const resurfaceSnooze = defineJobKind({
  name: "resurface-snooze",
  payload: z.object({ assignment_id: z.string(), actor_id: z.string(), until: z.string() }),
  key: (p) => `resurface-snooze:${p.assignment_id}:${p.actor_id}:${p.until}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const { assignment_id: id, actor_id: actorId, until } = job.payload;
    const found = await one<Target>(
      ctx.tx,
      sql`SELECT a.id, a.project_id, a.case_id FROM assignment_snoozes s JOIN assignments a ON a.id = s.assignment_id
           WHERE s.assignment_id = ${id} AND s.actor_id = ${actorId} AND s.cleared_at IS NULL
             AND s.snoozed_until_at = ${until}::timestamptz AND a.status = 'open'`,
    );
    if (found) announce(ctx, found, actorId);
  },
});

/** The time asked, or the deadline when it is sooner; refuses a time gone or a row already overdue. */
function snoozeTime(ctx: OperationContext, row: Target, asked: string) {
  const until = new Date(asked);
  const problem = (message: string) => invalidFields([{ path: ["until"], message }]);
  if (row.due_at && row.due_at < ctx.now)
    throw problem("This is overdue, so it stays in your work.");
  if (until <= ctx.now) throw problem("Choose a time after now.");
  const atDeadline = row.due_at !== null && until > row.due_at;
  return { at: atDeadline && row.due_at ? row.due_at : until, atDeadline };
}

const snoozeAssignment = implement(contracts.snoozeAssignment, {
  scope: "handler",
  async handler(ctx, input) {
    const me = ctx.actor.id;
    // Only an open row of the caller's own My work, by the predicate its list reads.
    const row = await one<Target>(
      ctx.tx,
      sql`SELECT a.id, a.project_id, a.case_id, cr.due_at FROM assignments a
            JOIN case_requirements cr ON cr.id = a.case_requirement_id JOIN cases c ON c.id = a.case_id
           WHERE a.id = ${input.assignment_id} AND a.status = 'open'
             AND ${ctx.permissions.projectFilter("project.read", sql`a.project_id`)}
             AND ${inMyWork(me, ctx.now)}`,
    );
    if (!row) throw notFound("That assignment is not waiting on you.");
    const { at, atDeadline } = snoozeTime(ctx, row, input.until);
    await ctx.tx.execute(
      sql`INSERT INTO assignment_snoozes (id, organization_id, project_id, case_id, assignment_id, actor_id, snoozed_until_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${row.project_id}, ${row.case_id}, ${row.id}, ${me}, ${at}, ${me})
          ON CONFLICT (assignment_id, actor_id) DO UPDATE SET snoozed_until_at = EXCLUDED.snoozed_until_at, cleared_at = NULL`,
    );
    await resurfaceSnooze.enqueue(
      ctx.tx,
      scopeOf(ctx),
      { assignment_id: row.id, actor_id: me, until: at.toISOString() },
      { runAt: at },
    );
    announce(ctx, row, me);
    return { assignment_id: row.id, snoozed_until: at.toISOString(), at_deadline: atDeadline };
  },
});

const unsnoozeAssignment = implement(contracts.unsnoozeAssignment, {
  scope: "handler",
  async handler(ctx, input) {
    const row = await one<Target>(
      ctx.tx,
      sql`SELECT a.id, a.project_id, a.case_id FROM assignments a
           WHERE a.id = ${input.assignment_id} AND ${ctx.permissions.projectFilter("project.read", sql`a.project_id`)}`,
    );
    if (!row) throw notFound("That assignment was not found.");
    const cleared = await ctx.tx.execute(
      sql`UPDATE assignment_snoozes SET cleared_at = ${ctx.now}
           WHERE assignment_id = ${row.id} AND actor_id = ${ctx.actor.id}
             AND cleared_at IS NULL AND snoozed_until_at > ${ctx.now}`,
    );
    if (cleared.rowCount) announce(ctx, row, ctx.actor.id);
    return { assignment_id: row.id, snoozed_until: null, at_deadline: false };
  },
});

export const snoozeOperations = [snoozeAssignment, unsnoozeAssignment];
