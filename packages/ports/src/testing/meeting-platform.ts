import { describe, expect, it } from "vitest";
import type { CalendarPort } from "../calendar.ts";
import { isPortError, type PortErrorCode } from "../errors.ts";
import type {
  MeetingPlatformPort,
  PlatformEvent,
  PlatformJoinLink,
  PlatformNotifications,
} from "../meeting-platform.ts";
import { readWebVtt } from "../transcription.ts";

/**
 * What the meeting platform contract runs against: the adapter pointed at a stand-in for the
 * platform, the join links of the meetings the stand-in holds, and the requests the platform posts
 * to OfRecord's address, each built in the platform's own form (Graph's `validationToken` and
 * `value[]`, Zoom's `endpoint.url_validation`), so the contract itself writes no platform's wire.
 */
export interface MeetingPlatformFixture {
  port: MeetingPlatformPort;
  meetings: {
    /** A meeting with one transcript, its speakers named. */
    transcribed: PlatformJoinLink;
    /** A meeting nobody transcribed yet. */
    untranscribed: PlatformJoinLink;
    /** A meeting in a tenant that withholds speakers' names. */
    withheld: PlatformJoinLink;
    /** A meeting in a tenant whose policy withholds transcripts from apps. */
    blocked: PlatformJoinLink;
    /** A link to no meeting the platform knows. */
    unknown: PlatformJoinLink;
    /** A meeting in a tenant that never consented to the app. */
    unconsented: PlatformJoinLink;
  };
  /** Of the transcribed meeting: one invited to it, and one who was not, by platform id. */
  people: { invitee: string; stranger: string };
  /** An address that answers the platform's challenge, for a subscription to name. */
  deliverTo: string;
  /**
   * The platform's challenge to an address it is told to post to, and the reply it takes: its
   * status, media type, and body.
   */
  challenge(): { request: Request; reply: { status: number; type: string; body: string } };
  /** A post of these events, in the platform's words and form. */
  notification(events: PlatformEvent[]): Request;
  /** Posts the platform never sends: a body not of its shape, and one that is not JSON. */
  malformed(): Request[];
  close?(): Promise<void>;
}

const refusal = async (p: Promise<unknown>): Promise<PortErrorCode | "none"> => {
  try {
    await p;
    return "none";
  } catch (error) {
    if (isPortError(error)) return error.code;
    throw error;
  }
};

export function meetingPlatformContract(
  name: string,
  make: () => MeetingPlatformFixture | Promise<MeetingPlatformFixture>,
) {
  const withFixture = (fn: (f: MeetingPlatformFixture) => Promise<void>) => async () => {
    const f = await make();
    try {
      await fn(f);
    } finally {
      await f.close?.();
    }
  };
  const resolved = async (f: MeetingPlatformFixture, link: PlatformJoinLink) => {
    const m = await f.port.resolve(link);
    return { tenantId: m.tenantId, organizerId: m.organizerId, meetingId: m.meetingId };
  };

  describe(`${name}: meeting platform contract`, () => {
    it(
      "finds the meeting a join link names, its organizer first among who was invited",
      withFixture(async (f) => {
        const link = f.meetings.transcribed;
        const m = await f.port.resolve(link);
        expect(m.tenantId).toBe(link.tenantId);
        expect(m.organizerId).toBe(link.organizerId);
        expect(m.meetingId).not.toBe("");
        expect(m.participants[0]).toMatchObject({ platformId: link.organizerId, organizer: true });
        expect(m.participants.filter((p) => p.organizer)).toHaveLength(1);
        expect(await refusal(f.port.resolve(f.meetings.unknown))).toBe("not_found");
        expect(await refusal(f.port.resolve(f.meetings.unconsented))).toBe("not_consented");
      }),
    );

    it(
      "says the organizer and an invitee were invited, and a stranger was not (service E-1)",
      withFixture(async (f) => {
        const ref = await resolved(f, f.meetings.transcribed);
        expect(await f.port.invited(ref, ref.organizerId)).toBe(true);
        expect(await f.port.invited(ref, f.people.invitee)).toBe(true);
        expect(await f.port.invited(ref, f.people.stranger)).toBe(false);
      }),
    );

    it(
      "reads the summary the platform made of a meeting, where it makes one, and none of one it did not",
      withFixture(async (f) => {
        if (!f.port.summary) return;
        const made = await f.port.summary(await resolved(f, f.meetings.transcribed));
        expect(made?.id).toBeTruthy();
        expect(made?.notes.length).toBeGreaterThan(0);
        expect(await f.port.summary(await resolved(f, f.meetings.untranscribed))).toBeNull();
      }),
    );

    it(
      "lists a transcript and fetches it as WebVTT with its speakers named",
      withFixture(async (f) => {
        const ref = await resolved(f, f.meetings.transcribed);
        const [first, ...rest] = await f.port.transcripts(ref);
        expect(rest).toEqual([]);
        if (!first) throw new Error("The recording holds a transcript.");
        const { body, speakersWithheld } = await f.port.transcript(ref, first.id);
        expect(speakersWithheld).toBe(false);
        const cues = readWebVtt(body);
        expect(cues.length).toBeGreaterThan(0);
        expect(cues.every((c) => c.voice)).toBe(true);
      }),
    );

    it(
      "lists none until the platform made one, and says when names or transcripts are withheld",
      withFixture(async (f) => {
        expect(await f.port.transcripts(await resolved(f, f.meetings.untranscribed))).toEqual([]);
        const withheld = await resolved(f, f.meetings.withheld);
        const [t] = await f.port.transcripts(withheld);
        if (!t) throw new Error("The recording holds a transcript.");
        const read = await f.port.transcript(withheld, t.id);
        expect(read.speakersWithheld).toBe(true);
        expect(readWebVtt(read.body).every((c) => c.voice === null)).toBe(true);
        const blocked = await resolved(f, f.meetings.blocked);
        expect(await refusal(f.port.transcripts(blocked))).toBe("blocked_by_policy");
      }),
    );

    it(
      "subscribes, renews, and ends a subscription, ending one already gone quietly",
      withFixture(async (f) => {
        const ref = await resolved(f, f.meetings.untranscribed);
        const expiresAt = new Date(Date.now() + 2 * 86_400_000);
        const sub = await f.port.subscribe(ref, {
          deliverTo: f.deliverTo,
          secret: "s3cret-state",
          expiresAt,
        });
        expect(sub.id).not.toBe("");
        expect(Math.abs(sub.expiresAt.getTime() - expiresAt.getTime())).toBeLessThan(60_000);
        const later = new Date(expiresAt.getTime() + 86_400_000);
        expect((await f.port.renew(ref.tenantId, sub.id, later)).expiresAt.getTime()).toBe(
          later.getTime(),
        );
        await f.port.unsubscribe(ref.tenantId, sub.id);
        await f.port.unsubscribe(ref.tenantId, sub.id);
        expect(await refusal(f.port.renew(ref.tenantId, sub.id, later))).toBe("not_found");
      }),
    );

    it(
      "answers the platform's challenge as it asks, and reads each event in the product's words with its secret",
      withFixture(async (f) => {
        const { request, reply } = f.challenge();
        const answered = await f.port.notifications(request);
        if (!("reply" in answered)) throw new Error("The challenge was read as events.");
        expect(answered.reply.status).toBe(reply.status);
        expect(answered.reply.headers.get("content-type")).toContain(reply.type);
        expect(await answered.reply.text()).toBe(reply.body);
        const events: PlatformEvent[] = [
          { subscriptionId: "sub-1", secret: "s3cret-state", kind: "transcript_ready" },
          { subscriptionId: "sub-2", secret: null, kind: "ended" },
          { subscriptionId: "sub-3", secret: "s3cret-state", kind: "renew_soon" },
          { subscriptionId: "sub-4", secret: "s3cret-state", kind: "missed" },
        ];
        const read: PlatformNotifications = await f.port.notifications(f.notification(events));
        expect(read).toEqual({ events });
      }),
    );

    it(
      "refuses a post that is not the platform's shape",
      withFixture(async (f) => {
        const posts = f.malformed();
        expect(posts.length).toBeGreaterThan(0);
        for (const post of posts)
          expect(await refusal(f.port.notifications(post))).toBe("invalid_input");
      }),
    );
  });
}

/** What the calendar contract runs against: the adapter on a stand-in for the provider. */
export interface CalendarFixture {
  port: CalendarPort;
  /** A code the stand-in issued for `verifier` and `redirectUri`. */
  code: string;
  verifier: string;
  redirectUri: string;
  /** A refresh token the stand-in no longer honours. */
  revokedRefreshToken: string;
  close?(): Promise<void>;
}

export function calendarContract(
  name: string,
  make: () => CalendarFixture | Promise<CalendarFixture>,
) {
  const withFixture = (fn: (f: CalendarFixture) => Promise<void>) => async () => {
    const f = await make();
    try {
      await fn(f);
    } finally {
      await f.close?.();
    }
  };

  describe(`${name}: calendar contract`, () => {
    it(
      "asks the provider for a read-only grant with PKCE and the state given",
      withFixture(async (f) => {
        const url = new URL(
          f.port.authorizeUrl({ state: "st-1", challenge: "ch-1", redirectUri: f.redirectUri }),
        );
        expect(url.protocol).toMatch(/^https?:$/);
        expect(url.searchParams.get("state")).toBe("st-1");
        expect(url.searchParams.get("code_challenge")).toBe("ch-1");
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
        expect(url.searchParams.get("redirect_uri")).toBe(f.redirectUri);
        expect(url.searchParams.get("response_type")).toBe("code");
        for (const scope of f.port.scopes)
          expect(scope).toMatch(/read|Read|offline_access|openid|email|profile/);
      }),
    );

    it(
      "takes the code for a grant, and refuses a code it did not issue",
      withFixture(async (f) => {
        const grant = await f.port.exchange({
          code: f.code,
          verifier: f.verifier,
          redirectUri: f.redirectUri,
        });
        expect(grant.account).toContain("@");
        expect(grant.refreshToken).not.toBe("");
        expect(
          await refusal(
            f.port.exchange({ code: "forged", verifier: f.verifier, redirectUri: f.redirectUri }),
          ),
        ).toBe("invalid_input");
      }),
    );

    it(
      "reads the events that overlap a range, by start, and says when the grant ended",
      withFixture(async (f) => {
        const granted = await f.port.exchange({
          code: f.code,
          verifier: f.verifier,
          redirectUri: f.redirectUri,
        });
        const grant = { refreshToken: granted.refreshToken };
        // The fixture holds an event outside the range too, which must not appear.
        const from = new Date("2026-10-15T00:00:00Z");
        const to = new Date("2026-10-29T00:00:00Z");
        const events = await f.port.events({ grant, from, to });
        expect(events.length).toBeGreaterThan(0);
        const starts = events.map((e) => e.startsAt);
        expect([...starts].sort()).toEqual(starts);
        for (const e of events) {
          expect(new Date(e.endsAt).getTime()).toBeGreaterThan(from.getTime());
          expect(new Date(e.startsAt).getTime()).toBeLessThan(to.getTime());
          expect(new Date(e.endsAt).getTime()).toBeGreaterThanOrEqual(
            new Date(e.startsAt).getTime(),
          );
          expect(e.joinUrl === null || e.joinUrl.startsWith("https://")).toBe(true);
        }
        const ended = { refreshToken: f.revokedRefreshToken };
        expect(await refusal(f.port.events({ grant: ended, from, to }))).toBe("access_revoked");
      }),
    );

    it(
      "tells the grant each refresh token the provider rotated to, so the next read with it works",
      withFixture(async (f) => {
        const granted = await f.port.exchange({
          code: f.code,
          verifier: f.verifier,
          redirectUri: f.redirectUri,
        });
        const heard: string[] = [];
        const grant = {
          refreshToken: granted.refreshToken,
          rotated(next: string) {
            heard.push(next);
            grant.refreshToken = next;
          },
        };
        const from = new Date("2026-10-15T00:00:00Z");
        const to = new Date("2026-10-29T00:00:00Z");
        await f.port.events({ grant, from, to });
        await f.port.events({ grant, from, to });
        expect(heard.every((t) => t !== "")).toBe(true);
        expect(grant.refreshToken).toBe(heard.at(-1) ?? granted.refreshToken);
      }),
    );
  });
}
