import {
  boundedFetch,
  type Clock,
  type MeetingPlatformPort,
  PLATFORM_TRANSCRIPT_MAX_BYTES,
  type PlatformMeeting,
  type PlatformMeetingRef,
  type PlatformNotifications,
  type PlatformParticipant,
  type PlatformSummary,
  PortError,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { appToken } from "./token.ts";

/**
 * Teams meeting transcripts through Microsoft Graph (ADR 0018, section 2; docs/deployment-
 * profiles.md, Teams transcripts), as the app itself: an app-only token in the meeting's tenant,
 * which an administrator there consented to and named in an application access policy. One app
 * registration serves the commercial cloud and GCC, whose Graph is the commercial host; GCC High and
 * DoD have one in Azure Government, on their own Graph and sign-in hosts. Copilot's meeting insights
 * exist only in the commercial cloud and GCC, so elsewhere there is no summary to read.
 *
 * Endpoints (graph-rest-1.0): `users/{organizer}/onlineMeetings?$filter=JoinWebUrl eq '...'`,
 * `.../onlineMeetings/{id}/transcripts`, `.../transcripts/{id}/content`,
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

const TIMEOUT_MS = 10_000;
const WHO = "Microsoft Graph";
/** Unattributed WebVTT, which Graph serves when the tenant turned speaker attribution off. */
const UNATTRIBUTED = "application/vnd.microsoft.graph.transcript+text";

type Json = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const object = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});

/** Graph's refusal by status and its error's code, never echoing its message to a person. */
export function graphRefusal({ status, body }: { status: number; body: string }): PortError {
  const said = `${WHO} answered ${status}.`;
  // Kept for the adapter's own retries: the status, and the tenant's switch when it names one.
  const cause = {
    status,
    speakers: body.includes("SpeakerAttributionNotAllowed"),
  };
  const refuse = (code: ConstructorParameters<typeof PortError>[0]) =>
    new PortError(code, said, { cause });
  if (body.includes("GraphAccessToTranscriptsDisabled")) return refuse("blocked_by_policy");
  if (status === 401 || status === 403) return refuse("not_consented");
  if (status === 404) return refuse("not_found");
  if (status === 429) return refuse("rate_limited");
  if (status === 400) return refuse("invalid_input");
  return refuse("provider_error");
}

const causeOf = (error: unknown) =>
  error instanceof PortError
    ? (error.cause as { status?: number; speakers?: boolean } | undefined)
    : undefined;

/** Percent escapes in lowercase, as Teams writes the join links Graph stores. */
const lowerEscapes = (url: string) => url.replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase());

function participant(p: unknown, organizer: boolean): PlatformParticipant | null {
  const user = object(object(object(p).identity).user);
  const id = text(user.id);
  if (!id) return null;
  return {
    platformId: id.toLowerCase(),
    name: text(user.displayName),
    email: text(object(p).upn),
    organizer,
  };
}

function meetingOf(tenantId: string, organizerId: string, m: Json): PlatformMeeting {
  const parts = object(m.participants);
  const attendees = Array.isArray(parts.attendees) ? parts.attendees : [];
  return {
    tenantId,
    organizerId,
    meetingId: String(m.id),
    title: text(m.subject),
    startsAt: text(m.startDateTime),
    endsAt: text(m.endDateTime),
    participants: [
      participant(parts.organizer, true),
      ...attendees.map((a) => participant(a, false)),
    ].filter(
      (p): p is PlatformParticipant => p !== null && (p.organizer || p.platformId !== organizerId),
    ),
  };
}

function summaryOf(insight: Json): PlatformSummary {
  const notes = Array.isArray(insight.meetingNotes) ? insight.meetingNotes.map(object) : [];
  const items = Array.isArray(insight.actionItems) ? insight.actionItems.map(object) : [];
  return {
    id: String(insight.id),
    notes: notes.map((n) => ({
      title: text(n.title) ?? "",
      text: text(n.text) ?? "",
      points: (Array.isArray(n.subpoints) ? n.subpoints.map(object) : []).map((p) => ({
        title: text(p.title) ?? "",
        text: text(p.text) ?? "",
      })),
    })),
    actionItems: items.map((a) => ({
      title: text(a.title) ?? "",
      text: text(a.text) ?? "",
      owner: text(a.ownerDisplayName),
    })),
  };
}

/** Each notification of a Graph post, by its subscription, secret, and change or lifecycle event. */
export function graphNotifications(body: string): PlatformNotifications {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PortError("invalid_input", "The notification is not JSON.");
  }
  const value = object(parsed).value;
  if (!Array.isArray(value)) throw new PortError("invalid_input", "The notification has no value.");
  return {
    items: value.map((v) => {
      const n = object(v);
      const subscriptionId = text(n.subscriptionId);
      if (!subscriptionId)
        throw new PortError("invalid_input", "A notification names no subscription.");
      return {
        subscriptionId,
        clientState: text(n.clientState),
        event: text(n.lifecycleEvent) ?? text(n.changeType) ?? "unknown",
      };
    }),
  };
}

export function graphMeetings(options: GraphMeetingsOptions): MeetingPlatformPort {
  const { cloud } = options;
  const tokens = new Map<string, ReturnType<typeof appToken>>();
  const tokenFor = (tenantId: string) => {
    let held = tokens.get(tenantId);
    if (!held) {
      held = appToken({ ...options, tenantId, scope: `${cloud.graph}/.default` });
      tokens.set(tenantId, held);
    }
    return held;
  };

  /** One call to Graph in the tenant, its body as text; a 401 drops the token and asks once more. */
  async function call(
    tenantId: string,
    path: string,
    init: RequestInit & { maxBytes?: number } = {},
  ): Promise<string> {
    const { maxBytes, ...request } = init;
    const send = async () =>
      boundedFetch(
        `${cloud.graph}/v1.0/${path}`,
        {
          ...request,
          headers: {
            authorization: `Bearer ${await tokenFor(tenantId).get()}`,
            ...(request.body ? { "content-type": "application/json" } : {}),
            ...(request.headers as Record<string, string> | undefined),
          },
        },
        {
          who: WHO,
          timeoutMs: TIMEOUT_MS,
          refusal: graphRefusal,
          ...(maxBytes ? { maxBytes } : {}),
        },
      );
    try {
      return await send();
    } catch (error) {
      if (causeOf(error)?.status !== 401) throw error;
      tokenFor(tenantId).drop();
      return send();
    }
  }
  const getJson = async (tenantId: string, path: string) =>
    object(JSON.parse(await call(tenantId, path)));
  const meetingPath = (ref: PlatformMeetingRef) =>
    `users/${encodeURIComponent(ref.organizerId)}/onlineMeetings/${encodeURIComponent(ref.meetingId)}`;

  async function findByJoinUrl(tenantId: string, organizerId: string, joinUrl: string) {
    const filter = encodeURIComponent(`JoinWebUrl eq '${joinUrl.replace(/'/g, "''")}'`);
    const found = await getJson(
      tenantId,
      `users/${encodeURIComponent(organizerId)}/onlineMeetings?$filter=${filter}`,
    );
    return Array.isArray(found.value) ? (found.value[0] as Json | undefined) : undefined;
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

    async transcripts(ref) {
      const listed = await getJson(ref.tenantId, `${meetingPath(ref)}/transcripts`);
      const value = Array.isArray(listed.value) ? listed.value.map(object) : [];
      return value
        .map((t) => ({
          id: String(t.id),
          createdAt: text(t.createdDateTime) ?? "",
          endsAt: text(t.endDateTime),
        }))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },

    async transcript(ref, id) {
      const path = `${meetingPath(ref)}/transcripts/${encodeURIComponent(id)}/content`;
      const read = (accept: string) =>
        call(ref.tenantId, `${path}?$format=${encodeURIComponent(accept)}`, {
          headers: { accept },
          maxBytes: PLATFORM_TRANSCRIPT_MAX_BYTES,
        });
      try {
        return { body: await read("text/vtt"), speakersWithheld: false };
      } catch (error) {
        // The tenant withholds speakers' names: the same words, unattributed.
        if (!causeOf(error)?.speakers) throw error;
        return { body: await read(UNATTRIBUTED), speakersWithheld: true };
      }
    },

    ...(options.cloudName === "gcc-high" || options.cloudName === "dod"
      ? {}
      : {
          async summary(ref: PlatformMeetingRef) {
            const path = `copilot/${meetingPath(ref)}/aiInsights`;
            try {
              const listed = await getJson(ref.tenantId, path);
              const first = Array.isArray(listed.value) ? object(listed.value.at(-1)) : {};
              if (!text(first.id)) return null;
              return summaryOf(
                await getJson(ref.tenantId, `${path}/${encodeURIComponent(String(first.id))}`),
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
      const made = object(
        JSON.parse(
          await call(ref.tenantId, "subscriptions", {
            method: "POST",
            body: JSON.stringify({
              changeType: "created",
              notificationUrl: to.notificationUrl,
              lifecycleNotificationUrl: to.lifecycleUrl,
              resource: `communications/onlineMeetings/${ref.meetingId}/transcripts`,
              expirationDateTime: to.expiresAt.toISOString(),
              clientState: to.clientState,
            }),
          }),
        ),
      );
      return {
        id: String(made.id),
        resource: String(made.resource),
        expiresAt: new Date(String(made.expirationDateTime)),
      };
    },

    async renew(tenantId, subscriptionId, expiresAt) {
      const renewed = object(
        JSON.parse(
          await call(tenantId, `subscriptions/${encodeURIComponent(subscriptionId)}`, {
            method: "PATCH",
            body: JSON.stringify({ expirationDateTime: expiresAt.toISOString() }),
          }),
        ),
      );
      return { expiresAt: new Date(String(renewed.expirationDateTime)) };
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
      const token = new URL(request.url).searchParams.get("validationToken");
      if (token !== null) return { validation: token };
      return graphNotifications(await request.text());
    },
  };
}
