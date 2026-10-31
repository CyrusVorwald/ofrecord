import { randomBytes } from "node:crypto";
import { uuidv7 } from "@ofrecord/db/ids";
import {
  platformStateAfter,
  renewalDue,
  subscriptionExpiry,
  TRANSCRIPT_FIRST_ASK_MS,
} from "@ofrecord/engine";
import {
  isPortError,
  type MeetingPlatformPort,
  type PlatformEvent,
  type PlatformMeetingRef,
  type PlatformSummary,
} from "@ofrecord/ports";
import { isRowId } from "@ofrecord/schemas/uuid";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { briefAfterTranscript } from "../assistant/brief-job.ts";
import { audit } from "../audit/log.ts";
import { cleanError } from "../errors.ts";
import { sameBytes, sha256Hex } from "../hash.ts";
import { defineJobKind } from "../jobs/define.ts";
import type { WorkerView } from "../jobs/kind.ts";
import { windowLimiter } from "../limiter.ts";
import { systemActorOf, systemPermissions } from "../permissions.ts";
import { runInContext } from "../registry/context.ts";
import type { OperationContext, ServiceDeps } from "../registry/definition.ts";
import { scopeOf } from "../scope.ts";
import { one, rows, withSession } from "../session/index.ts";
import { jsonb } from "../sql.ts";
import { appendSegments } from "./segments.ts";
import { transcriptSegments } from "./transcript-file.ts";

/**
 * A Teams meeting's transcript through Microsoft Graph, after the meeting (ADR 0018, section 2;
 * docs/deployment-profiles.md, Teams transcripts). Where the deployment takes notifications (dev and
 * SaaS) a subscription to "transcript available" is made when the meeting is linked and renewed a
 * day before it lapses; whatever the deployment, the System asks Graph once the meeting has ended
 * and every quarter hour after, for a day, so a boundary install that takes nothing inbound, or a
 * notification that never came, still gets the transcript (ADR 0005). A notification is trusted
 * only for its subscription's id and the secret it carries back; it makes the System ask Graph,
 * never takes Graph's word from the post. The transcript is written by the System through
 * `appendSegments`, each speaker's name mapped to the attendee Teams knows by it, labelled "from
 * Microsoft Teams" by its model, `teams`.
 */
type Ctx = OperationContext;

const TEAMS_TRANSCRIPT_JOB = "teams-transcript";

interface PlatformMeetingJson {
  tenant_id: string;
  organizer_id: string;
  online_meeting_id: string;
  participants?: { platform_id: string; name: string | null }[];
}

interface TeamsMeetingRow {
  id: string;
  project_id: string;
  ends_at: Date | null;
  platform_state: string | null;
  platform_meeting: PlatformMeetingJson;
}

const refOf = (m: PlatformMeetingJson): PlatformMeetingRef => ({
  tenantId: m.tenant_id,
  organizerId: m.organizer_id,
  meetingId: m.online_meeting_id,
});

/** The Teams adapter, or null where the profile reads no Teams. */
const teamsOf = (ctx: { ports: Ctx["ports"] }): MeetingPlatformPort | null =>
  ctx.ports.meetingPlatforms?.teams ?? null;

async function teamsMeeting(ctx: Ctx, meetingId: string, lock = false) {
  return one<TeamsMeetingRow>(
    ctx.tx,
    sql`SELECT id, project_id, ends_at, platform_state, platform_meeting FROM meetings
         WHERE id = ${meetingId} AND source = 'teams' AND archived_at IS NULL
         ${lock ? sql`FOR UPDATE` : sql``}`,
  );
}

/**
 * Starts following a linked meeting: the first ask once it has ended, and, where the deployment
 * takes notifications, a subscription made by the System outside this transaction.
 */
export async function followTeamsMeeting(
  ctx: Ctx,
  row: { id: string; ends_at: Date | null; starts_at: Date },
): Promise<void> {
  const end = (row.ends_at ?? row.starts_at).getTime();
  const askAt = new Date(Math.max(ctx.now.getTime(), end + TRANSCRIPT_FIRST_ASK_MS));
  await fetchTranscript.enqueue(
    ctx.tx,
    scopeOf(ctx),
    { meeting_id: row.id, at: askAt.toISOString() },
    { runAt: askAt },
  );
  if (ctx.defaults.platform_notifications)
    await subscribeMeeting.enqueue(ctx.tx, scopeOf(ctx), { meeting_id: row.id });
}

// ---------------------------------------------------------------------------------------------
// Asking Graph for the transcript

type Asked =
  | {
      answered: "transcripts";
      body: string;
      speakersWithheld: boolean;
      summary: PlatformSummary | null;
    }
  | { answered: "none" | "blocked_by_policy" | "gone" };

/** What Graph answers for the meeting now, outside any transaction. */
async function askGraph(port: MeetingPlatformPort, ref: PlatformMeetingRef): Promise<Asked> {
  try {
    const listed = await port.transcripts(ref);
    const newest = listed.at(-1);
    if (!newest) return { answered: "none" };
    const read = await port.transcript(ref, newest.id);
    // A meeting with no Copilot summary, or a tenant without the licence, has none; any other
    // failure is said in the log, so it never reads as "no summary" in silence (static review A8).
    const summary = port.summary
      ? await port.summary(ref).catch((error: unknown) => {
          if (!isPortError(error, "not_found") && !isPortError(error, "blocked_by_policy"))
            console.warn("A Teams meeting's summary could not be read.", cleanError(error));
          return null;
        })
      : null;
    return { answered: "transcripts", ...read, summary };
  } catch (error) {
    if (isPortError(error, "blocked_by_policy")) return { answered: "blocked_by_policy" };
    if (isPortError(error, "not_found")) return { answered: "gone" };
    throw error;
  }
}

/**
 * Each speaker's name as Teams gives it, to the Member attendee whose platform identity is the
 * participant Teams names by it. A name alone proves no one (service E-10): a label with no proven
 * participant keeps the platform's label and no Actor.
 */
async function speakersOf(ctx: Ctx, m: TeamsMeetingRow) {
  const attendees = await rows<{ actor_id: string; platform_identity: string | null }>(
    ctx.tx,
    sql`SELECT actor_id, platform_identity FROM meeting_attendees
         WHERE meeting_id = ${m.id} AND actor_id IS NOT NULL`,
  );
  const byIdentity = new Map(attendees.map((a) => [a.platform_identity, a.actor_id]));
  const speakers = new Map<string, string>();
  for (const p of m.platform_meeting.participants ?? []) {
    const actor = byIdentity.get(p.platform_id);
    if (p.name && actor) speakers.set(p.name, actor);
  }
  return speakers;
}

/** Who linked the meeting to its Case: the person its brief is made for. */
const linkerOf = async (ctx: Ctx, meetingId: string) => {
  const row = await one<{ id: string }>(
    ctx.tx,
    sql`SELECT created_by_actor_id AS id FROM meetings WHERE id = ${meetingId}`,
  );
  if (!row) throw new Error(`Meeting ${meetingId} is not in this Organization.`);
  return row.id;
};

/** Writes what Graph answered, once: the transcript, the summary apart, and where the meeting stands. */
async function recordAsked(
  ctx: Ctx,
  meetingId: string,
  asked: Asked,
  readTranscript: (body: string) => Promise<Parameters<typeof appendSegments>[2]>,
): Promise<Date | null> {
  const m = await teamsMeeting(ctx, meetingId, true);
  if (m?.platform_state !== "waiting") return null;
  const next = platformStateAfter({ answered: asked.answered, endsAt: m.ends_at, now: ctx.now });
  let detail: Record<string, unknown> = {};
  if (asked.answered === "transcripts") {
    const finals = await readTranscript(asked.body);
    const written = await appendSegments(
      ctx,
      {
        meetingId: m.id,
        projectId: m.project_id,
        adapter: "platform",
        platformSpeakers: await speakersOf(ctx, m),
      },
      finals,
    );
    if (asked.summary) await keepSummary(ctx, m, asked.summary);
    detail = { segments: written.length, speakers_withheld: asked.speakersWithheld };
  }
  await ctx.tx.execute(sql`UPDATE meetings SET platform_state = ${next.state} WHERE id = ${m.id}`);
  // The linker's brief of the case, once Teams has given the whole transcript (ADR 0018, section 4).
  if (next.state === "fetched") await briefAfterTranscript(ctx, m.id, await linkerOf(ctx, m.id));
  if (next.state !== "waiting")
    await audit(ctx.tx, scopeOf(ctx), {
      kind:
        next.state === "fetched"
          ? "meeting.transcript_fetched"
          : next.state === "blocked_by_policy"
            ? "meeting.transcript_blocked"
            : "meeting.transcript_not_made",
      actorId: ctx.actor.id,
      channel: ctx.channel,
      subjectKind: "meeting",
      subjectId: m.id,
      detail,
    });
  if (next.state !== "waiting" || asked.answered === "transcripts")
    ctx.emit([
      {
        type: "meeting.changed",
        subjectId: m.id,
        projectId: m.project_id,
        payload: { platform_state: next.state },
      },
    ]);
  return next.askAt;
}

/** A platform's own summary, kept apart and labelled; the same content twice is kept once. */
async function keepSummary(ctx: Ctx, m: TeamsMeetingRow, summary: PlatformSummary) {
  const product = teamsOf(ctx)?.describe().summaryProduct;
  if (!product) return;
  const content = {
    notes: summary.notes,
    action_items: summary.actionItems,
  };
  await ctx.tx.execute(
    sql`INSERT INTO platform_summaries (id, organization_id, project_id, meeting_id, platform, product,
          source_id, content, content_hash, fetched_at, created_by_actor_id)
        VALUES (${uuidv7()}, ${ctx.session.organizationId}, ${m.project_id}, ${m.id}, 'teams', ${product},
          ${summary.id}, ${jsonb(content)}, ${sha256Hex(JSON.stringify(content))}, ${ctx.now}, ${ctx.actor.id})
        ON CONFLICT (meeting_id, source_id, content_hash) DO NOTHING`,
  );
}

/** The Teams adapter and a meeting still waiting for its transcript, or null to do nothing. */
async function waitingMeeting(worker: WorkerView, meetingId: string) {
  const port = teamsOf(worker.deps);
  if (!port) return null;
  const m = await worker.transaction((ctx) => teamsMeeting(ctx, meetingId));
  return m?.platform_state === "waiting" ? { port, m } : null;
}

/**
 * Asks Graph for a waiting meeting's transcript and writes what it answered; asks again in a
 * quarter hour while Teams may still make one (`platformStateAfter`). Slow work holds no lock.
 * `at` only names the key: each scheduled ask its instant, and every notice one `notified` key, so
 * a run of notices queues one ask, and a notice while one runs queues one more (service E-3).
 */
const fetchTranscript = defineJobKind({
  name: TEAMS_TRANSCRIPT_JOB,
  payload: z.object({ meeting_id: z.string(), at: z.string() }),
  key: (p) => `${TEAMS_TRANSCRIPT_JOB}:${p.meeting_id}:${p.at}`,
  keyMode: "waiting",
  maxAttempts: 5,
  leaseSeconds: 120,
  async perform(job, worker) {
    const waiting = await waitingMeeting(worker, job.payload.meeting_id);
    if (!waiting) return;
    const { port, m } = waiting;
    const asked = await askGraph(port, refOf(m.platform_meeting));
    const reader = worker.deps.ports.transcripts?.("teams");
    await worker.transaction(async (ctx) => {
      const askAt = await recordAsked(ctx, m.id, asked, (body) =>
        reader ? transcriptSegments(reader, body) : Promise.resolve([]),
      );
      if (askAt)
        await fetchTranscript.enqueue(
          ctx.tx,
          scopeOf(ctx),
          { meeting_id: m.id, at: askAt.toISOString() },
          { runAt: askAt },
        );
    });
  },
  async failure(ctx, job) {
    const m = await one<{ title: string; project_id: string; created_by_actor_id: string }>(
      ctx.tx,
      sql`SELECT title, project_id, created_by_actor_id FROM meetings WHERE id = ${job.payload.meeting_id}`,
    );
    if (!m) return null;
    return {
      title: `Teams transcript fetch failed: ${m.title}`.slice(0, 200),
      what: `fetch the Teams transcript of ${m.title}`,
      ownerActorIds: [m.created_by_actor_id],
      projectId: m.project_id,
    };
  },
});

// ---------------------------------------------------------------------------------------------
// Subscriptions (dev and SaaS)

/** Where the platform posts what it tells about the Organization's meetings. */
const deliverTo = (publicUrl: string, organizationId: string) =>
  `${new URL(publicUrl).origin}/platforms/teams/notifications/${organizationId}`;

/** Asks Graph to tell OfRecord when the meeting's transcript is made, and renews it in time. */
const subscribeMeeting = defineJobKind({
  name: "teams-subscribe",
  failure: null,
  quiet:
    "A Graph subscription that cannot be made loses nothing: the transcript is still asked for every quarter hour.",
  payload: z.object({ meeting_id: z.string() }),
  key: (p) => `teams-subscribe:${p.meeting_id}`,
  maxAttempts: 4,
  leaseSeconds: 60,
  async perform(job, worker) {
    const waiting = await waitingMeeting(worker, job.payload.meeting_id);
    if (!waiting) return;
    const { port, m } = waiting;
    // A meeting already watched keeps its one subscription (service E-3).
    const live = await worker.transaction((ctx) =>
      one(
        ctx.tx,
        sql`SELECT 1 FROM platform_subscriptions WHERE meeting_id = ${m.id} AND ended_at IS NULL`,
      ),
    );
    if (live) return;
    const secret = randomBytes(32).toString("base64url");
    const now = worker.deps.clock.now();
    const made = await port.subscribe(refOf(m.platform_meeting), {
      deliverTo: deliverTo(worker.deps.publicUrl, job.organization_id),
      secret,
      expiresAt: subscriptionExpiry(now),
    });
    await worker.transaction(async (ctx) => {
      const id = uuidv7();
      // `resource` holds the platform's id of the meeting watched, until the baseline drops the
      // column: the port names no platform resource.
      await ctx.tx.execute(
        sql`INSERT INTO platform_subscriptions (id, organization_id, project_id, platform, meeting_id,
              subscription_id, resource, expires_at, client_state_hash, created_by_actor_id)
            VALUES (${id}, ${ctx.session.organizationId}, ${m.project_id}, 'teams', ${m.id}, ${made.id},
              ${refOf(m.platform_meeting).meetingId}, ${made.expiresAt}, ${sha256Hex(secret)}, ${ctx.actor.id})`,
      );
      const at = renewalDue(made.expiresAt, ctx.now);
      await renewSubscription.enqueue(ctx.tx, scopeOf(ctx), { subscription: id }, { runAt: at });
    });
  },
});

interface SubscriptionRow {
  id: string;
  subscription_id: string;
  meeting_id: string;
  expires_at: Date;
  ended_at: Date | null;
  platform_state: string | null;
  tenant_id: string;
}

const subscriptionRow = (ctx: Ctx, where: ReturnType<typeof sql>) =>
  one<SubscriptionRow>(
    ctx.tx,
    sql`SELECT s.id, s.subscription_id, s.meeting_id, s.expires_at, s.ended_at, m.platform_state,
               m.platform_meeting->>'tenant_id' AS tenant_id
          FROM platform_subscriptions s JOIN meetings m ON m.id = s.meeting_id WHERE ${where}`,
  );

/**
 * Renews a subscription while its meeting waits for a transcript; ends it once it does not. One
 * renewal waits per subscription (runtime audit R1-11): a notice that it will lapse merges into the
 * scheduled one and brings it forward, and a renewal running queues its successor behind it.
 */
const renewSubscription = defineJobKind({
  name: "teams-subscription-renew",
  failure: null,
  quiet:
    "A Graph subscription that cannot be renewed loses nothing: the transcript is still asked for every quarter hour.",
  payload: z.object({ subscription: z.string() }),
  key: (p) => `teams-subscription-renew:${p.subscription}`,
  keyMode: "waiting",
  maxAttempts: 4,
  leaseSeconds: 60,
  async perform(job, worker) {
    const port = teamsOf(worker.deps);
    if (!port) return;
    const s = await worker.transaction((ctx) =>
      subscriptionRow(ctx, sql`s.id = ${job.payload.subscription}`),
    );
    if (!s || s.ended_at) return;
    if (s.platform_state !== "waiting") {
      await port.unsubscribe(s.tenant_id, s.subscription_id);
      await worker.transaction((ctx) =>
        ctx.tx.execute(
          sql`UPDATE platform_subscriptions SET ended_at = ${ctx.now} WHERE id = ${s.id}`,
        ),
      );
      return;
    }
    const renewed = await port
      .renew(s.tenant_id, s.subscription_id, subscriptionExpiry(worker.deps.clock.now()))
      .catch((error: unknown) => {
        if (isPortError(error, "not_found")) return null;
        throw error;
      });
    await worker.transaction(async (ctx) => {
      if (!renewed) {
        // Graph removed it: end ours, and subscribe again while the meeting still waits.
        await ctx.tx.execute(
          sql`UPDATE platform_subscriptions SET ended_at = ${ctx.now} WHERE id = ${s.id}`,
        );
        await subscribeMeeting.enqueue(ctx.tx, scopeOf(ctx), { meeting_id: s.meeting_id });
        return;
      }
      await ctx.tx.execute(
        sql`UPDATE platform_subscriptions SET expires_at = ${renewed.expiresAt}, renewed_at = ${ctx.now}
             WHERE id = ${s.id}`,
      );
      const at = renewalDue(renewed.expiresAt, ctx.now);
      await renewSubscription.enqueue(ctx.tx, scopeOf(ctx), { subscription: s.id }, { runAt: at });
    });
  },
});

// ---------------------------------------------------------------------------------------------
// Notifications Graph posts (dev and SaaS)

/** Whether `given` is the secret whose hash is `hash`, compared in constant time. */
function secretMatches(given: string | null, hash: string): boolean {
  if (!given) return false;
  return sameBytes(Buffer.from(sha256Hex(given), "hex"), Buffer.from(hash, "hex"));
}

/**
 * Each Organization's refused events over a minute, past which its address answers 429 before
 * reading a body (service E-2). Graph retries a 429 with backoff, and a notice lost to it is
 * recovered anyway by the System's own asks every quarter hour, so nothing waits on a post.
 */
const refusedEvents = windowLimiter(100, 60_000);
/** A known subscription's mismatched secret, audited at most once an hour for each. */
const mismatchAudits = windowLimiter(1, 3_600_000);

/**
 * One event, as the System of the Organization its address names: what it asks done, or whether
 * it was refused. An event for no subscription the Organization holds writes nothing, since anyone
 * can post one; a known subscription's wrong secret is audited at most hourly (service E-2), the
 * subscriptions audited in this post gathered in `audited` and counted once it commits.
 */
async function onEvent(
  ctx: Ctx,
  item: PlatformEvent,
  audited: Set<string>,
): Promise<"refused" | "unknown" | "taken"> {
  const s = await one<SubscriptionRow & { client_state_hash: string }>(
    ctx.tx,
    sql`SELECT s.id, s.subscription_id, s.meeting_id, s.expires_at, s.ended_at, s.client_state_hash,
               m.platform_state, m.platform_meeting->>'tenant_id' AS tenant_id
          FROM platform_subscriptions s JOIN meetings m ON m.id = s.meeting_id
         WHERE s.platform = 'teams' AND s.subscription_id = ${item.subscriptionId}`,
  );
  if (!s) return "unknown";
  if (!secretMatches(item.secret, s.client_state_hash)) {
    if (!(audited.has(s.id) || mismatchAudits.slowed(s.id, ctx.now))) {
      audited.add(s.id);
      await audit(ctx.tx, scopeOf(ctx), {
        kind: "meeting.notification_refused",
        actorId: ctx.actor.id,
        channel: "teams",
        subjectKind: "meeting",
        subjectId: s.meeting_id,
        detail: { subscription_id: item.subscriptionId.slice(0, 100), event: item.kind },
      });
    }
    return "refused";
  }
  if (s.ended_at || s.platform_state !== "waiting") return "taken";
  switch (item.kind) {
    case "renew_soon":
      await renewSubscription.enqueue(ctx.tx, scopeOf(ctx), { subscription: s.id });
      return "taken";
    // Graph removed it: end ours, so its renewal stops, and subscribe again (service E-3).
    case "ended":
      await ctx.tx.execute(
        sql`UPDATE platform_subscriptions SET ended_at = ${ctx.now} WHERE id = ${s.id}`,
      );
      await subscribeMeeting.enqueue(ctx.tx, scopeOf(ctx), { meeting_id: s.meeting_id });
      return "taken";
    // A transcript made, or posts missed: either way the System asks the platform itself.
    case "transcript_ready":
    case "missed":
      await fetchTranscript.enqueue(ctx.tx, scopeOf(ctx), {
        meeting_id: s.meeting_id,
        at: "notified",
      });
  }
  return "taken";
}

const answer = (status: number) => new Response(null, { status });

/**
 * What a post to `/platforms/teams/notifications/<organization>` answers: the platform's
 * challenge answered as the adapter built the reply, or 202 once each event is checked and its
 * work queued. Answers 404 where the deployment takes no notifications or the Organization is not
 * one, and 400 for a body that is not the platform's.
 */
export async function receiveTeamsNotification(
  deps: ServiceDeps,
  organizationId: string,
  request: Request,
): Promise<Response> {
  const port = teamsOf(deps);
  if (!(port && deps.defaults.platform_notifications)) return answer(404);
  if (!isRowId(organizationId)) return answer(404);
  if (refusedEvents.slowed(organizationId, deps.clock.now())) return answer(429);
  const system = await withSession(deps.db, { organizationId }, (tx) =>
    systemActorOf(tx, organizationId),
  );
  if (!system) return answer(404);
  const read = await port.notifications(request).catch((error: unknown) => {
    // A notification Graph sent that could not be read is said in the log, not dropped unseen (A8).
    console.warn("A Teams notification could not be read.", cleanError(error));
    return null;
  });
  if (!read) return answer(400);
  if ("reply" in read) return read.reply;
  const caller = {
    session: { organizationId, actorId: system.id },
    actor: { id: system.id, kind: "system" as const, displayName: system.displayName },
    channel: "teams" as const,
  };
  // Counted once the transaction commits, so a retried one counts once and a rolled-back audit
  // spends nothing.
  const { outcomes, audited } = await runInContext(
    deps,
    caller,
    {
      permissions: systemPermissions(),
      auditSubject: { kind: "job", detail: { platform: "teams" } },
    },
    async (ctx) => {
      const audited = new Set<string>();
      const outcomes = [];
      for (const event of read.events.slice(0, 100))
        outcomes.push(await onEvent(ctx, event, audited));
      return { outcomes, audited };
    },
  );
  const now = deps.clock.now();
  for (const id of audited) mismatchAudits.count(id, now);
  for (const outcome of outcomes) if (outcome !== "taken") refusedEvents.count(organizationId, now);
  const unknown = outcomes.filter((o) => o === "unknown").length;
  if (unknown) console.warn(`${unknown} Teams notification events named no subscription.`);
  return answer(202);
}

export const teamsJobKinds = [fetchTranscript, subscribeMeeting, renewSubscription];
