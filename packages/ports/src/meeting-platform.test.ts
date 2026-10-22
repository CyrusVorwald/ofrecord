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
const meeting = (tenantId: string, threadId: string, transcribed: boolean) => ({
  tenantId,
  organizerId: organizer,
  threadId,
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
  const f = memoryPlatformFixture({
    meetings: [
      meeting(tenant, "19:meeting_a@thread.v2", true),
      meeting(tenant, "19:meeting_b@thread.v2", false),
      meeting(withheld, "19:meeting_c@thread.v2", true),
      meeting(blocked, "19:meeting_d@thread.v2", false),
    ],
    blocked: [blocked],
    withheld: [withheld],
  });
  return {
    port: f.port,
    meetings: {
      transcribed: link(tenant, "19:meeting_a@thread.v2"),
      untranscribed: link(tenant, "19:meeting_b@thread.v2"),
      withheld: link(withheld, "19:meeting_c@thread.v2"),
      blocked: link(blocked, "19:meeting_d@thread.v2"),
      unknown: link(tenant, "19:meeting_z@thread.v2"),
    },
    deliverTo: "https://ofrecord.test/platforms/teams/notifications/o",
    challenge: () => ({
      request: memoryPlatformPost("", "?challenge=c-1"),
      reply: { status: 200, type: "text/plain", body: "c-1" },
    }),
    notification: (notices) => memoryPlatformPost(JSON.stringify({ notices })),
    malformed: () => [
      memoryPlatformPost("{}"),
      memoryPlatformPost("not json"),
      memoryPlatformPost(JSON.stringify({ notices: [{ subscriptionId: "s", event: "created" }] })),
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
      joinUrl: "https://teams.microsoft.com/l/meetup-join/x/0",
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
