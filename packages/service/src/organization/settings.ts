import { uuidv7 } from "@ofrecord/db/ids";
import { DEFAULT_REMINDERS } from "@ofrecord/engine";
import type { ChecksCeiling } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/organization";
import { sql } from "drizzle-orm";
import { above, type CeilingInForce, checksCeilingInForce } from "../checks/ceiling.ts";
import { refused } from "../errors.ts";
import { reprojectOpenCases } from "../jobs/kinds/rebuild-projections.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { lockTx } from "../sql.ts";
import { record } from "./admin.ts";
import { type CalendarShown, calendarOf, calendarShown } from "./calendar.ts";
import { type RemindersShown, reminderDefaultOf, remindersShown } from "./reminders.ts";

/**
 * The Organization's settings (docs/api-surface.md, Organization): the check ceiling and the
 * working calendar.
 */
async function shown(ctx: OperationContext) {
  const organizationId = ctx.session.organizationId;
  const c: CeilingInForce = await checksCeilingInForce(ctx.tx, ctx, organizationId);
  return {
    checks_ceiling: c.organizationSetting,
    checks_ceiling_default: c.organizationDefault,
    checks_ceiling_profile: c.profile,
    checks_ceiling_in_force: c.ceiling,
    calendar: calendarShown(await calendarOf(ctx.tx, { organizationId })),
    reminders: storedReminders(await reminderDefaultOf(ctx.tx, { organizationId })),
    reminders_default: remindersShown(DEFAULT_REMINDERS),
  };
}

const storedReminders = (r: Awaited<ReturnType<typeof reminderDefaultOf>>) =>
  r ? remindersShown(r) : null;

const getOrganizationSettings = implement(contracts.getOrganizationSettings, {
  scope: "organization",
  handler: (ctx) => shown(ctx),
});

/** The one row of settings, made the first time one is set; its columns null until each is. */
const ensureRow = (ctx: OperationContext) =>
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
 * Sets the working calendar, audited when it changes (docs/process-definition.md, Deadlines). The
 * open cases are re-projected, so the deadlines it counts move and their wake-up calls with them.
 */
async function setCalendar(ctx: OperationContext, to: CalendarShown): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const days = [...new Set(to.working_days)].sort((a, b) => a - b);
  const next: CalendarShown = { ...to, working_days: days };
  const from = calendarShown(await calendarOf(ctx.tx, { organizationId }));
  if (JSON.stringify(from) === JSON.stringify(next)) return;
  await ensureRow(ctx);
  await ctx.tx.execute(
    sql`UPDATE organization_settings
           SET calendar_time_zone = ${next.time_zone},
               calendar_working_days = ${`{${days.join(",")}}`}::smallint[],
               calendar_holidays = ${next.holidays}
         WHERE organization_id = ${organizationId}`,
  );
  await record(ctx, "settings.changed", "organization", organizationId, {
    setting: "calendar",
    from,
    to: next,
  });
  await reprojectOpenCases.enqueue(ctx.tx, scopeOf(ctx), { project_ids: null });
}

/**
 * Sets the Organization's default reminders, or with null unsets them, audited when they change
 * (docs/process-definition.md, Reminders). Each Assignment keeps the cap in force when it opened.
 */
async function setReminders(ctx: OperationContext, to: RemindersShown | null): Promise<void> {
  const organizationId = ctx.session.organizationId;
  const from = storedReminders(await reminderDefaultOf(ctx.tx, { organizationId }));
  if (JSON.stringify(from) === JSON.stringify(to)) return;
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

const updateOrganizationSettings = implement(contracts.updateOrganizationSettings, {
  scope: "organization",
  async handler(ctx, input) {
    // Serializes changes, so each audit entry names the value it replaced.
    await lockTx(ctx.tx, "organization_settings", ctx.session.organizationId);
    if (input.checks_ceiling !== undefined) await setCeiling(ctx, input.checks_ceiling);
    if (input.calendar) await setCalendar(ctx, input.calendar);
    if (input.reminders !== undefined) await setReminders(ctx, input.reminders);
    return shown(ctx);
  },
});

export const settingsOperations = [getOrganizationSettings, updateOrganizationSettings];
