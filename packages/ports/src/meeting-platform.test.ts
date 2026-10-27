import {
  calendarContract,
  meetingPlatformContract,
  memoryCalendarFixture,
  memoryPlatformFixture,
  memoryPlatformPost,
} from "./testing/index.ts";

/** The in-memory platform and calendar the service's tests use meet the ports' contracts. */
const tenant = "00000000-0000-4000-8000-0000000000bb";
const organizer = "1f0c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5";
const link = (tenantId: string, thread: string) => ({
  tenantId,
  organizerId: organizer,
  joinUrl: `https://teams.microsoft.com/l/meetup-join/${encodeURIComponent(thread)}/0`,
});
/** Invited from the Teams client to the transcribed meeting, so Graph lists no attendee for them. */
const invitee = "5e5e5e5e-0000-4000-8000-000000000005";
const meeting = (tenantId: string, threadId: string, transcribed: boolean) => ({
  tenantId,
  organizerId: organizer,
  threadId,
  ...(transcribed ? { invitees: [invitee] } : {}),
  ...(transcribed
    ? {
        summary: {
          id: "summary-1",
          notes: [{ title: "Budget", text: "A second quote is due.", points: [] }],
          actionItems: [],
        },
      }
    : {}),
  meeting: {
    title: "Risk review",
    startsAt: "2026-10-15T14:00:00Z",
    endsAt: "2026-10-15T14:30:00Z",
    participants: [{ platformId: organizer, name: "Rowan Reviewer", email: null, organizer: true }],
  },
  transcripts: transcribed
    ? [
        {
          id: "t-1",
          body: "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<v Rowan Reviewer>Hello.</v>\n",
        },
      ]
    : [],
});

meetingPlatformContract("memory platform", () => {
  const blocked = "7e6d5c4b-3a29-4180-9f8e-7d6c5b4a3928";
  const withheld = "9a1c3f2e-5b7d-4e8a-9c0b-1d2e3f4a5b6c";
  const unconsented = "4b3a2918-0716-4554-8433-221100ffeedd";
  const f = memoryPlatformFixture({
    meetings: [
      meeting(tenant, "19:meeting_a@thread.v2", true),
      meeting(tenant, "19:meeting_b@thread.v2", false),
      meeting(withheld, "19:meeting_c@thread.v2", true),
      meeting(blocked, "19:meeting_d@thread.v2", false),
    ],
    blocked: [blocked],
    withheld: [withheld],
    unconsented: [unconsented],
  });
  return {
    port: f.port,
    meetings: {
      transcribed: link(tenant, "19:meeting_a@thread.v2"),
      untranscribed: link(tenant, "19:meeting_b@thread.v2"),
      withheld: link(withheld, "19:meeting_c@thread.v2"),
      blocked: link(blocked, "19:meeting_d@thread.v2"),
      unknown: link(tenant, "19:meeting_z@thread.v2"),
      unconsented: link(unconsented, "19:meeting_a@thread.v2"),
    },
    people: { invitee, stranger: "6f6f6f6f-0000-4000-8000-000000000006" },
    deliverTo: "https://ofrecord.test/platforms/teams/notifications/o",
    challenge: () => ({
      request: memoryPlatformPost("", "?challenge=c-1"),
      reply: { status: 200, type: "text/plain", body: "c-1" },
    }),
    notification: (events) => memoryPlatformPost(JSON.stringify({ events })),
    malformed: () => [
      memoryPlatformPost("{}"),
      memoryPlatformPost("not json"),
      memoryPlatformPost(JSON.stringify({ events: [{ subscriptionId: "s", kind: "created" }] })),
    ],
  };
});

calendarContract("memory calendar", () => {
  const verifier = "memory-verifier-of-at-least-forty-three-characters";
  const redirectUri = "https://ofrecord.test/api/v1/calendar/callback";
  const f = memoryCalendarFixture("microsoft", "reviewer@example.com", [
    {
      id: "e1",
      title: "Risk review",
      startsAt: "2026-10-16T14:00:00.000Z",
      endsAt: "2026-10-16T14:30:00.000Z",
      allDay: false,
      joinUrl: "https://teams.microsoft.com/l/meetup-join/x/0",
      attendees: [],
    },
    // Outside the contract's range, so it must not be read.
    {
      id: "later",
      title: "Quarterly close",
      startsAt: "2027-03-01T15:00:00.000Z",
      endsAt: "2027-03-01T16:00:00.000Z",
      allDay: false,
      joinUrl: null,
      attendees: [],
    },
  ]);
  return {
    port: f.port,
    code: f.code(verifier, redirectUri),
    verifier,
    redirectUri,
    revokedRefreshToken: "gone",
  };
});
