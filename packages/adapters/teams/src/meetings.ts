import {
  type Answered,
  byCodeUnit,
  type Clock,
  isJsonObject,
  type JsonObject,
  jsonAt,
  type MeetingPlatformPort,
  type PlatformEventKind,
  type PlatformMeeting,
  type PlatformMeetingRef,
  type PlatformNotifications,
  type PlatformParticipant,
  type PlatformSummary,
  PortError,
  type PortErrorCode,
  TRANSCRIPT_MAX_BYTES,
  textOf,
  vendorClient,
  vendorShape,
} from "@ofrecord/ports";
import { z } from "zod";
import type { TeamsCloud } from "./cloud.ts";
import { listOf, pages } from "./graph.ts";
import { graphTokens, withToken } from "./token.ts";

/**
 * Teams meeting transcripts through Microsoft Graph (ADR 0018, section 2; docs/deployment-
 * profiles.md, Teams transcripts), as the app itself: an app-only token in the meeting's tenant,
 * which an administrator there consented to and named in an application access policy. One app
 * registration serves the commercial cloud and GCC, whose Graph is the commercial host; GCC High and
 * DoD have one in Azure Government, on their own Graph and sign-in hosts. Copilot's meeting insights
 * exist only in the commercial cloud and GCC, so elsewhere there is no summary to read.
 *
 * Endpoints (graph-rest-1.0): `users/{organizer}/onlineMeetings?$filter=JoinWebUrl eq '...'`,
 * `users/{organizer or invitee}/onlineMeetings/{id}`, `.../onlineMeetings/{id}/transcripts`, `.../transcripts/{id}/content`,
 * `copilot/users/{organizer}/onlineMeetings/{id}/aiInsights`, and `subscriptions`.
 */
export interface GraphMeetingsOptions {
  cloud: TeamsCloud;
  /** `commercial`, `gcc`, `gcc-high`, `dod`, or `local`, as the profile names it. */
  cloudName: string;
  appId: string;
  appSecret: string;
  clock: Clock;
  /** The tenant the app is registered in, for a deployment that serves one; absent for SaaS. */
  homeTenant?: string;
}

const WHO = "Microsoft Graph API";
/** A meeting's transcripts are read to five pages: a meeting rarely has more than one. */
const TRANSCRIPT_PAGES = 5;
/** Unattributed WebVTT, which Graph serves when the tenant turned speaker attribution off. */
const UNATTRIBUTED = "application/vnd.microsoft.graph.transcript+text";

/** What the adapter reads of an `onlineMeeting`: its id, which every later path names. */
const OnlineMeeting = z.looseObject({ id: z.string().min(1) });
/** What the adapter reads of a `subscription` Graph made or renewed. */
const Subscription = z.looseObject({
  id: z.string().min(1),
  expirationDateTime: z.iso.datetime({ offset: true }),
});
const Renewed = Subscription.pick({ expirationDateTime: true });

/** Graph's refusal by status and its error's code, never echoing its message to a person. */
export function graphRefusal({ status, text }: Pick<Answered, "status" | "text">): PortErrorCode {
  if (text().includes("GraphAccessToTranscriptsDisabled")) return "blocked_by_policy";
  if (status === 401 || status === 403) return "not_consented";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status === 400) return "invalid_input";
  return "provider_error";
}

/** Graph for transcripts, as the app; a transcript's read sets its own cap. */
const graph = vendorClient({ who: WHO, timeoutMs: 10_000, refusal: graphRefusal });

/** Percent escapes in lowercase, as Teams writes the join links Graph stores. */
const lowerEscapes = (url: string) => url.replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase());

function participant(p: unknown, organizer: boolean): PlatformParticipant | null {
  const id = textOf(jsonAt(p, "identity", "user", "id"));
  if (!id) return null;
  return {
    platformId: id.toLowerCase(),
    name: textOf(jsonAt(p, "identity", "user", "displayName")) ?? null,
    email: textOf(jsonAt(p, "upn")) ?? null,
    organizer,
  };
}

function meetingOf(tenantId: string, organizerId: string, found: JsonObject): PlatformMeeting {
  const m = vendorShape(OnlineMeeting, found, WHO);
  const parts = jsonAt(m, "participants");
  return {
    tenantId,
    organizerId,
    meetingId: m.id,
    title: textOf(m.subject) ?? null,
    startsAt: textOf(m.startDateTime) ?? null,
    endsAt: textOf(m.endDateTime) ?? null,
    participants: [
      participant(jsonAt(parts, "organizer"), true),
      ...listOf(jsonAt(parts, "attendees")).map((a) => participant(a, false)),
    ].filter(
      (p): p is PlatformParticipant => p !== null && (p.organizer || p.platformId !== organizerId),
    ),
  };
}

function summaryOf(insight: JsonObject): PlatformSummary {
  const notes = listOf(insight.meetingNotes);
  const items = listOf(insight.actionItems);
  return {
    id: String(insight.id),
    notes: notes.map((n) => ({
      title: textOf(n.title) ?? "",
      text: textOf(n.text) ?? "",
      points: listOf(n.subpoints).map((p) => ({
        title: textOf(p.title) ?? "",
        text: textOf(p.text) ?? "",
      })),
    })),
    actionItems: items.map((a) => ({
      title: textOf(a.title) ?? "",
      text: textOf(a.text) ?? "",
      owner: textOf(a.ownerDisplayName) ?? null,
    })),
  };
}

/** Graph's change type and lifecycle events in the port's words; an unknown one makes the caller ask. */
const GRAPH_EVENTS: Record<string, PlatformEventKind> = {
  created: "transcript_ready",
  reauthorizationRequired: "renew_soon",
  subscriptionRemoved: "ended",
  missed: "missed",
};

/** Each notification of a Graph post, by its subscription, secret, and change or lifecycle event. */
export function graphNotifications(body: string): PlatformNotifications {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PortError("invalid_input", "The notification is not JSON.");
  }
  const value = jsonAt(parsed, "value");
  if (!Array.isArray(value)) throw new PortError("invalid_input", "The notification has no value.");
  return {
    events: value.map((v) => {
      const n = isJsonObject(v) ? v : {};
      const subscriptionId = textOf(n.subscriptionId);
      if (!subscriptionId)
        throw new PortError("invalid_input", "A notification names no subscription.");
      const word = textOf(n.lifecycleEvent) ?? textOf(n.changeType) ?? "";
      return {
        subscriptionId,
        secret: textOf(n.clientState) ?? null,
        kind: Object.hasOwn(GRAPH_EVENTS, word)
          ? (GRAPH_EVENTS[word] as PlatformEventKind)
          : "missed",
      };
    }),
  };
}

export function graphMeetings(options: GraphMeetingsOptions): MeetingPlatformPort {
  const { cloud } = options;
  const tokenFor = graphTokens(options);

  /** The request to Graph in the tenant with the app's token, as JSON when it carries a body. */
  const init = (bearer: string, request: RequestInit) => ({
    ...request,
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(request.body ? { "content-type": "application/json" } : {}),
      ...(request.headers as Record<string, string> | undefined),
    },
  });
  const root = `${cloud.graph}/v1.0/`;
  /** A path under `v1.0/`, or a next link Graph gave, which `pages` holds to that host. */
  const url = (path: string) => (path.startsWith(root) ? path : `${root}${path}`);

  /** One call to Graph in the tenant, its JSON; a 401 drops the token and asks once more. */
  const call = (tenantId: string, path: string, request: RequestInit = {}) =>
    withToken(tokenFor(tenantId), async (bearer) =>
      (await graph.ok(url(path), init(bearer, request))).json(),
    );
  const meetingPath = (ref: PlatformMeetingRef) =>
    `users/${encodeURIComponent(ref.organizerId)}/onlineMeetings/${encodeURIComponent(ref.meetingId)}`;

  async function findByJoinUrl(tenantId: string, organizerId: string, joinUrl: string) {
    const filter = encodeURIComponent(`JoinWebUrl eq '${joinUrl.replace(/'/g, "''")}'`);
    const found = await call(
      tenantId,
      `users/${encodeURIComponent(organizerId)}/onlineMeetings?$filter=${filter}`,
    );
    return listOf(found.value)[0];
  }

  return {
    describe: () => ({
      platform: "teams",
      cloud: options.cloudName,
      summaryProduct:
        options.cloudName === "gcc-high" || options.cloudName === "dod"
          ? null
          : "Microsoft 365 Copilot",
      homeTenant: options.homeTenant ?? null,
    }),

    async resolve(link) {
      // Graph matches the link as Teams wrote it; the pasted one first, then lowercase escapes.
      const tried = [link.joinUrl, lowerEscapes(link.joinUrl)];
      for (const joinUrl of [...new Set(tried)]) {
        const m = await findByJoinUrl(link.tenantId, link.organizerId, joinUrl);
        if (m) return meetingOf(link.tenantId, link.organizerId, m);
      }
      throw new PortError("not_found", `${WHO} found no meeting at that link.`);
    },

    async invited(ref, userId) {
      // Graph answers a meeting under the path of its organizer or of one invited to it, with the
      // app's own permission, and refuses anyone else's (service E-1).
      try {
        const found = await call(ref.tenantId, meetingPath({ ...ref, organizerId: userId }));
        return vendorShape(OnlineMeeting, found, WHO).id === ref.meetingId;
      } catch (error) {
        if (error instanceof PortError && ["not_found", "not_consented"].includes(error.code))
          return false;
        throw error;
      }
    },

    async transcripts(ref) {
      const listed = await pages(
        (link) => call(ref.tenantId, link),
        root,
        `${meetingPath(ref)}/transcripts`,
        TRANSCRIPT_PAGES,
      );
      return listed
        .map((t) => ({
          id: String(t.id),
          createdAt: textOf(t.createdDateTime) ?? "",
          endsAt: textOf(t.endDateTime) ?? null,
        }))
        .sort((a, b) => byCodeUnit(a.createdAt, b.createdAt));
    },

    async transcript(ref, id) {
      const path = `${meetingPath(ref)}/transcripts/${encodeURIComponent(id)}/content`;
      /** The transcript as `accept`, or null when the tenant withholds speakers' names. */
      const read = (accept: string) =>
        withToken(tokenFor(ref.tenantId), async (bearer) => {
          const answered = await graph.answer(
            url(`${path}?$format=${encodeURIComponent(accept)}`),
            init(bearer, { headers: { accept } }),
            { maxBytes: TRANSCRIPT_MAX_BYTES },
          );
          if (answered.status >= 200 && answered.status < 300) return answered.text();
          if (accept !== UNATTRIBUTED && answered.text().includes("SpeakerAttributionNotAllowed"))
            return null;
          throw graph.refused(answered);
        });
      const attributed = await read("text/vtt");
      if (attributed !== null) return { body: attributed, speakersWithheld: false };
      // The tenant withholds speakers' names: the same words, unattributed.
      return { body: (await read(UNATTRIBUTED)) as string, speakersWithheld: true };
    },

    ...(options.cloudName === "gcc-high" || options.cloudName === "dod"
      ? {}
      : {
          async summary(ref: PlatformMeetingRef) {
            const path = `copilot/${meetingPath(ref)}/aiInsights`;
            try {
              const listed = await call(ref.tenantId, path);
              // The newest insight by when it was made, since Graph promises no order.
              const newest = listOf(listed.value)
                .filter((i) => textOf(i.id))
                .sort((a, b) =>
                  byCodeUnit(String(b.createdDateTime ?? ""), String(a.createdDateTime ?? "")),
                )[0];
              if (!newest) return null;
              return summaryOf(
                await call(ref.tenantId, `${path}/${encodeURIComponent(String(newest.id))}`),
              );
            } catch (error) {
              // No Copilot licence, or none made: no summary, which is not a failure.
              if (error instanceof PortError && ["not_consented", "not_found"].includes(error.code))
                return null;
              throw error;
            }
          },
        }),

    async subscribe(ref, to) {
      const made = await call(ref.tenantId, "subscriptions", {
        method: "POST",
        body: JSON.stringify({
          changeType: "created",
          // Graph posts its lifecycle events to the same address, which its documentation allows.
          notificationUrl: to.deliverTo,
          lifecycleNotificationUrl: to.deliverTo,
          resource: `communications/onlineMeetings/${ref.meetingId}/transcripts`,
          expirationDateTime: to.expiresAt.toISOString(),
          clientState: to.secret,
        }),
      });
      const { id, expirationDateTime } = vendorShape(Subscription, made, WHO);
      return { id, expiresAt: new Date(expirationDateTime) };
    },

    async renew(tenantId, subscriptionId, expiresAt) {
      const renewed = await call(tenantId, `subscriptions/${encodeURIComponent(subscriptionId)}`, {
        method: "PATCH",
        body: JSON.stringify({ expirationDateTime: expiresAt.toISOString() }),
      });
      return { expiresAt: new Date(vendorShape(Renewed, renewed, WHO).expirationDateTime) };
    },

    async unsubscribe(tenantId, subscriptionId) {
      try {
        await call(tenantId, `subscriptions/${encodeURIComponent(subscriptionId)}`, {
          method: "DELETE",
        });
      } catch (error) {
        if (!(error instanceof PortError && error.code === "not_found")) throw error;
      }
    },

    async notifications(request) {
      // Graph's challenge: the token echoed as plain text within ten seconds.
      const token = new URL(request.url).searchParams.get("validationToken");
      if (token !== null)
        return {
          reply: new Response(token, {
            status: 200,
            headers: { "content-type": "text/plain; charset=utf-8" },
          }),
        };
      return graphNotifications(await request.text());
    },
  };
}
