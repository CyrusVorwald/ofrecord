import { uuidv7 } from "@ofrecord/db/ids";
import * as contracts from "@ofrecord/schemas/contracts/inbox";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { invalidFields } from "../errors.ts";
import { defineJobKind } from "../jobs/define.ts";
import { createNotice, mayRead, noticeKey } from "../notifications/index.ts";
import { idKey, instantKey, pagedRowsBy } from "../pagination.ts";
import { caseIn } from "../projects.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one } from "../session/index.ts";

/**
 * "Remind me" about a case (wave 7, IW-7), as Linear's issue reminder: one per case and person,
 * kept as theirs alone (`case_reminders`); at its time the job writes a `self_reminder` notice into
 * their Inbox alone, which viewing the case does not read. A soft write of their own that changes
 * no case, so an Undo puts back the time it had.
 */

/** The latest a reminder may come: a year on, as a custom snooze. */
const YEAR_MS = 366 * 24 * 3_600_000;

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * At the reminder's time, its notice in the person's Inbox, unless it was moved or removed since or
 * they can no longer read the case:
 * the row is deleted and the notice written once, by its case, person, and time. Run as the
 * System Actor, which reads and deletes every Member's reminders.
 */
export const selfReminder = defineJobKind({
  name: "self-reminder",
  failure: null,
  quiet:
    "A reminder a person set is theirs alone, as a snooze is: its failure would be one more notice to them about their own reminder.",
  payload: z.object({ actor_id: z.string(), case_id: z.string(), at: z.string() }),
  key: (p) => `self-reminder:${p.actor_id}:${p.case_id}:${p.at}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  async handler(ctx, job) {
    const { actor_id: actorId, case_id: caseId, at } = job.payload;
    const came = await one<{ project_id: string }>(
      ctx.tx,
      sql`DELETE FROM case_reminders
           WHERE actor_id = ${actorId} AND case_id = ${caseId} AND remind_at = ${at}::timestamptz
           RETURNING project_id`,
    );
    if (!came) return;
    // Someone who can no longer read the case is told nothing, now or should their access come
    // back; a case that ended still reminds, as Linear's reminder on a closed issue does (review S7).
    if (!(await mayRead(ctx.tx, caseId, actorId))) return;
    await createNotice(ctx.tx, scopeOf(ctx), {
      kind: "self_reminder",
      key: noticeKey.selfReminder(caseId, actorId, at),
      actorId,
      projectId: came.project_id,
      caseId,
      assignmentId: null,
      inboxOnly: true,
    });
  },
});

type CaseInput = { project_id: string; case_id: string };

/** The caller's reminder about the case, locked for this write; null when they have none. */
const current = (ctx: OperationContext, caseId: string) =>
  one<{ remind_at: Date }>(
    ctx.tx,
    sql`SELECT remind_at FROM case_reminders WHERE case_id = ${caseId} AND actor_id = ${ctx.actor.id} FOR UPDATE`,
  );

export const remindMe = implement(contracts.remindMe, {
  scope: "project",
  async handler(ctx, input) {
    const at = new Date(input.at);
    if (at <= ctx.now) throw invalidFields([{ path: ["at"], message: "Choose a time after now." }]);
    if (at.getTime() > ctx.now.getTime() + YEAR_MS)
      throw invalidFields([{ path: ["at"], message: "Choose a day within a year." }]);
    const found = await caseIn(ctx.tx, input);
    const was = await current(ctx, found.id);
    await ctx.tx.execute(
      sql`INSERT INTO case_reminders (id, organization_id, project_id, case_id, actor_id, remind_at, created_by_actor_id)
          VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${input.project_id}, ${found.id}, ${ctx.actor.id}, ${at}, ${ctx.actor.id})
          ON CONFLICT (case_id, actor_id) DO UPDATE SET remind_at = EXCLUDED.remind_at`,
    );
    const when = at.toISOString();
    await selfReminder.enqueueAll(
      ctx.tx,
      scopeOf(ctx),
      [{ actor_id: ctx.actor.id, case_id: found.id, at: when }],
      { runAt: () => at },
    );
    return {
      case_id: found.id,
      project_id: input.project_id,
      remind_at: when,
      previous: iso(was?.remind_at),
    };
  },
});

export const cancelReminder = implement(contracts.cancelReminder, {
  scope: "project",
  async handler(ctx, input: CaseInput) {
    const found = await caseIn(ctx.tx, input);
    const was = await one<{ remind_at: Date }>(
      ctx.tx,
      sql`DELETE FROM case_reminders WHERE case_id = ${found.id} AND actor_id = ${ctx.actor.id} RETURNING remind_at`,
    );
    return {
      case_id: found.id,
      project_id: input.project_id,
      remind_at: null,
      previous: iso(was?.remind_at),
    };
  },
});

export const listMyReminders = implement(contracts.listMyReminders, {
  scope: "handler",
  async handler(ctx, input) {
    // One reminder per case for each person, so the case names the row.
    const found = await pagedRowsBy<{ case_id: string; project_id: string; remind_at: Date }>(
      ctx.tx,
      input,
      {
        name: contracts.listMyReminders.name,
        direction: "asc",
        keys: [
          instantKey(sql`r.remind_at`),
          { ...idKey(sql`r.case_id`), cursor: { field: "case_id" } },
        ],
      },
      (p) =>
        sql`SELECT r.case_id, r.project_id, r.remind_at${p.keys} FROM case_reminders r
             WHERE r.actor_id = ${ctx.actor.id} AND r.remind_at > ${ctx.now}
               AND ${ctx.permissions.projectFilter("project.read", sql`r.project_id`)}
               AND ${p.after}
             ${p.tail}`,
    );
    return {
      next_cursor: found.next_cursor,
      items: found.items.map((r) => ({
        case_id: r.case_id,
        project_id: r.project_id,
        remind_at: new Date(r.remind_at).toISOString(),
      })),
    };
  },
});
