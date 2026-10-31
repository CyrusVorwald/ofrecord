import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  eventsForCase,
  platformStateAfter,
  renewalDue,
  subscriptionExpiry,
  TRANSCRIPT_POLL_MS,
  teamsJoinLink,
} from "./meeting-sources.ts";

const TID = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const OID = "4d1a2b3c-0000-4000-8000-00000000abcd";
const context = encodeURIComponent(JSON.stringify({ Tid: TID, Oid: OID }));
const thread = "19%3ameeting_NjE2ZTk5ZDgtZjM4ZS00YzVl%40thread.v2";
const link = (host: string, extra = "") =>
  `https://${host}/l/meetup-join/${thread}/0?context=${context}${extra}`;

describe("teamsJoinLink", () => {
  it("reads a commercial link: its tenant, organizer, thread, and a canonical join link", () => {
    const read = teamsJoinLink(` ${link("teams.microsoft.com", "&anon=true")}`);
    expect(read).toEqual({
      pasted: link("teams.microsoft.com", "&anon=true"),
      cloud: "commercial",
      tenantId: TID,
      organizerId: OID,
      threadId: "19:meeting_NjE2ZTk5ZDgtZjM4ZS00YzVl@thread.v2",
      joinUrl: `https://teams.microsoft.com/l/meetup-join/19%3Ameeting_NjE2ZTk5ZDgtZjM4ZS00YzVl%40thread.v2/0?context=${encodeURIComponent(JSON.stringify({ Tid: TID, Oid: OID }))}`,
    });
  });

  it("tells the government clouds apart by host", () => {
    expect(teamsJoinLink(link("gov.teams.microsoft.us"))).toMatchObject({ cloud: "gcc-high" });
    expect(teamsJoinLink(link("dod.teams.microsoft.us"))).toMatchObject({ cloud: "dod" });
    expect(teamsJoinLink(link("teams.cloud.microsoft"))).toMatchObject({ cloud: "commercial" });
  });

  it("gives the same link for the same meeting however it was pasted", () => {
    const a = teamsJoinLink(`  ${link("TEAMS.microsoft.com", "&btype=a&role=a")}  `);
    const b = teamsJoinLink(link("teams.microsoft.com"));
    expect("joinUrl" in a && "joinUrl" in b && a.joinUrl === b.joinUrl).toBe(true);
  });

  it.each([
    ["not a link", "Paste a Teams meeting link, which starts with https://."],
    [
      `http://teams.microsoft.com/l/meetup-join/${thread}/0`,
      "Paste a Teams meeting link, which starts with https://.",
    ],
    ["https://zoom.us/j/123", "That is not a Microsoft Teams meeting link."],
    // A host named like a member every object inherits is no Teams host either.
    [
      `https://constructor/l/meetup-join/${thread}/0`,
      "That is not a Microsoft Teams meeting link.",
    ],
    [
      "https://teams.live.com/meet/9381",
      "Teams for personal accounts keeps no transcript OfRecord can read.",
    ],
    [
      "https://teams.microsoft.com/meet/2513942?p=abc",
      "That is a short Teams link. Paste the full link from the invitation's Join the meeting now, which starts with https://teams.microsoft.com/l/meetup-join/.",
    ],
    [
      `https://teams.microsoft.com/l/meetup-join/${thread}/0`,
      "That Teams link names no meeting. Copy it again from the invitation.",
    ],
    [
      `https://teams.microsoft.com/l/meetup-join/${thread}/0?context=%7b%22Tid%22%3a%22x%22%7d`,
      "That Teams link names no meeting. Copy it again from the invitation.",
    ],
    [
      `https://teams.microsoft.com/l/channel/${thread}/0?context=${context}`,
      "That Teams link names no meeting. Copy it again from the invitation.",
    ],
  ])("refuses %s, saying why", (text, problem) => {
    expect(teamsJoinLink(text)).toEqual({ problem });
  });

  it("never throws, and reads only Microsoft's hosts", async () => {
    await fc.assert(
      fc.property(fc.string(), fc.webUrl({ withQueryParameters: true }), (s, url) => {
        for (const text of [s, url]) {
          const read = teamsJoinLink(text);
          if ("joinUrl" in read) expect(new URL(read.joinUrl).hostname).toMatch(/teams\./);
        }
      }),
    );
  });
});

describe("platformStateAfter", () => {
  const ends = new Date("2026-10-15T15:00:00Z");
  const at = (minutes: number) => new Date(ends.getTime() + minutes * 60_000);

  it("is fetched once a transcript is listed, and blocked at once by the tenant's policy", () => {
    expect(platformStateAfter({ answered: "transcripts", endsAt: ends, now: at(30) })).toEqual({
      state: "fetched",
      askAt: null,
    });
    expect(platformStateAfter({ answered: "blocked_by_policy", endsAt: ends, now: at(1) })).toEqual(
      {
        state: "blocked_by_policy",
        askAt: null,
      },
    );
    expect(platformStateAfter({ answered: "gone", endsAt: ends, now: at(1) }).state).toBe(
      "not_transcribed",
    );
  });

  it("waits, asking again in a quarter hour, and not before five minutes after the end", () => {
    expect(platformStateAfter({ answered: "none", endsAt: ends, now: at(30) })).toEqual({
      state: "waiting",
      askAt: new Date(at(30).getTime() + TRANSCRIPT_POLL_MS),
    });
    expect(platformStateAfter({ answered: "none", endsAt: ends, now: at(-120) }).askAt).toEqual(
      at(5),
    );
  });

  it("gives up a day after the end with none", () => {
    expect(platformStateAfter({ answered: "none", endsAt: ends, now: at(24 * 60) })).toEqual({
      state: "not_transcribed",
      askAt: null,
    });
    expect(platformStateAfter({ answered: "none", endsAt: ends, now: at(24 * 60 - 1) }).state).toBe(
      "waiting",
    );
  });
});

describe("subscriptions", () => {
  const now = new Date("2026-10-15T00:00:00Z");
  it("ask for under three days, and renew a day before they end, never in the past", () => {
    // The longest Graph grants, three days, less an hour's margin.
    const life = subscriptionExpiry(now).getTime() - now.getTime();
    expect(life).toBeLessThan(4320 * 60_000);
    expect(life).toBeGreaterThan(4320 * 60_000 - 2 * 3_600_000);
    expect(renewalDue(new Date("2026-10-18T00:00:00Z"), now)).toEqual(
      new Date("2026-10-17T00:00:00Z"),
    );
    expect(renewalDue(new Date("2026-10-15T06:00:00Z"), now)).toEqual(now);
  });
});

describe("eventsForCase", () => {
  const names = {
    number: 35,
    recordName: "Ferncliff Housing Alliance",
    linkedJoinUrls: [] as string[],
  };
  const event = (id: string, title: string, startsAt: string, joinUrl: string | null = null) => ({
    id,
    title,
    startsAt,
    joinUrl,
  });

  it("puts the linked, then the case number, then the Party's name first, each by start", () => {
    const linked = teamsJoinLink(link("teams.microsoft.com"));
    if (!("joinUrl" in linked)) throw new Error("fixture");
    const out = eventsForCase(
      [
        event("a", "Standup", "2026-10-16T09:00:00Z"),
        event("b", "Risk review: Ferncliff Housing Alliance", "2026-10-16T10:00:00Z"),
        event("c", "Case 35 budget", "2026-10-17T10:00:00Z"),
        event("d", "Kickoff", "2026-10-18T10:00:00Z", link("teams.microsoft.com", "&x=1")),
        event("e", "Case 350 budget", "2026-10-15T10:00:00Z"),
      ],
      { ...names, linkedJoinUrls: [linked.joinUrl] },
    );
    expect(out.map((e) => [e.id, e.match])).toEqual([
      ["d", "linked"],
      ["c", "case_number"],
      ["b", "record_name"],
      ["e", null],
      ["a", null],
    ]);
  });

  it("orders events of one match and start by their ids' code units, never by locale", () => {
    const at = "2026-10-16T09:00:00Z";
    const out = eventsForCase([event("a", "Standup", at), event("B", "Sync", at)], names);
    expect(out.map((e) => e.id)).toEqual(["B", "a"]);
  });

  it("matches a name only whole and at least three letters long", () => {
    const short = { ...names, recordName: "AB" };
    expect(eventsForCase([event("a", "ABC sync", "2026-10-16T09:00:00Z")], short)[0]?.match).toBe(
      null,
    );
    expect(
      eventsForCase([event("a", "ferncliff housing alliance kickoff", "x")], names)[0]?.match,
    ).toBe("record_name");
  });
});
