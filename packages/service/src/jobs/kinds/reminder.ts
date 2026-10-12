import { type CaseState, evaluate, type Reminder, reminderTimes } from "@ofrecord/engine";
import type { Evaluation } from "@ofrecord/schemas";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { loadRequirementSpec } from "../../cases/catalog.ts";
import { loadCase } from "../../cases/load-state.ts";
import type { OutboundEvent } from "../../events.ts";
import { noticeReminder } from "../../notifications/index.ts";
import {
  type RemindersInForce,
  reminderDefaultOf,
  remindersInForce,
} from "../../organization/reminders.ts";
import type { OperationContext } from "../../registry/definition.ts";
import { type Scope, scopeOf } from "../../scope.ts";
import { one, type Tx } from "../../session/index.ts";
import { defineJobKind } from "../define.ts";

interface AssignmentRow {
  status: string;
  created_at: Date;
  reminders_sent: number;
  reminders_max: number;
  assignee_actor_id: string | null;
  requirement_id: string;
}

/** The case event that records one reminder sent (docs/api-surface.md, Events). */
const remindedEvent = (
  projectId: string,
  row: AssignmentRow,
  r: {
    caseId: string;
    assignmentId: string;
    count: number;
    sent: Reminder;
    dueAt?: Date | undefined;
    at: Date;
  },
): OutboundEvent => ({
  type: "assignment.reminded",
  subjectId: r.assignmentId,
  projectId,
  caseId: r.caseId,
  // At the clock's instant, so a read as of an instant counts the reminders sent by then.
  at: r.at,
  payload: {
    case_id: r.caseId,
    requirement_id: row.requirement_id,
    assignment_id: r.assignmentId,
    number: r.count,
    max: row.reminders_max,
    warning: r.sent.warning,
    due_at: r.dueAt?.toISOString() ?? null,
  },
});

/** A Requirement still waiting on its people, which a reminder may speak of: not blocked, not overdue. */
const waiting = (r: Evaluation["requirements"][number] | undefined) =>
  r !== undefined && (r.status === "open" || r.status === "needs_reconfirmation") && !r.overdue;

/**
 * An Assignment's reminders in force (docs/process-definition.md, Reminders), counted from when it
 * opened, in the Organization's calendar, under the cap it opened with.
 */
const scheduleOf = (
  state: Pick<CaseState, "calendar">,
  opened: { openedAt: Date; dueAt?: Date | undefined },
  reminders: RemindersInForce,
): Reminder[] => reminderTimes(opened, reminders, state.calendar);

/**
 * The reminder job (docs/process-definition.md, Reminders): the `number`th reminder in one open
 * Assignment's schedule, read against the evaluation when it fires. It sends nothing once the Assignment has
 * closed, its Requirement no longer waits or is overdue (the overdue notice and the escalation
 * take over), or the cap is reached; a reminder whose time a moved deadline changed waits for its
 * new time. One that runs late, as after a pause, sends the latest reminder due and skips the
 * ones it missed, so a person is never sent several at once. Each reminder sent is told to the people it asks, counted on the Assignment, and
 * recorded as the case event `assignment.reminded`. It never decides anything.
 */
export const reminder = defineJobKind({
  name: "reminder",
  payload: z.object({
    case_id: z.string(),
    assignment_id: z.string(),
    number: z.int().min(1),
    at: z.string(),
  }),
  key: (p) => `reminder:${p.assignment_id}:${p.number}:${p.at}`,
  maxAttempts: 3,
  leaseSeconds: 60,
  async failure(ctx, job) {
    const found = await one<{ case_requirement_id: string }>(
      ctx.tx,
      sql`SELECT case_requirement_id FROM assignments WHERE id = ${job.payload.assignment_id}`,
    );
    const spec = found && (await loadRequirementSpec(ctx.tx, found.case_requirement_id));
    const name = spec?.name ?? "a requirement";
    return {
      title: `Reminders failed: ${name}`,
      what: `send the reminders for ${name}`,
      caseId: job.payload.case_id,
    };
  },
  async handler(ctx, job) {
    const { case_id: caseId, assignment_id: assignmentId, number } = job.payload;
    const row = await one<AssignmentRow>(
      ctx.tx,
      sql`SELECT a.status, a.created_at, a.reminders_sent, a.reminders_max, a.assignee_actor_id, cr.requirement_id
            FROM assignments a JOIN case_requirements cr ON cr.id = a.case_requirement_id
           WHERE a.id = ${assignmentId} FOR UPDATE OF a`,
    );
    if (row?.status !== "open" || row.reminders_sent >= row.reminders_max) return;
    const loaded = await loadCase(ctx, { caseId });
    const requirement = evaluate(loaded.state, ctx.now).requirements.find(
      (r) => r.id === row.requirement_id,
    );
    if (loaded.row.final_state || !requirement || !waiting(requirement)) return;
    const reminders = {
      ...remindersInForce(
        loaded.state.definition,
        await reminderDefaultOf(ctx.tx, { projectId: loaded.projectId }),
      ),
      max: row.reminders_max,
    };
    const dueAt = requirement.dueAt ? new Date(requirement.dueAt) : undefined;
    const schedule = scheduleOf(loaded.state, { openedAt: row.created_at, dueAt }, reminders);
    const scope = scopeOf(ctx);
    const next = schedule[number - 1];
    if (!next) return;
    if (next.at > ctx.now) {
      await enqueueReminder(ctx.tx, scope, { caseId, assignmentId, number, at: next.at });
      return;
    }
    // A job that runs late sends the latest reminder due, once, and skips those it missed.
    const late = schedule.findLastIndex((r) => r.at <= ctx.now);
    const sent = schedule[late] as Reminder;
    const count = row.reminders_sent + 1;
    await noticeReminder(ctx, {
      loaded,
      requirement,
      assignment: { id: assignmentId, assignee_actor_id: row.assignee_actor_id },
      number: count,
      max: row.reminders_max,
      warning: sent.warning,
    });
    await ctx.tx.execute(
      sql`UPDATE assignments SET reminders_sent = ${count} WHERE id = ${assignmentId}`,
    );
    ctx.emit([
      remindedEvent(loaded.projectId, row, {
        caseId,
        assignmentId,
        count,
        sent,
        dueAt,
        at: ctx.now,
      }),
    ]);
    const after = schedule[late + 1];
    if (after)
      await enqueueReminder(ctx.tx, scope, {
        caseId,
        assignmentId,
        number: late + 2,
        at: after.at,
      });
  },
});

const enqueueReminder = (
  tx: Tx,
  scope: Scope,
  r: { caseId: string; assignmentId: string; number: number; at: Date },
) =>
  reminder.enqueueAll(
    tx,
    scope,
    [
      {
        case_id: r.caseId,
        assignment_id: r.assignmentId,
        number: r.number,
        at: r.at.toISOString(),
      },
    ],
    { runAt: (p) => new Date(p.at) },
  );

/**
 * Plans the reminders of the Assignments a command or a repair opened: each keeps the cap in force
 * now, and its first reminder is queued for its time. One that opens with no reminder to send, a
 * deadline too near or a cap of 0, queues nothing.
 */
export async function scheduleReminders(
  ctx: Pick<OperationContext, "tx">,
  scope: Scope,
  input: {
    caseId: string;
    projectId: string;
    state: CaseState;
    evaluation: Evaluation;
    opened: { id: string; requirementId: string }[];
  },
): Promise<void> {
  if (input.opened.length === 0) return;
  const reminders = remindersInForce(
    input.state.definition,
    await reminderDefaultOf(ctx.tx, { projectId: input.projectId }),
  );
  for (const a of input.opened) {
    const requirement = input.evaluation.requirements.find((r) => r.id === a.requirementId);
    const dueAt = requirement?.dueAt ? new Date(requirement.dueAt) : undefined;
    const [first] = scheduleOf(input.state, { openedAt: scope.now, dueAt }, reminders);
    await ctx.tx.execute(
      sql`UPDATE assignments SET reminders_max = ${reminders.max} WHERE id = ${a.id}`,
    );
    if (first)
      await enqueueReminder(ctx.tx, scope, {
        caseId: input.caseId,
        assignmentId: a.id,
        number: 1,
        at: first.at,
      });
  }
}
