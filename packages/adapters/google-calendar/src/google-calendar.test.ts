import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { calendarContract, serve } from "@ofrecord/ports/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeGoogle, googleCalendar } from "./index.ts";

/** The Google calendar against the fake, which answers an `events.list` page drafted from Google's reference. */
let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeGoogle>;
let handle: (r: Request) => Promise<Response> = async () => new Response(null, { status: 503 });

beforeAll(async () => {
  const served = await serve((request) => handle(request));
  server = served.server;
  origin = served.origin;
  fake = fakeGoogle(origin);
  handle = (request) => fake.surface.fetch(request);
});
afterAll(() => new Promise<void>((done) => server?.close(() => done())));

const verifier = "another-verifier-of-at-least-forty-three-characters-long";
const challenge = createHash("sha256").update(verifier).digest("base64url");
const port = () =>
  googleCalendar({ clientId: "client", clientSecret: "secret", hosts: fake.hosts });

async function signIn(redirectUri: string, loginHint?: string) {
  const at = port().authorizeUrl({
    state: "s",
    challenge,
    redirectUri,
    ...(loginHint ? { loginHint } : {}),
  });
  const back = await fetch(at, { redirect: "manual" });
  return new URL(back.headers.get("location") ?? "").searchParams.get("code") ?? "";
}

calendarContract("google calendar on the recording", async () => {
  const redirectUri = `${origin}/api/v1/calendar/callback`;
  return {
    port: port(),
    code: await signIn(redirectUri),
    verifier,
    redirectUri,
    revokedRefreshToken: "1//revoked",
  };
});

describe("google calendar", () => {
  it("revokes a grant at Google when the person disconnects (N-revoke)", async () => {
    const redirectUri = `${origin}/api/v1/calendar/callback`;
    const google = port();
    const granted = await google.exchange({
      code: await signIn(redirectUri),
      verifier,
      redirectUri,
    });
    const grant = { refreshToken: granted.refreshToken };
    const from = new Date("2026-01-01T00:00:00Z");
    const to = new Date("2027-01-01T00:00:00Z");
    await google.events({ grant, from, to });
    await google.revoke?.(granted.refreshToken);
    await expect(google.events({ grant, from, to })).rejects.toThrow();
  });

  it("asks offline access and the read-only events scope alone", () => {
    const url = new URL(port().authorizeUrl({ state: "s", challenge, redirectUri: origin }));
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("scope")).toBe(
      "openid email https://www.googleapis.com/auth/calendar.events.readonly",
    );
  });

  it("leaves out cancelled events, reads a Teams link from the text over Meet's, and dates an all-day event", async () => {
    const redirectUri = `${origin}/cb`;
    const granted = await port().exchange({
      code: await signIn(redirectUri),
      verifier,
      redirectUri,
    });
    const events = await port().events({
      grant: { refreshToken: granted.refreshToken },
      from: new Date("2026-10-15T00:00:00Z"),
      to: new Date("2026-10-29T00:00:00Z"),
    });
    expect(
      events.map((e) => [e.title, e.joinUrl?.slice(0, 30) ?? null, e.startsAt, e.allDay]),
    ).toEqual([
      [
        "Risk review with Ferncliff",
        "https://teams.microsoft.com/l/",
        "2026-10-16T14:00:00.000Z",
        false,
      ],
      [
        "Case 35 budget follow-up",
        "https://meet.google.com/abc-de",
        "2026-10-16T16:00:00.000Z",
        false,
      ],
      ["Site visit", null, "2026-10-21T00:00:00.000Z", true],
    ]);
    expect(events[1]?.attendees).toEqual([
      { name: null, email: "reviewer@example.com" },
      { name: "Ada Approver", email: "approver@example.com" },
    ]);
  });

  // Diff review 4: an event Google answers with no start or end, or one that names no instant, has
  // no place on a calendar, and an answer's instants are RFC 3339 (quality schemas A-17).
  it("leaves out an event with no start or end it can read", async () => {
    const redirectUri = `${origin}/cb`;
    const granted = await port().exchange({
      code: await signIn(redirectUri),
      verifier,
      redirectUri,
    });
    const timed = (id: string, start: unknown, end: unknown) => ({ id, summary: id, start, end });
    handle = async (request) =>
      new URL(request.url).pathname.endsWith("/events")
        ? Response.json({
            items: [
              timed(
                "kept",
                { dateTime: "2026-10-16T14:00:00Z" },
                { dateTime: "2026-10-16T15:00:00Z" },
              ),
              timed("no-start", {}, { dateTime: "2026-10-16T15:00:00Z" }),
              timed("no-end", { dateTime: "2026-10-16T14:00:00Z" }, undefined),
              timed("not-a-time", { dateTime: "soon" }, { dateTime: "2026-10-16T15:00:00Z" }),
            ],
          })
        : fake.surface.fetch(request);
    try {
      const events = await port().events({
        grant: { refreshToken: granted.refreshToken },
        from: new Date("2026-10-15T00:00:00Z"),
        to: new Date("2026-10-29T00:00:00Z"),
      });
      expect(events.map((e) => e.id)).toEqual(["kept"]);
    } finally {
      handle = (request) => fake.surface.fetch(request);
    }
  });

  it("refuses a grant that leaves out the calendar, and keeps the account's own id", async () => {
    const redirectUri = `${origin}/cb`;
    const limited = await signIn(redirectUri, "limited@example.com");
    await expect(port().exchange({ code: limited, verifier, redirectUri })).rejects.toMatchObject({
      code: "invalid_input",
    });
    const granted = await port().exchange({
      code: await signIn(redirectUri),
      verifier,
      redirectUri,
    });
    expect(granted.subject).toBe("google-reviewer@example.com");
  });

  it("reads every page of the events, asking Google for a token once while it holds", async () => {
    const asked: string[] = [];
    const counting = googleCalendar({
      clientId: "client",
      clientSecret: "secret",
      hosts: fake.hosts,
    });
    const redirectUri = `${origin}/cb`;
    const granted = await counting.exchange({
      code: await signIn(redirectUri),
      verifier,
      redirectUri,
    });
    const grant = { refreshToken: granted.refreshToken };
    const range = { from: new Date("2026-10-15T00:00:00Z"), to: new Date("2026-10-29T00:00:00Z") };
    handle = (request) => {
      asked.push(new URL(request.url).pathname + new URL(request.url).search);
      return fake.surface.fetch(request);
    };
    try {
      await counting.events({ grant, ...range });
      await counting.events({ grant, ...range });
    } finally {
      handle = (request) => fake.surface.fetch(request);
    }
    expect(asked.filter((p) => p.includes("/oauth/token"))).toHaveLength(1);
  });

  it("drops an access token Google answers 401 to, and reads once more with a new one", async () => {
    const asked: string[] = [];
    let refuseOnce = true;
    const google = port();
    const redirectUri = `${origin}/cb`;
    const granted = await google.exchange({
      code: await signIn(redirectUri),
      verifier,
      redirectUri,
    });
    const grant = { refreshToken: granted.refreshToken };
    const range = { from: new Date("2026-10-15T00:00:00Z"), to: new Date("2026-10-29T00:00:00Z") };
    handle = async (request) => {
      const path = new URL(request.url).pathname;
      asked.push(path);
      if (path.endsWith("/events") && refuseOnce) {
        refuseOnce = false;
        return Response.json({ error: { code: 401 } }, { status: 401 });
      }
      return fake.surface.fetch(request);
    };
    try {
      expect((await google.events({ grant, ...range })).length).toBeGreaterThan(0);
    } finally {
      handle = (request) => fake.surface.fetch(request);
    }
    expect(asked.filter((p) => p.endsWith("/oauth/token"))).toHaveLength(2);
  });
});
