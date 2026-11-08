import { uuidv7 } from "@ofrecord/db/ids";
import {
  atOnceNoticeKinds,
  type HeldNoticeKind,
  heldNoticeKinds,
  type NotificationMode,
} from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/collaboration";
import { sql } from "drizzle-orm";
import { preferencesChanged } from "../events.ts";
import { asSystem } from "../permissions.ts";
import { implement, type OperationContext } from "../registry/definition.ts";
import type { Scope } from "../scope.ts";
import { one, rows, type Tx } from "../session/index.ts";
import { textArray, uuidArray } from "../sql.ts";

/**
 * Notification settings (docs/api-surface.md, Notices): how a Member hears of each kind they may
 * change, as Linear and GitHub let a person choose for mentions and replies. A mention, a reply,
 * and a raised check ceiling come in the daily summary unless the Member says otherwise; a decision
 * or a comment on a case they follow reaches their inbox alone unless they choose email for it, so
 * email holds what was said to them and what asks them to act (ADR 0012).
 * Every other kind is sent at once, since it asks for work or carries an emailed link to act on,
 * and email approval must keep working (principle 5).
 */

/** What a kind comes as when the Member has not chosen. */
export const DEFAULT_MODES: Record<HeldNoticeKind, NotificationMode> = {
  mentioned: "daily",
  replied: "daily",
  decided: "off",
  commented: "off",
  checks_ceiling_raised: "daily",
  // A case newly matching a subscribed View reaches the Inbox alone unless email is chosen.
  view_matched: "off",
};

/** The hour of the Member's own day the daily summary comes at. */
export const SUMMARY_HOUR = 8;

/** The time zone a summary is timed by while no browser has reported the Member's. */
export const UNKNOWN_TIME_ZONE = "UTC";

const isHeldKind = (kind: string): kind is HeldNoticeKind =>
  (heldNoticeKinds as readonly string[]).includes(kind);

const preferenceKey = (actorId: string, kind: string) => `${actorId}:${kind}`;

/**
 * How each recipient hears of each notice of a kind they may change, by `preferenceKey`, the
 * default where they have not chosen; read as the System Actor, since a notice is recorded in the
 * session of whoever caused it and a Member's settings are their own. No read for the kinds always
 * sent at once.
 */
export async function modesOf(
  tx: Tx,
  scope: Scope,
  notices: readonly { kind: string; actorId: string }[],
): Promise<(actorId: string, kind: string) => NotificationMode> {
  const asked = notices.filter((n) => isHeldKind(n.kind));
  const stored =
    asked.length === 0
      ? []
      : await asSystem(tx, scope, (inner) =>
          rows<{ actor_id: string; kind: HeldNoticeKind; mode: NotificationMode }>(
            inner,
            sql`SELECT actor_id, kind, mode FROM notification_preferences
                 WHERE actor_id = ANY(${uuidArray([...new Set(asked.map((n) => n.actorId))])})
                   AND kind = ANY(${textArray([...new Set(asked.map((n) => n.kind))])})`,
          ),
        );
  const chosen = new Map(stored.map((p) => [preferenceKey(p.actor_id, p.kind), p.mode]));
  return (actorId, kind) => {
    if (isHeldKind(kind)) return chosen.get(preferenceKey(actorId, kind)) ?? DEFAULT_MODES[kind];
    return "immediate";
  };
}

/** The caller's settings as `get-notification-preferences` answers them. */
async function preferencesOf(ctx: OperationContext): Promise<contracts.NotificationPreferences> {
  const stored = await rows<{ kind: HeldNoticeKind; mode: NotificationMode }>(
    ctx.tx,
    sql`SELECT kind, mode FROM notification_preferences WHERE actor_id = ${ctx.actor.id}`,
  );
  const member = await one<{ time_zone: string | null; time_zone_chosen: boolean }>(
    ctx.tx,
    sql`SELECT time_zone, time_zone_chosen FROM members WHERE actor_id = ${ctx.actor.id}`,
  );
  const modes = { ...DEFAULT_MODES };
  for (const p of stored) modes[p.kind] = p.mode;
  return {
    modes,
    always_at_once: [...atOnceNoticeKinds],
    time_zone: member?.time_zone ?? null,
    time_zone_chosen: member?.time_zone_chosen ?? false,
    summary_hour: SUMMARY_HOUR,
  };
}

/** A zone as the runtime names it, so "europe/london" is stored as "Europe/London". */
const canonicalZone = (zone: string) =>
  new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;

const getNotificationPreferences = implement(contracts.getNotificationPreferences, {
  scope: "organization",
  handler: (ctx) => preferencesOf(ctx),
});

/**
 * A soft write of the caller's own: each kind named is stored as chosen, a default included, so a
 * later change of the default leaves a choice made alone; the time zone is the caller's Member's.
 */
const updateNotificationPreferences = implement(contracts.updateNotificationPreferences, {
  scope: "own",
  async handler(ctx, input) {
    const me = ctx.actor.id;
    for (const kind of heldNoticeKinds) {
      const mode = input.modes?.[kind];
      if (!mode) continue;
      await ctx.tx.execute(
        sql`INSERT INTO notification_preferences (id, organization_id, actor_id, kind, mode, created_at, created_by_actor_id)
            VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${me}, ${kind}, ${mode}, ${ctx.now}, ${me})
            ON CONFLICT (organization_id, actor_id, kind) DO UPDATE SET mode = EXCLUDED.mode`,
      );
    }
    if (input.time_zone) {
      const zone = canonicalZone(input.time_zone);
      // A caller that names a zone without saying, as one pinned to 2026-10-11 does, chose it
      // (review R2-N1); the web app always says.
      const chosen = input.time_zone_chosen ?? true;
      // Read under the row's lock, so a concurrent change is compared with what it left.
      const before = await one<{ id: string; time_zone: string | null; time_zone_chosen: boolean }>(
        ctx.tx,
        sql`SELECT id, time_zone, time_zone_chosen FROM members WHERE actor_id = ${me} FOR UPDATE`,
      );
      await ctx.tx.execute(
        // Chosen on Profile, every time shown follows it; reported by the browser, times follow the
        // device (wave 7, review S6).
        sql`UPDATE members SET time_zone = ${zone}, time_zone_chosen = ${chosen} WHERE actor_id = ${me}`,
      );
      // Told to the person's other tabs and devices only when what they show changes: a zone that
      // was or is now chosen. A device's report of an unchosen zone changes no time shown, and
      // telling it would set two unchosen devices in different zones answering each other.
      const differs = before?.time_zone !== zone || before.time_zone_chosen !== chosen;
      if (before && differs && (before.time_zone_chosen || chosen))
        ctx.emit([preferencesChanged(before.id, me)]);
    }
    return preferencesOf(ctx);
  },
});

export const preferenceOperations = [getNotificationPreferences, updateNotificationPreferences];
