import { uuidv7 } from "@ofrecord/db/ids";
import { canonical, DEFAULT_REMINDERS } from "@ofrecord/engine";
import type { ChecksCeiling, HomeView } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { defaultCalendar } from "@ofrecord/schemas/working-calendar";
import { sql } from "drizzle-orm";
import { type AssistantSetting, assistantSetting } from "../assistant/enabled.ts";
import { recountOnCalendar } from "../cases/deadline-sync.ts";
import { organizationNames } from "../cases/load-state.ts";
import { above, type CeilingInForce, checksCeilingInForce } from "../checks/ceiling.ts";
import { caseMailboxOf, mailboxReader, scheduleCaseMailbox } from "../context/mailbox.ts";
import { invalid, refused } from "../errors.ts";
import { pauseWhereCaptureOff } from "../meetings/operations.ts";
import {
  type MeetingSettingsSet,
  meetingDefaults,
  meetingSettingsOf,
} from "../meetings/settings.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { dateArray, jsonb, lockTx, smallintArray } from "../sql.ts";
import { record } from "./admin.ts";
import { type CalendarShown, calendarJson, calendarOf, calendarShown } from "./calendar.ts";
import { defaultHomeView, setDefaultHomeView } from "./home.ts";
import { type RemindersShown, reminderDefaultOf, remindersShown } from "./reminders.ts";

/**
 * The Organization's settings (docs/api-surface.md, Organization): the check ceiling and the
 * working calendar.
 */
export async function shown(ctx: OperationContext) {
  const organizationId = ctx.session.organizationId;
  const c: CeilingInForce = await checksCeilingInForce(ctx.tx, ctx, organizationId);
  return {
    checks_ceiling: c.organizationSetting,
    checks_ceiling_default: c.organizationDefault,
    checks_ceiling_profile: c.profile,
    checks_ceiling_in_force: c.ceiling,
    // Every organization is made with one (owner, 22 October); UTC's weekdays only if a row lacks it.
    calendar: calendarShown(await calendarOf(ctx.tx, { organizationId })) ?? defaultCalendar("UTC"),
    reminders: storedReminders(await reminderDefaultOf(ctx.tx, { organizationId })),
    reminders_default: remindersShown(DEFAULT_REMINDERS),
    // Whether it is a government body is set at setup, not a setting it changes or is shown.
    meetings: await meetingSettingsOf(ctx.tx, organizationId).then(
      ({ government_entity: _, ...set }) => set,
    ),
    meetings_default: meetingDefaults(ctx.defaults, ctx.ports),
    ...assistantShown(await assistantSetting(ctx.tx, ctx, organizationId)),
    case_mailbox: await caseMailboxOf(ctx.tx),
    case_mailbox_available: mailboxReader(ctx.ports) !== undefined,
    default_home_view: await defaultHomeView(ctx),
  };
}

/** Sets the Case mailbox, or with null removes it, audited when it changes. */
async function setCaseMailbox(ctx: OperationContext, to: string | null): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const from = await caseMailboxOf(ctx.tx);
  if (from === to) return;
  await ensureRow(ctx);
  await ctx.tx.execute(
    sql`UPDATE organization_settings SET case_mailbox = ${to} WHERE organization_id = ${organizationId}`,
  );
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "case_mailbox",
    from,
    to,
  });
  // Reading it starts now; it goes on while one is set.
  if (to) await scheduleCaseMailbox(ctx.tx, scopeOf(ctx));
}

const assistantShown = (a: AssistantSetting) => ({
  assistant_enabled: a.setting,
  assistant_enabled_default: a.default,
  assistant_available: a.available,
  assistant_in_force: a.in_force,
});

/** Turns the assistant on or off, or with null unsets the choice, audited when it changes. */
async function setAssistant(ctx: OperationContext, to: boolean | null): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const from = (await assistantSetting(ctx.tx, ctx, organizationId)).setting;
  if (from === to) return;
  await ensureRow(ctx);
  await ctx.tx.execute(
    sql`UPDATE organization_settings SET assistant_enabled = ${to} WHERE organization_id = ${organizationId}`,
  );
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "assistant_enabled",
    from,
    to,
  });
}

/** A home view with its project's or view's name, as the audit log says it (review S6). */
async function homeNamed(ctx: OperationContext, view: HomeView | null) {
  if (!view?.id) return view;
  const found = await one<{ name: string }>(
    ctx.tx,
    view.kind === "project"
      ? sql`SELECT name FROM projects WHERE id = ${view.id}`
      : sql`SELECT name FROM views WHERE id = ${view.id}`,
  );
  return { ...view, ...(found ? { name: found.name } : {}) };
}

/** Whether a setting's value is unchanged, whatever order its keys were read in (quality H-2). */
const same = (a: unknown, b: unknown) => canonical(a ?? null) === canonical(b ?? null);

/** Sets the default home view, or with null unsets it, audited when it changes (wave 7, OWN-1). */
async function setHome(ctx: OperationContext, to: HomeView | null): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const from = await defaultHomeView(ctx);
  if (same(from, to)) return;
  await ensureRow(ctx);
  await setDefaultHomeView(ctx, to);
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "default_home_view",
    from: await homeNamed(ctx, from),
    to: await homeNamed(ctx, to),
  });
}

const storedReminders = (r: Awaited<ReturnType<typeof reminderDefaultOf>>) =>
  r ? remindersShown(r) : null;

const getOrganizationSettings = implement(contracts.getOrganizationSettings, {
  scope: "organization",
  handler: (ctx) => shown(ctx),
});

/** The one row of settings, made the first time one is set; its columns null until each is. */
export const ensureRow = (ctx: OperationContext) =>
  ctx.tx.execute(
    sql`INSERT INTO organization_settings (id, organization_id, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${ctx.actor.id})
        ON CONFLICT (organization_id) DO NOTHING`,
  );

/** Sets the check ceiling, never above the profile's, audited when it changes. */
async function setCeiling(ctx: OperationContext, to: ChecksCeiling | null): Promise<void> {
  const profile = ctx.defaults.checks_ceiling;
  if (to !== null && above(to, profile)) {
    throw refused({
      code: "checks-ceiling-above-profile",
      message: `This deployment allows check settings up to ${profile}.`,
    });
  }
  const organizationId = ctx.session.organizationId;
  const from = (await checksCeilingInForce(ctx.tx, ctx, organizationId)).organizationSetting;
  if (from === to) return;
  await ensureRow(ctx);
  await ctx.tx.execute(
    sql`UPDATE organization_settings SET checks_ceiling = ${to} WHERE organization_id = ${organizationId}`,
  );
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "checks_ceiling",
    from,
    to,
  });
}

/**
 * Sets the parts of the working calendar given, the others kept (review S4), audited when it
 * changes (docs/process-definition.md, Deadlines), under the settings row's lock, so two changes
 * of different parts both stand. It reaches the cases started from then on; open cases keep
 * theirs until `recompute-deadlines`.
 */
async function setCalendar(
  ctx: OperationContext,
  change: { [K in keyof CalendarShown]?: CalendarShown[K] | undefined },
): Promise<void> {
  const organizationId = ctx.session.organizationId;
  await ensureRow(ctx);
  await ctx.tx.execute(
    sql`SELECT 1 FROM organization_settings WHERE organization_id = ${organizationId} FOR UPDATE`,
  );
  // The row exists now, its calendar its own or the columns' defaults.
  const from = calendarShown(await calendarOf(ctx.tx, { organizationId })) ?? {
    time_zone: "UTC",
    working_days: [1, 2, 3, 4, 5],
    holidays: "none",
    closed_days: [],
  };
  const given = Object.entries(change).filter(([, v]) => v !== undefined);
  const to: CalendarShown = { ...from, ...(Object.fromEntries(given) as Partial<CalendarShown>) };
  const days = [...new Set(to.working_days)].sort((a, b) => a - b);
  const closed = [...new Set(to.closed_days)].sort();
  const next: CalendarShown = { ...to, working_days: days, closed_days: closed };
  if (same(from, next)) return;
  await ctx.tx.execute(
    sql`UPDATE organization_settings
           SET calendar_time_zone = ${next.time_zone},
               calendar_working_days = ${smallintArray(days)},
               calendar_holidays = ${next.holidays},
               calendar_closed_days = ${dateArray(closed)}
         WHERE organization_id = ${organizationId}`,
  );
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "calendar",
    from,
    to: next,
  });
}

/**
 * Sets the Organization's default reminders, or with null unsets them, audited when they change
 * (docs/process-definition.md, Reminders). Each Assignment keeps the cap in force when it opened.
 */
async function setReminders(ctx: OperationContext, to: RemindersShown | null): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const from = storedReminders(await reminderDefaultOf(ctx.tx, { organizationId }));
  if (same(from, to)) return;
  await ensureRow(ctx);
  await ctx.tx.execute(
    sql`UPDATE organization_settings
           SET reminder_first_after_days = ${to?.first_after_days ?? null},
               reminder_every_days = ${to?.every_days ?? null},
               reminder_warn_before_days = ${to?.warn_before_days ?? null},
               reminder_max = ${to?.max ?? null}
         WHERE organization_id = ${organizationId}`,
  );
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "reminders",
    from,
    to,
  });
}

/** Each meeting setting's column (wave 6; ADR 0018, section 6). */
const meetingColumns = {
  capture: "meeting_capture",
  ai: "meeting_ai",
  capture_rules: "meeting_capture_rules",
  notice_text: "meeting_notice_text",
  acknowledgement: "meeting_acknowledgement",
  calendar_reading: "calendar_reading",
} as const;

/**
 * Sets each meeting setting given, null unsetting it, each change audited with what it replaced,
 * so the record shows uniform good-faith operation of capture (ADR 0018, section 6).
 */
async function setMeetings(
  ctx: OperationContext,
  to: { [K in keyof typeof meetingColumns]?: MeetingSettingsSet[K] | undefined },
): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const from = await meetingSettingsOf(ctx.tx, organizationId);
  for (const key of Object.keys(meetingColumns) as (keyof typeof meetingColumns)[]) {
    const value = to[key];
    if (value === undefined || same(value, from[key])) continue;
    await ensureRow(ctx);
    const column = sql.raw(meetingColumns[key]);
    const stored = key === "capture_rules" && value !== null ? jsonb(value) : value;
    await ctx.tx.execute(
      sql`UPDATE organization_settings SET ${column} = ${stored} WHERE organization_id = ${organizationId}`,
    );
    await record(ctx, "settings.changed", "organization", organizationId, {
      setting: meetingColumns[key],
      from: from[key],
      to: value,
    });
  }
}

const updateOrganizationSettings = implement(contracts.updateOrganizationSettings, {
  scope: "organization",
  async handler(ctx, input) {
    // Serializes changes, so each audit entry names the value it replaced.
    await lockTx(ctx.tx, "organization_settings", ctx.session.organizationId);
    if (input.checks_ceiling !== undefined) await setCeiling(ctx, input.checks_ceiling);
    if (input.calendar === null)
      throw invalid("An organization always has a working calendar. Change its parts instead.", [
        {
          path: ["calendar"],
          message: "An organization always has a working calendar. Change its parts instead.",
        },
      ]);
    if (input.calendar) await setCalendar(ctx, input.calendar);
    if (input.reminders !== undefined) await setReminders(ctx, input.reminders);
    if (input.meetings) {
      await setMeetings(ctx, input.meetings);
      // A capture the new settings no longer allow stops now, not at its next start (SA-6).
      if (input.meetings.capture !== undefined) await pauseWhereCaptureOff(ctx);
    }
    if (input.assistant_enabled !== undefined) await setAssistant(ctx, input.assistant_enabled);
    if (input.case_mailbox !== undefined) await setCaseMailbox(ctx, input.case_mailbox);
    if (input.default_home_view !== undefined) await setHome(ctx, input.default_home_view);
    return shown(ctx);
  },
});

/**
 * Moves every open case onto the Organization's working calendar and counts its open deadlines
 * again (docs/process-definition.md, Deadlines), as the System, which reads every case: each case
 * moved gains a history entry with the calendar before and after and the deadlines that moved, and
 * the audit log records who asked, with how many cases and deadlines moved. A calendar change
 * alone reaches only cases started after it, so no deadline moves unless an administrator asks.
 */
const recomputeDeadlines = implement(contracts.recomputeDeadlines, {
  scope: "organization",
  async handler(ctx, input) {
    const organizationId = ctx.session.organizationId;
    const dryRun = input.dry_run === true;
    const { cases, moved } = await asSystem(ctx.tx, ctx.session, async (tx, system) => {
      const calendar = (await calendarOf(tx, { organizationId })) ?? null;
      const open = await rows<{ id: string }>(
        tx,
        sql`SELECT id FROM cases
             WHERE organization_id = ${organizationId} AND final_state IS NULL
               AND calendar IS DISTINCT FROM ${calendarJson(organizationId)}
             ORDER BY id`,
      );
      const as: OperationContext = {
        ...ctx,
        tx,
        actor: { id: system.id, kind: "system", displayName: system.displayName },
        channel: "system",
      };
      if (open.length === 0) return { cases: 0, moved: 0 };
      // Read once for every Case, not once per Case (runtime R2-13).
      const names = await organizationNames(tx);
      let count = 0;
      for (const c of open) count += await recountOnCalendar(as, c.id, calendar, { dryRun, names });
      return { cases: open.length, moved: count };
    });
    // A preview counts what would move and changes and records nothing.
    if (dryRun) return { cases, moved };
    await record(ctx, "deadlines.recomputed", "organization", organizationId, { cases, moved });
    return { cases, moved };
  },
});

export const settingsOperations = [
  getOrganizationSettings,
  updateOrganizationSettings,
  recomputeDeadlines,
];
