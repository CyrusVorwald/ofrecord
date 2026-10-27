import { createHash, randomUUID } from "node:crypto";
import type { CalendarEvent, CalendarPort } from "../calendar.ts";
import { PortError } from "../errors.ts";
import type {
  MeetingPlatformPort,
  PlatformEvent,
  PlatformEventKind,
  PlatformJoinLink,
  PlatformMeeting,
  PlatformSummary,
} from "../meeting-platform.ts";

/**
 * A meeting platform held in memory, for the service's tests: meetings by tenant, organizer, and
 * thread, transcripts made when the test says, tenants that withhold names or transcripts, and the
 * subscriptions asked for. It meets the meeting platform contract (meeting-platform.test.ts).
 * Its posts are its own, not Graph's: a challenge is `?challenge=<token>`, answered with the token
 * as plain text, and events are `{ "events": [...] }` in the port's own words, so a service test
 * on it shows the service reads no platform's wire.
 */
export interface MemoryMeeting {
  tenantId: string;
  organizerId: string;
  /** The `19:meeting_...@thread.v2` the join link names. */
  threadId: string;
  meeting: Omit<PlatformMeeting, "tenantId" | "organizerId" | "meetingId">;
  /** Who else was invited, by platform id, whom `participants` does not list (a client's meeting). */
  invitees?: string[];
  transcripts?: { id: string; body: string }[];
  summary?: PlatformSummary;
}

export interface MemoryPlatformSetup {
  meetings: MemoryMeeting[];
  /** Tenants whose policy withholds transcripts from apps. */
  blocked?: string[];
  /** Tenants that withhold speakers' names. */
  withheld?: string[];
  /** Tenants that never consented to the app. */
  unconsented?: string[];
  homeTenant?: string | null;
}

/** The thread a join link names, its escapes undone. */
const threadOf = (joinUrl: string) => {
  const at = joinUrl.indexOf("/l/meetup-join/");
  const [thread] = at < 0 ? [] : joinUrl.slice(at + 15).split("/");
  try {
    return thread ? decodeURIComponent(thread) : null;
  } catch {
    return null;
  }
};

const EVENTS: readonly string[] = [
  "transcript_ready",
  "renew_soon",
  "ended",
  "missed",
] satisfies PlatformEventKind[];

/** An event read from the memory platform's post, or null when it is not one. */
function eventOf(v: unknown): PlatformEvent | null {
  if (typeof v !== "object" || v === null) return null;
  const n = v as Record<string, unknown>;
  if (typeof n.subscriptionId !== "string" || !EVENTS.includes(String(n.kind))) return null;
  return {
    subscriptionId: n.subscriptionId,
    secret: typeof n.secret === "string" ? n.secret : null,
    kind: n.kind as PlatformEventKind,
  };
}

/** A post the memory platform sends to `deliverTo`. */
export const memoryPlatformPost = (body: string, query = "") =>
  new Request(`https://ofrecord.test/platforms/teams/notifications/o${query}`, {
    method: "POST",
    body,
  });

const idOf = (m: MemoryMeeting) => `meeting:${m.tenantId}:${m.threadId}`;
const unattributed = (body: string) => body.replace(/<v [^>]*>|<\/v>/g, "");

export function memoryPlatformFixture(setup: MemoryPlatformSetup) {
  const subscriptions = new Map<
    string,
    { tenantId: string; meetingId: string; secret: string; expiresAt: Date }
  >();
  const calls: string[] = [];
  const meetingOf = (tenantId: string, meetingId: string) => {
    const m = setup.meetings.find((x) => x.tenantId === tenantId && idOf(x) === meetingId);
    if (!m) throw new PortError("not_found", "No such meeting.");
    return m;
  };
  const tenantChecked = (tenantId: string) => {
    if (setup.unconsented?.includes(tenantId))
      throw new PortError("not_consented", "Not consented.");
  };

  const port: MeetingPlatformPort = {
    describe: () => ({
      platform: "teams",
      cloud: "memory",
      summaryProduct: "Microsoft 365 Copilot",
      homeTenant: setup.homeTenant ?? null,
    }),
    async resolve(link: PlatformJoinLink) {
      calls.push(`resolve ${link.tenantId}`);
      tenantChecked(link.tenantId);
      const thread = threadOf(link.joinUrl);
      const m = setup.meetings.find(
        (x) =>
          x.tenantId === link.tenantId &&
          x.organizerId === link.organizerId &&
          x.threadId === thread,
      );
      if (!m) throw new PortError("not_found", "No meeting at that link.");
      return { ...m.meeting, tenantId: m.tenantId, organizerId: m.organizerId, meetingId: idOf(m) };
    },
    async invited(ref, userId) {
      calls.push(`invited ${ref.meetingId}`);
      const m = setup.meetings.find(
        (x) => x.tenantId === ref.tenantId && idOf(x) === ref.meetingId,
      );
      const id = userId.toLowerCase();
      return (
        m !== undefined &&
        (m.organizerId === id ||
          m.meeting.participants.some((p) => p.platformId === id) ||
          (m.invitees ?? []).includes(id))
      );
    },
    async transcripts(ref) {
      calls.push(`transcripts ${ref.meetingId}`);
      tenantChecked(ref.tenantId);
      if (setup.blocked?.includes(ref.tenantId))
        throw new PortError("blocked_by_policy", "Blocked by policy.");
      return (meetingOf(ref.tenantId, ref.meetingId).transcripts ?? []).map((t, i) => ({
        id: t.id,
        createdAt: new Date(Date.UTC(2026, 9, 15, 15, i)).toISOString(),
        endsAt: null,
      }));
    },
    async transcript(ref, id) {
      const t = (meetingOf(ref.tenantId, ref.meetingId).transcripts ?? []).find((x) => x.id === id);
      if (!t) throw new PortError("not_found", "No such transcript.");
      const withheld = setup.withheld?.includes(ref.tenantId) ?? false;
      return { body: withheld ? unattributed(t.body) : t.body, speakersWithheld: withheld };
    },
    async summary(ref) {
      return meetingOf(ref.tenantId, ref.meetingId).summary ?? null;
    },
    async subscribe(ref, to) {
      tenantChecked(ref.tenantId);
      const id = `sub-${randomUUID()}`;
      subscriptions.set(id, {
        tenantId: ref.tenantId,
        meetingId: ref.meetingId,
        secret: to.secret,
        expiresAt: to.expiresAt,
      });
      return { id, expiresAt: to.expiresAt };
    },
    async renew(tenantId, id, expiresAt) {
      const s = subscriptions.get(id);
      if (!s || s.tenantId !== tenantId) throw new PortError("not_found", "No such subscription.");
      s.expiresAt = expiresAt;
      return { expiresAt };
    },
    async unsubscribe(_tenantId, id) {
      subscriptions.delete(id);
    },
    async notifications(request) {
      const token = new URL(request.url).searchParams.get("challenge");
      if (token !== null)
        return { reply: new Response(token, { headers: { "content-type": "text/plain" } }) };
      let body: unknown;
      try {
        body = JSON.parse(await request.text());
      } catch {
        throw new PortError("invalid_input", "Not JSON.");
      }
      const listed = (body as { events?: unknown } | null)?.events;
      if (!Array.isArray(listed)) throw new PortError("invalid_input", "No events.");
      const events = listed.map(eventOf);
      if (events.some((n) => n === null)) throw new PortError("invalid_input", "Not an event.");
      return { events: events as PlatformEvent[] };
    },
  };

  return {
    port,
    calls,
    subscriptions,
    /** A transcript is made for the meeting, as Teams makes one after it ends. */
    transcribe(threadId: string, body: string) {
      const m = setup.meetings.find((x) => x.threadId === threadId);
      if (!m) throw new Error(`No meeting ${threadId}.`);
      m.transcripts = [
        ...(m.transcripts ?? []),
        { id: `t-${(m.transcripts ?? []).length + 1}`, body },
      ];
    },
    /** The post the platform would send for the meeting's subscriptions, each telling `event`. */
    notification(threadId: string, kind: PlatformEventKind = "transcript_ready"): string {
      const m = setup.meetings.find((x) => x.threadId === threadId);
      const events = [...subscriptions.entries()]
        .filter(([, s]) => m && s.meetingId === idOf(m))
        .map(([id, s]): PlatformEvent => ({ subscriptionId: id, secret: s.secret, kind }));
      return JSON.stringify({ events });
    },
  };
}

/** A calendar held in memory: one account, its events, and the codes and grants it issued. */
export function memoryCalendarFixture(
  provider: string,
  account: string,
  events: CalendarEvent[],
): {
  port: CalendarPort;
  code(verifier: string, redirectUri: string): string;
  signIn(authorizeUrl: string): string;
} {
  const codes = new Map<string, { challenge: string; redirectUri: string }>();
  const grants = new Set<string>();
  const port: CalendarPort = {
    provider,
    scopes: ["Calendars.Read"],
    authorizeUrl({ state, challenge, redirectUri }) {
      const url = new URL(`https://login.example.test/${provider}/authorize`);
      url.search = new URLSearchParams({
        response_type: "code",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        redirect_uri: redirectUri,
      }).toString();
      return url.toString();
    },
    async exchange({ code, verifier, redirectUri }) {
      const asked = codes.get(code);
      codes.delete(code);
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (asked?.challenge !== challenge || asked.redirectUri !== redirectUri)
        throw new PortError("invalid_input", "The code is not this provider's.");
      const refreshToken = `refresh-${randomUUID()}`;
      grants.add(refreshToken);
      return { account, refreshToken, scopes: ["Calendars.Read"] };
    },
    async events({ grant, from, to }) {
      if (!grants.has(grant.refreshToken))
        throw new PortError("access_revoked", "The grant ended.");
      // Each read rotates the refresh token and ends the one it replaced, as Entra may.
      grants.delete(grant.refreshToken);
      const next = `refresh-${randomUUID()}`;
      grants.add(next);
      grant.rotated?.(next);
      const overlaps = events.filter(
        (e) => e.endsAt > from.toISOString() && e.startsAt < to.toISOString(),
      );
      return [...overlaps].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    },
  };
  return {
    port,
    /** The code the provider's page sends back to a browser it sent there, for its challenge. */
    signIn(authorizeUrl) {
      const asked = new URL(authorizeUrl).searchParams;
      const code = `code-${randomUUID()}`;
      codes.set(code, {
        challenge: asked.get("code_challenge") ?? "",
        redirectUri: asked.get("redirect_uri") ?? "",
      });
      return code;
    },
    /** The code the provider's page would send back for `verifier`, as a browser's return. */
    code(verifier, redirectUri) {
      const code = `code-${randomUUID()}`;
      codes.set(code, {
        challenge: createHash("sha256").update(verifier).digest("base64url"),
        redirectUri,
      });
      return code;
    },
  };
}
