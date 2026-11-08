import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { type PlatformEvent, PortError, readWebVtt } from "@ofrecord/ports";
import {
  calendarContract,
  meetingPlatformContract,
  replayExchanges,
  serve,
  vendorExchanges,
} from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { microsoftCalendar } from "./calendar.ts";
import { clouds } from "./cloud.ts";
import { FAKE_TEAMS_PATH, fakeTeams } from "./fake.ts";
import { REVOKED_REFRESH_TOKEN } from "./fake-graph.ts";
import { graphMeetings, graphNotifications, graphRefusal } from "./meetings.ts";

/**
 * The Graph meetings adapter and the Outlook calendar against the fake Teams, which answers from
 * the Graph responses drafted from Microsoft's reference in `drafted-graph/`; no tenant is signed in to and no meeting is
 * recorded.
 */
const APP_ID = "00000000-0000-4000-8000-0000000000aa";
const clock = { now: () => new Date() };
/** A tenant whose administrator never consented to the app. */
const UNCONSENTED = "4b3a2918-0716-4554-8433-221100ffeedd";

let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeTeams>;
/** Answers Graph's validation challenge, as OfRecord's notification address does. */
let receiver: Awaited<ReturnType<typeof serve>>;
/** How many Graph reads are answered 401 before the fake answers, and how often a token was asked. */
let graphRefusals = 0;
let tokenAsks = 0;
/** Graph answers given in place of the fake's, in order, and the Graph paths asked meanwhile. */
let graphAnswers: Response[] = [];
let graphAsked: string[] = [];

beforeAll(async () => {
  receiver = await serve(async (request) => {
    const token = new URL(request.url).searchParams.get("validationToken");
    return new Response(token ?? "", { status: token === null ? 202 : 200 });
  });
  let handle: (r: Request) => Promise<Response> = async () => new Response(null, { status: 503 });
  const served = await serve((request) => handle(request));
  server = served.server;
  origin = served.origin;
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  fake.graph.withdrawConsent(UNCONSENTED);
  handle = async (request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/oauth2/v2.0/token")) tokenAsks += 1;
    else if (path.includes("/v1.0/") && graphAnswers.length) {
      graphAsked.push(`${path}${new URL(request.url).search}`);
      return graphAnswers.shift() as Response;
    } else if (path.includes("/v1.0/") && graphRefusals > 0) {
      graphRefusals -= 1;
      return new Response(null, { status: 401 });
    }
    return fake.surface.fetch(request);
  };
});
afterAll(async () => {
  for (const s of [server, receiver.server])
    await new Promise<void>((done) => s.close(() => done()));
});

const port = () =>
  graphMeetings({
    cloud: fake.cloud,
    cloudName: "local",
    appId: APP_ID,
    appSecret: "secret",
    clock,
  });

/** A post Graph makes to OfRecord's notification address. */
const graphPost = (body: string, query = "") =>
  new Request(`https://ofrecord.test/platforms/teams/notifications/o${query}`, {
    method: "POST",
    body,
  });

/**
 * An event as Graph posts it (graph-rest-1.0 changeNotification, and the lifecycle events of
 * change-notifications-lifecycle-events): a change carries `changeType` and its resource, a
 * lifecycle event `lifecycleEvent` and none.
 */
const graphNotification = (n: PlatformEvent) => {
  const said = { subscriptionId: n.subscriptionId, clientState: n.secret };
  if (n.kind === "transcript_ready")
    return {
      ...said,
      changeType: "created",
      resource: "communications/onlineMeetings('m')/transcripts('t')",
    };
  const lifecycle = {
    renew_soon: "reauthorizationRequired",
    ended: "subscriptionRemoved",
  } as const;
  return { ...said, lifecycleEvent: n.kind === "missed" ? "missed" : lifecycle[n.kind] };
};

meetingPlatformContract("graph meetings on the recording", () => ({
  port: port(),
  meetings: {
    transcribed: fake.graph.joinUrl("transcribed"),
    untranscribed: fake.graph.joinUrl("untranscribed"),
    withheld: fake.graph.joinUrl("withheld"),
    blocked: fake.graph.joinUrl("blocked"),
    unknown: {
      ...fake.graph.joinUrl("transcribed"),
      organizerId: "0f0f0f0f-0000-4000-8000-000000000404",
    },
    unconsented: { ...fake.graph.joinUrl("transcribed"), tenantId: UNCONSENTED },
  },
  // The recording's attendee of the transcribed meeting, and an object id in no meeting.
  people: {
    invitee: "2a1b0c9d-8e7f-4a6b-9c5d-4e3f2a1b0c9d",
    stranger: "0f0f0f0f-0000-4000-8000-000000000404",
  },
  deliverTo: `${receiver.origin}/notify`,
  // Graph's own challenge: a validationToken query, echoed as plain text.
  challenge: () => ({
    request: graphPost("", "?validationToken=Validation%3A%20Testing%20client%20application"),
    reply: { status: 200, type: "text/plain", body: "Validation: Testing client application" },
  }),
  notification: (events) => graphPost(JSON.stringify({ value: events.map(graphNotification) })),
  malformed: () => [
    graphPost("{}"),
    graphPost("not json"),
    graphPost(JSON.stringify({ value: [{ clientState: "x", changeType: "created" }] })),
  ],
}));

const verifier = "a-verifier-of-at-least-forty-three-characters-long-xyz";
const challenge = createHash("sha256").update(verifier).digest("base64url");

calendarContract("outlook calendar on the recording", async () => {
  const calendar = microsoftCalendar({ cloud: fake.cloud, appId: APP_ID, appSecret: "secret" });
  const redirectUri = `${origin}/api/v1/calendar/callback`;
  // The fake's sign-in page passes a work account at once, as a signed-in browser would.
  const signedIn = await fetch(calendar.authorizeUrl({ state: "s", challenge, redirectUri }), {
    redirect: "manual",
  });
  const code = new URL(signedIn.headers.get("location") ?? "").searchParams.get("code") ?? "";
  return {
    port: calendar,
    code,
    verifier,
    redirectUri,
    revokedRefreshToken: REVOKED_REFRESH_TOKEN,
  };
});

describe("the outlook calendar", () => {
  it("reads every page of a calendar view Graph pages, following its next link on Graph's host alone", async () => {
    const calendar = microsoftCalendar({ cloud: fake.cloud, appId: APP_ID, appSecret: "secret" });
    const redirectUri = `${origin}/api/v1/calendar/callback`;
    const signedIn = await fetch(calendar.authorizeUrl({ state: "s", challenge, redirectUri }), {
      redirect: "manual",
    });
    const code = new URL(signedIn.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const { refreshToken } = await calendar.exchange({ code, verifier, redirectUri });
    const grant = {
      refreshToken,
      rotated(next: string) {
        grant.refreshToken = next;
      },
    };
    const event = (id: string, hour: number) => ({
      id,
      subject: id,
      start: { dateTime: `2026-10-23T${hour}:00:00.0000000`, timeZone: "UTC" },
      end: { dateTime: `2026-10-23T${hour}:30:00.0000000`, timeZone: "UTC" },
    });
    const next = `${fake.cloud.graph}/v1.0/me/calendarView?$skiptoken=page-2`;
    graphAnswers = [
      Response.json({ value: [event("first-page", 10)], "@odata.nextLink": next }),
      Response.json({ value: [event("second-page", 11)] }),
    ];
    graphAsked = [];
    const range = { from: new Date("2026-10-23T00:00:00Z"), to: new Date("2026-10-24T00:00:00Z") };
    const events = await calendar.events({ grant, ...range });
    expect(events.map((e) => e.id)).toEqual(["first-page", "second-page"]);
    expect(graphAsked.at(-1)).toBe(`${new URL(next).pathname}?$skiptoken=page-2`);
    graphAnswers = [
      Response.json({
        value: [],
        "@odata.nextLink": "https://elsewhere.example/v1.0/me/calendarView",
      }),
    ];
    await expect(calendar.events({ grant, ...range })).rejects.toMatchObject({
      code: "provider_error",
    });
  });
});

describe("the outlook calendar's events", () => {
  // Diff review 4: an event Graph answers with no start or end it can read has no place on a
  // calendar, and an answer's instants are RFC 3339 (quality schemas A-17).
  it("leaves out an event with no start or end it can read", async () => {
    const calendar = microsoftCalendar({ cloud: fake.cloud, appId: APP_ID, appSecret: "secret" });
    const redirectUri = `${origin}/api/v1/calendar/callback`;
    const signedIn = await fetch(calendar.authorizeUrl({ state: "s", challenge, redirectUri }), {
      redirect: "manual",
    });
    const code = new URL(signedIn.headers.get("location") ?? "").searchParams.get("code") ?? "";
    const { refreshToken } = await calendar.exchange({ code, verifier, redirectUri });
    const at = (dateTime: string) => ({ dateTime, timeZone: "UTC" });
    graphAnswers = [
      Response.json({
        value: [
          {
            id: "kept",
            start: at("2026-10-23T10:00:00.0000000"),
            end: at("2026-10-23T10:30:00.0000000"),
          },
          { id: "no-start", end: at("2026-10-23T10:30:00.0000000") },
          { id: "no-end", start: at("2026-10-23T10:00:00.0000000") },
          { id: "not-a-time", start: at("soon"), end: at("2026-10-23T10:30:00.0000000") },
        ],
      }),
    ];
    const range = { from: new Date("2026-10-23T00:00:00Z"), to: new Date("2026-10-24T00:00:00Z") };
    const events = await calendar.events({ grant: { refreshToken }, ...range });
    expect(events.map((e) => e.id)).toEqual(["kept"]);
  });
});

describe("graph meetings", () => {
  it("finds a meeting by the link as pasted, whatever the case of its escapes", async () => {
    const link = fake.graph.joinUrl("transcribed");
    const upper = {
      ...link,
      joinUrl: link.joinUrl.replace(/%[0-9a-f]{2}/g, (e) => e.toUpperCase()),
    };
    const m = await port().resolve(upper);
    expect(m.title).toBe("Risk review with Ferncliff");
    expect(m.participants.map((p) => [p.name, p.email, p.organizer])).toEqual([
      ["Rowan Reviewer", "reviewer@example.com", true],
      ["Ada Approver", "approver@example.com", false],
    ]);
  });

  it("reads Copilot's notes and action items apart from the transcript", async () => {
    const graph = port();
    const m = await graph.resolve(fake.graph.joinUrl("transcribed"));
    const summary = await graph.summary?.(m);
    expect(summary).toMatchObject({
      id: "aiinsight-ferncliff-1",
      notes: [{ title: "Budget and second quote", points: [{ title: "Policy" }] }],
      actionItems: [{ title: "Send second quote", owner: "Ada Approver" }],
    });
    const none = await graph.resolve(fake.graph.joinUrl("untranscribed"));
    expect(await graph.summary?.(none)).toBeNull();
  });

  it("asks for a new app token once after Graph answers 401, and refuses a second 401", async () => {
    const graph = port();
    const link = fake.graph.joinUrl("transcribed");
    await graph.resolve(link);
    tokenAsks = 0;
    graphRefusals = 1;
    expect((await graph.resolve(link)).title).toBe("Risk review with Ferncliff");
    expect(tokenAsks).toBe(1);
    graphRefusals = 2;
    await expect(graph.resolve(link)).rejects.toMatchObject({ code: "not_consented", status: 401 });
    expect(tokenAsks).toBe(2);
    graphRefusals = 0;
  });

  it("has no summary in GCC High and DoD, where Copilot's insights are not served", () => {
    for (const cloudName of ["gcc-high", "dod"]) {
      const at = graphMeetings({
        cloud: clouds[cloudName as "dod"],
        cloudName,
        appId: APP_ID,
        appSecret: "x",
        clock,
      });
      expect(at.summary).toBeUndefined();
      expect(at.describe().summaryProduct).toBeNull();
    }
    expect(port().describe()).toEqual({
      platform: "teams",
      cloud: "local",
      summaryProduct: "Microsoft 365 Copilot",
      homeTenant: null,
    });
  });

  it("is told of a transcript made later, with the secret it subscribed with", async () => {
    const graph = port();
    const m = await graph.resolve(fake.graph.joinUrl("untranscribed"));
    const heard: string[] = [];
    let listen: (r: Request) => Promise<Response> = async () => new Response();
    const listener = await serve((r) => listen(r));
    listen = async (request) => {
      const read = await graph.notifications(request);
      if ("reply" in read) return read.reply;
      for (const n of read.events) heard.push(`${n.kind}:${n.secret}`);
      return new Response(null, { status: 202 });
    };
    try {
      await graph.subscribe(m, {
        deliverTo: `${listener.origin}/notify`,
        secret: "state-1",
        expiresAt: new Date(Date.now() + 86_400_000),
      });
      const made = await fetch(`${origin}${FAKE_TEAMS_PATH}/graph-control/transcribe`, {
        method: "POST",
        body: JSON.stringify({ meeting: "untranscribed" }),
      });
      expect(((await made.json()) as { told: number[] }).told).toEqual([202]);
      expect(heard).toEqual(["transcript_ready:state-1"]);
      expect(await graph.transcripts(m)).toHaveLength(1);
    } finally {
      await new Promise<void>((done) => listener.server.close(() => done()));
    }
  });

  it("tells Graph's refusals apart by status and the tenant's switch, never by its words", () => {
    const code = (status: number, body = "") => graphRefusal({ status, text: () => body });
    expect(code(403, '{"error":{"innerError":{"code":"GraphAccessToTranscriptsDisabled"}}}')).toBe(
      "blocked_by_policy",
    );
    expect(code(403, "No application access policy")).toBe("not_consented");
    expect(code(401)).toBe("not_consented");
    expect(code(404)).toBe("not_found");
    expect(code(429)).toBe("rate_limited");
    expect(code(500)).toBe("provider_error");
  });

  it("names Graph's refusal by its status alone, never by the words it sent", async () => {
    graphAnswers = [new Response('{"error":{"message":"secret words MARK-77"}}', { status: 403 })];
    const error = await port()
      .resolve(fake.graph.joinUrl("transcribed"))
      .catch((e) => e);
    expect(error).toMatchObject({ code: "not_consented", status: 403 });
    expect(error.message).toBe("The Microsoft Graph API answered 403.");
  });

  it("reads the newest Copilot insight by when it was made, whatever order Graph lists them in", async () => {
    const graph = port();
    const m = await graph.resolve(fake.graph.joinUrl("transcribed"));
    graphAnswers = [
      Response.json({
        value: [
          { id: "aiinsight-earlier", createdDateTime: "2026-10-15T09:00:00Z" },
          { id: "aiinsight-ferncliff-1", createdDateTime: "2026-10-15T14:42:10Z" },
          { id: "aiinsight-earliest", createdDateTime: "2026-10-14T09:00:00Z" },
        ],
      }),
    ];
    expect((await graph.summary?.(m))?.id).toBe("aiinsight-ferncliff-1");
  });

  it("refuses an answer that lacks a field the adapter relies on as provider_error, never as an Invalid Date", async () => {
    const graph = port();
    const m = await graph.resolve(fake.graph.joinUrl("transcribed"));
    graphAnswers = [Response.json({ id: "subscription-1" }, { status: 201 })];
    const to = { deliverTo: "https://ofrecord.test/n", secret: "s", expiresAt: new Date() };
    await expect(graph.subscribe(m, to)).rejects.toMatchObject({ code: "provider_error" });
    graphAnswers = [Response.json({ value: [{ subject: "No id" }] })];
    await expect(graph.resolve(fake.graph.joinUrl("transcribed"))).rejects.toMatchObject({
      code: "provider_error",
      message: "The Microsoft Graph API answered a body OfRecord cannot read.",
    });
  });

  it("refuses a notification that names no subscription", () => {
    expect(() => graphNotifications('{"value":[{"clientState":"x"}]}')).toThrow(PortError);
  });
});

/**
 * The adapter on Graph's own exchanges (`exchanges/graph-meetings.*.json`): recorded by
 * `pnpm --filter @ofrecord/adapter-teams test:live` once it has run, Microsoft's published examples until then.
 */
describe("graph meetings on Graph's own exchanges", () => {
  it("finds the meeting a join link names, lists its transcripts oldest first, and reads the oldest as WebVTT, asking only what the exchanges answer", async () => {
    const exchanges = vendorExchanges(new URL("./exchanges/", import.meta.url), "graph-meetings");
    const replay = replayExchanges(exchanges);
    const served = await serve((request) => replay.fetch(request));
    try {
      const asked = exchanges.exchanges.map((e) => new URL(e.request.url));
      const meetings = asked.find((u) => u.pathname.endsWith("/onlineMeetings"));
      const filter = meetings?.searchParams.get("$filter") ?? "";
      const joinUrl = /^JoinWebUrl eq '(.*)'$/.exec(filter)?.[1] ?? "";
      const organizerId = meetings?.pathname.split("/")[3] ?? "";
      const tenantId = asked[0]?.pathname.split("/")[1] ?? "";
      const graph = graphMeetings({
        cloud: {
          ...clouds.commercial,
          graph: `${served.origin}/graph`,
          loginEndpoint: `${served.origin}/login`,
        },
        cloudName: "commercial",
        appId: APP_ID,
        appSecret: "secret",
        clock,
      });
      const m = await graph.resolve({ tenantId, organizerId, joinUrl });
      expect(m.participants[0]).toMatchObject({ platformId: organizerId, organizer: true });
      const listed = await graph.transcripts(m);
      expect(listed.length).toBeGreaterThan(0);
      expect(listed.map((t) => t.createdAt)).toEqual(listed.map((t) => t.createdAt).sort());
      const [oldest] = listed;
      if (!oldest) throw new Error("The exchanges list no transcript.");
      const read = await graph.transcript(m, oldest.id);
      expect(read.speakersWithheld).toBe(false);
      expect(readWebVtt(read.body).length).toBeGreaterThan(0);
      expect(replay.unmatched()).toEqual([]);
      expect(replay.unused()).toEqual([]);
    } finally {
      await new Promise<void>((done) => served.server.close(() => done()));
    }
  });
});
