import { createHash, randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import { eventsForCase, teamsJoinLink } from "@ofrecord/engine";
import {
  CALENDAR_DAYS_AHEAD,
  type CalendarEvent,
  type CalendarPort,
  isPortError,
  type KmsPort,
} from "@ofrecord/ports";
import { calendarProviders } from "@ofrecord/schemas";
import * as contracts from "@ofrecord/schemas/contracts/meetings";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "../audit/log.ts";
import { invalid, refused } from "../errors.ts";
import { runInContext } from "../registry/context.ts";
import type { CallerContext } from "../registry/definition.ts";
import { implement, type OperationContext, type ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows } from "../session/index.ts";
import { textArray } from "../sql.ts";
import { requireCase } from "./operations.ts";
import { meetingDefaults, meetingSettingsOf, settingsInForce } from "./settings.ts";

/**
 * A person's own calendar, read only and by their choice (ADR 0018, section 9; docs/api-surface.md,
 * Workspace and meetings): connecting signs them in to the provider with the authorization code
 * flow and PKCE, the state and verifier sealed through the KMS port and good for ten minutes, once;
 * the refresh token is kept sealed and read only to list the next two weeks' events for a Case,
 * read live and kept nowhere. An Organization allows it (`calendar_reading`), on in SaaS and off in
 * a boundary until an administrator turns it on.
 */
type Ctx = OperationContext;
type Provider = (typeof calendarProviders)[number];

const STATE_MINUTES = 10;
const STATE_PURPOSE = { purpose: "calendar-connect" };
const tokenContext = (actorId: string, provider: string) => ({
  purpose: "calendar-token",
  actor_id: actorId,
  provider,
});

/** Where the provider sends the browser back, on the API process. */
const calendarReturn = (publicUrl: string) =>
  new URL("/calendar/connected", new URL(publicUrl).origin).toString();

const ConnectState = z.object({
  organization_id: z.string(),
  actor_id: z.string(),
  provider: z.enum(calendarProviders),
  verifier: z.string(),
  nonce: z.string(),
  expires_at: z.number(),
});
type ConnectState = z.infer<typeof ConnectState>;

const seal = async (kms: KmsPort, value: unknown, context: Record<string, string>) =>
  Buffer.from(
    await kms.encrypt({ plaintext: new TextEncoder().encode(JSON.stringify(value)), context }),
  ).toString("base64url");

async function unseal(kms: KmsPort, sealed: string, context: Record<string, string>) {
  const plain = await kms.decrypt({
    ciphertext: new Uint8Array(Buffer.from(sealed, "base64url")),
    context,
  });
  return JSON.parse(new TextDecoder().decode(plain)) as unknown;
}

/** Whether the Organization lets people connect a calendar, as set or by the deployment's default. */
async function calendarAllowed(ctx: Ctx): Promise<boolean> {
  if (!ctx.defaults.native_meetings) return false;
  const set = await meetingSettingsOf(ctx.tx, ctx.session.organizationId);
  return settingsInForce(set, meetingDefaults(ctx.defaults, ctx.ports), undefined).calendar_reading;
}

const portOf = (ctx: { ports: Ctx["ports"] }, provider: string): CalendarPort | undefined =>
  ctx.ports.calendars?.[provider];

interface ConnectionRow {
  id: string;
  provider: Provider;
  account: string;
  token_sealed: string;
  created_at: Date;
}

const liveConnections = (ctx: Ctx) =>
  rows<ConnectionRow>(
    ctx.tx,
    sql`SELECT id, provider, account, token_sealed, created_at FROM calendar_connections
         WHERE actor_id = ${ctx.actor.id} AND revoked_at IS NULL ORDER BY provider`,
  );

const connectionShown = (ctx: Ctx, provider: Provider, row: ConnectionRow | undefined) => ({
  provider,
  available: portOf(ctx, provider) !== undefined,
  account: row?.account ?? null,
  connected_at: row ? row.created_at.toISOString() : null,
});

const listCalendarConnections = implement(contracts.listCalendarConnections, {
  scope: "organization",
  async handler(ctx) {
    const live = await liveConnections(ctx);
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
    if (!(await calendarAllowed(ctx)))
      throw refused({
        code: "calendar-off",
        message: ctx.defaults.native_meetings
          ? "Your organization does not let people connect a calendar."
          : "Connecting a calendar to OfRecord is paused.",
      });
    const port = portOf(ctx, input.provider);
    if (!port)
      throw refused({
        code: "calendar-unavailable",
        message: "This deployment cannot connect that calendar.",
      });
    const verifier = randomBytes(32).toString("base64url");
    const state: ConnectState = {
      organization_id: ctx.session.organizationId,
      actor_id: ctx.actor.id,
      provider: input.provider,
      verifier,
      nonce: uuidv7(),
      expires_at: ctx.now.getTime() + STATE_MINUTES * 60_000,
    };
    const [me] = await rows<{ email: string }>(
      ctx.tx,
      sql`SELECT email FROM members WHERE actor_id = ${ctx.actor.id}`,
    );
    return {
      authorize_url: port.authorizeUrl({
        state: await seal(ctx.ports.kms, state, STATE_PURPOSE),
        challenge: createHash("sha256").update(verifier).digest("base64url"),
        redirectUri: calendarReturn(ctx.publicUrl),
        ...(me?.email ? { loginHint: me.email } : {}),
      }),
    };
  },
});

/** Why a calendar's return does not connect. */
const expired = "This calendar sign-in has expired or is not yours. Choose Connect again.";

/**
 * The provider's return: the state checked against the signed-in caller, the code exchanged with
 * the verifier it sealed, and the refresh token kept sealed, replacing any live one for the same
 * provider; a state works once (its nonce is unique). Answers the provider connected.
 */
export async function finishCalendar(
  deps: ServiceDeps,
  caller: CallerContext,
  input: { code: string; state: string },
): Promise<Provider> {
  const now = deps.clock.now();
  const state = ConnectState.safeParse(
    await unseal(deps.ports.kms, input.state, STATE_PURPOSE).catch(() => null),
  ).data;
  if (
    !state ||
    state.expires_at <= now.getTime() ||
    state.actor_id !== caller.actor.id ||
    state.organization_id !== caller.session.organizationId
  )
    throw invalid(expired);
  const port = portOf(deps, state.provider);
  if (!port) throw invalid(expired);
  const grant = await port
    .exchange({
      code: input.code,
      verifier: state.verifier,
      redirectUri: calendarReturn(deps.publicUrl),
    })
    .catch((error: unknown) => {
      if (isPortError(error, "invalid_input")) throw invalid(expired);
      throw error;
    });
  const sealed = await seal(
    deps.ports.kms,
    grant.refreshToken,
    tokenContext(caller.actor.id, state.provider),
  );
  await runInContext(
    deps,
    caller,
    { auditSubject: { kind: "operation", detail: { operation: "calendar-connected" } } },
    async (ctx) => {
      // A state works once: its nonce names the connection it made.
      const used = await one<{ id: string }>(
        ctx.tx,
        sql`SELECT id FROM calendar_connections WHERE state_nonce = ${state.nonce}`,
      );
      if (used) throw invalid(expired);
      await ctx.tx.execute(
        sql`UPDATE calendar_connections SET revoked_at = ${ctx.now}, token_sealed = NULL
             WHERE actor_id = ${ctx.actor.id} AND provider = ${state.provider} AND revoked_at IS NULL`,
      );
      await ctx.tx.execute(
        sql`INSERT INTO calendar_connections (id, organization_id, actor_id, provider, account,
              token_sealed, scopes, state_nonce, created_by_actor_id)
            VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${ctx.actor.id}, ${state.provider},
              ${grant.account.slice(0, 320)}, ${sealed}, ${textArray(grant.scopes)}, ${state.nonce}, ${ctx.actor.id})`,
      );
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "calendar.connected",
        actorId: ctx.actor.id,
        channel: ctx.channel,
        detail: { provider: state.provider, account: grant.account, scopes: grant.scopes },
      });
    },
  );
  return state.provider;
}

const disconnectCalendar = implement(contracts.disconnectCalendar, {
  scope: "organization",
  async handler(ctx, input) {
    const live = (await liveConnections(ctx)).find((c) => c.provider === input.provider);
    if (live) {
      await ctx.tx.execute(
        sql`UPDATE calendar_connections SET revoked_at = ${ctx.now}, token_sealed = NULL WHERE id = ${live.id}`,
      );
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

type Read =
  | { provider: Provider; events: CalendarEvent[] }
  | { provider: Provider; unreachable: true };

/** One connection's events, its rotated token kept, a grant that ended disconnected. */
async function readConnection(ctx: Ctx, c: ConnectionRow, from: Date, to: Date): Promise<Read> {
  const port = portOf(ctx, c.provider);
  if (!port) return { provider: c.provider, unreachable: true };
  const context = tokenContext(ctx.actor.id, c.provider);
  try {
    const refreshToken = String(await unseal(ctx.ports.kms, c.token_sealed, context));
    const read = await port.events({ refreshToken, from, to });
    if (read.refreshToken !== refreshToken)
      await ctx.tx.execute(
        sql`UPDATE calendar_connections SET token_sealed = ${await seal(ctx.ports.kms, read.refreshToken, context)}
             WHERE id = ${c.id}`,
      );
    return { provider: c.provider, events: read.events };
  } catch (error) {
    if (isPortError(error, "access_revoked"))
      await ctx.tx.execute(
        sql`UPDATE calendar_connections SET revoked_at = ${ctx.now}, token_sealed = NULL WHERE id = ${c.id}`,
      );
    return { provider: c.provider, unreachable: true };
  }
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The case's number, its Record's name, and its linked Teams meetings by their join link's hash. */
async function caseNames(ctx: Ctx, input: { project_id: string; case_id: string }) {
  const found = await requireCase(ctx, input);
  const linked = await rows<{ id: string; hash: string }>(
    ctx.tx,
    sql`SELECT m.id, m.platform_meeting->>'join_url_sha256' AS hash
          FROM meetings m JOIN meeting_cases mc ON mc.meeting_id = m.id
         WHERE mc.case_id = ${input.case_id} AND m.source = 'teams' AND m.archived_at IS NULL`,
  );
  return { found, byHash: new Map(linked.map((l) => [l.hash, l.id])) };
}

const listCalendarEvents = implement(contracts.listCalendarEvents, {
  scope: "project",
  async handler(ctx, input) {
    if (!(await calendarAllowed(ctx)))
      throw refused({
        code: "calendar-off",
        message: ctx.defaults.native_meetings
          ? "Your organization does not let people connect a calendar."
          : "Connecting a calendar to OfRecord is paused.",
      });
    const { found, byHash } = await caseNames(ctx, input);
    const from = ctx.now;
    const to = new Date(from.getTime() + CALENDAR_DAYS_AHEAD * 86_400_000);
    const reads: Read[] = [];
    for (const c of await liveConnections(ctx)) reads.push(await readConnection(ctx, c, from, to));
    const events = reads.flatMap((r) =>
      "events" in r
        ? r.events.map((e) => {
            const link = e.joinUrl ? teamsJoinLink(e.joinUrl) : null;
            const canonical = link && "joinUrl" in link ? link.joinUrl : null;
            const meetingId = canonical ? (byHash.get(sha256(canonical)) ?? null) : null;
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
