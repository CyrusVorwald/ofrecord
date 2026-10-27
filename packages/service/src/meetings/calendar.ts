import { eventsForCase, teamsJoinLink } from "@ofrecord/engine";
import {
  CALENDAR_DAYS_AHEAD,
  type CalendarEvent,
  type CalendarPort,
  isPortError,
} from "@ofrecord/ports";
import { calendarProviders } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/meetings";
import { sql } from "drizzle-orm";
import { audit } from "../audit/log.ts";
import { caseIn } from "../cases/rows.ts";
import {
  type ConnectionRow,
  endConnection,
  finishConnect,
  liveConnections,
  revokeAtProvider,
  startConnect,
} from "../connections/grants.ts";
import { grantFor, organizationTenant } from "../context/access.ts";
import { cleanError, refused } from "../errors.ts";
import { sha256Hex } from "../hash.ts";
import { runAs } from "../registry/context.ts";
import type { CallerContext } from "../registry/definition.ts";
import { implement, type OperationContext, type ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { rows } from "../session/index.ts";
import { meetingDefaults, meetingSettingsOf, settingsInForce } from "./settings.ts";

/**
 * A person's own calendar, read only and by their choice (ADR 0018, section 9; docs/api-surface.md,
 * Workspace and meetings), one purpose of the grants in connections/grants.ts: the refresh token is
 * kept sealed and read only to list the next two weeks' events for a Case,
 * read live and kept nowhere. An Organization allows it (`calendar_reading`), on in SaaS and off in
 * a boundary until an administrator turns it on.
 */
type Ctx = OperationContext;
type Provider = (typeof calendarProviders)[number];

/** Where the provider sends the browser back, on the API process. */
const calendarReturn = (publicUrl: string) =>
  new URL("/calendar/connected", new URL(publicUrl).origin).toString();

/** Whether the Organization lets people connect a calendar, as set or by the deployment's default. */
async function calendarAllowed(ctx: Ctx): Promise<boolean> {
  if (!ctx.defaults.native_meetings) return false;
  const set = await meetingSettingsOf(ctx.tx, ctx.session.organizationId);
  return settingsInForce(set, meetingDefaults(ctx.defaults, ctx.ports), []).calendar_reading;
}

/** The refusal where the Organization, or the deployment, lets no one connect a calendar. */
const calendarOff = (defaults: Ctx["defaults"]) =>
  refused({
    code: "calendar-off",
    message: defaults.native_meetings
      ? "Your organization does not let people connect a calendar."
      : "Connecting a calendar to OfRecord is paused.",
  });

const portOf = (ctx: { ports: Ctx["ports"] }, provider: string): CalendarPort | undefined =>
  ctx.ports.calendars?.[provider];

const liveCalendars = (ctx: Ctx) => liveConnections(ctx.tx, ctx.actor.id, "calendar");

const connectionShown = (ctx: Ctx, provider: Provider, row: ConnectionRow | undefined) => ({
  provider,
  available: portOf(ctx, provider) !== undefined,
  account: row?.account ?? null,
  connected_at: row ? row.created_at.toISOString() : null,
});

const listCalendarConnections = implement(contracts.listCalendarConnections, {
  scope: "organization",
  async handler(ctx) {
    const live = await liveCalendars(ctx);
    return {
      allowed: await calendarAllowed(ctx),
      items: calendarProviders
        .filter((p) => portOf(ctx, p) || live.some((c) => c.provider === p))
        .map((p) =>
          connectionShown(
            ctx,
            p,
            live.find((c) => c.provider === p),
          ),
        ),
    };
  },
});

const connectCalendar = implement(contracts.connectCalendar, {
  scope: "organization",
  async handler(ctx, input) {
    if (!(await calendarAllowed(ctx))) throw calendarOff(ctx.defaults);
    const port = portOf(ctx, input.provider);
    if (!port)
      throw refused({
        code: "calendar-unavailable",
        message: "This deployment cannot connect that calendar.",
      });
    return {
      authorize_url: await startConnect(ctx, {
        purpose: "calendar",
        signIn: port,
        redirectUri: calendarReturn(ctx.publicUrl),
        tenant: await organizationTenant(ctx, input.provider),
      }),
    };
  },
});

/**
 * The provider's return: the refresh token kept sealed, replacing any live one for the same
 * provider (connections/grants.ts). Answers the provider connected.
 */
export async function finishCalendar(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { code: string; state: string },
): Promise<Provider> {
  const { provider } = await finishConnect(deps, caller, input, {
    purpose: "calendar",
    signInOf: (state) => portOf(deps, state.provider),
    redirectUri: calendarReturn(deps.publicUrl),
    audit: "calendar.connected",
    tenantOf: organizationTenant,
  });
  return provider as Provider;
}

const disconnectCalendar = implement(contracts.disconnectCalendar, {
  scope: "organization",
  prepare: (deps, caller, input) =>
    revokeAtProvider(deps, caller, "calendar", portOf(deps, input.provider), "disconnect-calendar"),
  async handler(ctx, input) {
    const live = (await liveCalendars(ctx)).find((c) => c.provider === input.provider);
    if (live) {
      await endConnection(ctx.tx, live.id, ctx.now);
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "calendar.disconnected",
        actorId: ctx.actor.id,
        channel: ctx.channel,
        detail: { provider: input.provider },
      });
    }
    return connectionShown(ctx, input.provider, undefined);
  },
});

// ---------------------------------------------------------------------------------------------
// list-calendar-events

type Read = { provider: Provider } & (
  | { events: CalendarEvent[]; kept(ctx: Ctx): Promise<void> }
  | { unreachable: true; ended?(ctx: Ctx): Promise<void> }
);

/**
 * One connected calendar's events, read before any transaction opens (service E-8), through the
 * grant every connected app reads with (`grantFor`): a grant whose seal no longer opens is ended,
 * a refused grant (`access_revoked`) is ended in the handler's transaction, any other answer from
 * the provider is logged and said unreachable, and anything else is a fault (service E-11).
 */
async function readCalendar(
  deps: ServiceDeps,
  caller: CallerContext,
  provider: Provider,
  from: Date,
  to: Date,
): Promise<Read> {
  const port = portOf(deps, provider);
  const g = port && (await grantFor(deps, caller, provider, LIST_EVENTS, "calendar"));
  if (!(port && g)) return { provider, unreachable: true };
  try {
    return { provider, events: await port.events({ grant: g.grant, from, to }), kept: g.kept };
  } catch (error) {
    if (!isPortError(error)) throw error;
    if (isPortError(error, "access_revoked"))
      return { provider, unreachable: true, ended: g.ended };
    console.warn("A calendar could not be read.", cleanError(error));
    return { provider, unreachable: true };
  }
}

/** The case's number, its Record's name, and its linked Teams meetings by their join link's hash. */
async function caseNames(ctx: Ctx, input: { project_id: string; case_id: string }) {
  const found = await caseIn(ctx.tx, input);
  const linked = await rows<{ id: string; hash: string }>(
    ctx.tx,
    sql`SELECT m.id, m.platform_meeting->>'join_url_sha256' AS hash
          FROM meetings m JOIN meeting_cases mc ON mc.meeting_id = m.id
         WHERE mc.case_id = ${input.case_id} AND m.source = 'teams' AND m.archived_at IS NULL`,
  );
  return { found, byHash: new Map(linked.map((l) => [l.hash, l.id])) };
}

const LIST_EVENTS = "list-calendar-events";

/** What list-calendar-events reads before its transaction: the Case's names and each calendar. */
async function readCalendars(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { project_id: string; case_id: string },
) {
  const { allowed, names, providers } = await runAs(deps, caller, LIST_EVENTS, async (ctx) => {
    const allowed = await calendarAllowed(ctx);
    return {
      allowed,
      names: allowed ? await caseNames(ctx, input) : null,
      providers: allowed ? (await liveCalendars(ctx)).map((c) => c.provider as Provider) : [],
    };
  });
  if (!(allowed && names)) throw calendarOff(deps.defaults);
  const from = deps.clock.now();
  const to = new Date(from.getTime() + CALENDAR_DAYS_AHEAD * 86_400_000);
  // Each calendar at once, none inside a transaction.
  const reads = await Promise.all(providers.map((p) => readCalendar(deps, caller, p, from, to)));
  return { ...names, reads };
}

const listCalendarEvents = implement(contracts.listCalendarEvents, {
  scope: "project",
  prepare: readCalendars,
  async handler(ctx, input, prepared) {
    await caseIn(ctx.tx, input);
    const { found, byHash, reads } = prepared as Awaited<ReturnType<typeof readCalendars>>;
    for (const r of reads) await ("events" in r ? r.kept(ctx) : r.ended?.(ctx));
    const events = reads.flatMap((r) =>
      "events" in r
        ? r.events.map((e) => {
            const link = e.joinUrl ? teamsJoinLink(e.joinUrl) : null;
            const canonical = link && "joinUrl" in link ? link.joinUrl : null;
            const meetingId = canonical ? (byHash.get(sha256Hex(canonical)) ?? null) : null;
            return { ...e, provider: r.provider, canonical, meetingId };
          })
        : [],
    );
    const ranked = eventsForCase(events, {
      number: found.number,
      recordName: found.title,
      linkedJoinUrls: events
        .filter((e) => e.meetingId && e.canonical)
        .map((e) => e.canonical as string),
    });
    return {
      items: ranked.map((e) => ({
        provider: e.provider,
        id: e.id,
        title: e.title,
        starts_at: e.startsAt,
        ends_at: e.endsAt,
        join_url: e.joinUrl,
        teams: e.canonical !== null,
        match: e.match,
        meeting_id: e.meetingId,
      })),
      unreachable: reads.filter((r) => "unreachable" in r).map((r) => r.provider),
    };
  },
});

export const calendarOperations = [
  listCalendarConnections,
  connectCalendar,
  disconnectCalendar,
  listCalendarEvents,
];
