import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  type Exchange,
  type ExchangeFile,
  exchangeFileProblems,
  type Hidden,
  liveEnvironment,
  recordingFetch,
  replayExchanges,
  writeExchanges,
} from "./exchanges.ts";

const file: ExchangeFile = {
  vendor: "Example",
  source: { kind: "documentation", at: "2026-10-22", urls: ["https://example.com/docs"] },
  hosts: { api: "https://api.example.com" },
  exchanges: [
    {
      request: { method: "GET", url: "https://api.example.com/v1/items?$top=1" },
      response: { status: 200, body: { value: [1] } },
    },
    {
      request: { method: "GET", url: "https://api.example.com/v1/items" },
      response: { status: 200, body: { value: [2] } },
    },
    {
      request: { method: "DELETE", url: "https://api.example.com/v1/items/1" },
      response: { status: 204, body: null },
    },
  ],
};

describe("vendor exchanges", () => {
  it("replays each exchange once, in order, by method and path under its host's name, and lists what no one asked and what matched nothing", async () => {
    const replay = replayExchanges(file);
    const get = () => replay.fetch(new Request("http://127.0.0.1/api/v1/items?$top=9"));
    expect(await (await get()).json()).toEqual({ value: [1] });
    expect(await (await get()).json()).toEqual({ value: [2] });
    expect((await get()).status).toBe(501);
    expect(replay.unmatched()).toEqual(["GET /v1/items"]);
    expect(replay.unused().map((e) => e.request.method)).toEqual(["DELETE"]);
  });

  it("records what a live call asked and answered, never a credential, and only the headers a replay needs", async () => {
    const into: Exchange[] = [];
    const vendor = async () =>
      Response.json(
        { access_token: "eyJ-secret", nested: { refresh_token: "r-secret" }, scope: "read" },
        { headers: { "retry-after": "3", "set-cookie": "s=1" } },
      );
    const recorded = recordingFetch(vendor as typeof fetch, into);
    const answered = await recorded("https://api.example.com/token", {
      method: "POST",
      headers: { authorization: "Bearer key-secret" },
      body: "client_secret=shh",
    });
    expect(((await answered.json()) as { access_token: string }).access_token).toBe("eyJ-secret");
    expect(into).toEqual([
      {
        request: { method: "POST", url: "https://api.example.com/token" },
        response: {
          status: 200,
          headers: { "content-type": "application/json", "retry-after": "3" },
          body: {
            access_token: "(redacted)",
            nested: { refresh_token: "(redacted)" },
            scope: "read",
          },
        },
      },
    ]);
    expect(JSON.stringify(into)).not.toMatch(/secret/);
  });

  /** What `recordingFetch` records of one answer to `url`. */
  const recordOf = async (
    url: string,
    answer: Response,
    hidden: Hidden = {},
  ): Promise<Exchange> => {
    const into: Exchange[] = [];
    await recordingFetch((async () => answer) as unknown as typeof fetch, into, hidden)(url);
    return into[0] as Exchange;
  };

  it("redacts a query parameter that is a credential by its name or its value", async () => {
    const { request } = await recordOf(
      "https://slack.com/api/oauth.v2.access?code=c-1&client_secret=s-1&team=T1&hint=xoxb-1-2",
      Response.json({ ok: true }),
    );
    const asked = new URL(request.url).searchParams;
    expect(Object.fromEntries(asked)).toEqual({
      code: "(redacted)",
      client_secret: "(redacted)",
      team: "T1",
      hint: "(redacted)",
    });
  });

  it("redacts Graph's clientState, a signature, and Slack's webhook address, which the name of a token misses", async () => {
    const { response } = await recordOf(
      "https://graph.microsoft.com/v1.0/subscriptions",
      Response.json({
        id: "sub-1",
        clientState: "s3cret-state",
        sig: "abc",
        incoming_webhook: { channel: "#general", url: "https://hooks.slack.com/services/T/B/x" },
      }),
    );
    expect(response.body).toEqual({
      id: "sub-1",
      clientState: "(redacted)",
      sig: "(redacted)",
      incoming_webhook: { channel: "#general", url: "(redacted)" },
    });
  });

  it("redacts a JWT, a Slack token, and a bearer string under any name, and in text", async () => {
    const jwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln";
    const { response } = await recordOf(
      "https://api.example.com/x",
      Response.json({ note: `use ${jwt}`, other: "xoxp-1-2-3", said: "Bearer abc.def" }),
    );
    expect(response.body).toEqual({
      note: "use (redacted)",
      other: "(redacted)",
      said: "(redacted)",
    });
  });

  it("replaces the people a body names: their addresses, their names, and a transcript's speakers", async () => {
    const json = await recordOf(
      "https://graph.microsoft.com/v1.0/users/x",
      Response.json({ displayName: "Rowan Reviewer", mail: "rowan@contoso.com", id: "1" }),
    );
    expect(json.response.body).toEqual({
      displayName: "A Person",
      mail: "person@example.com",
      id: "1",
    });
    const vtt = await recordOf(
      "https://graph.microsoft.com/v1.0/content",
      new Response("WEBVTT\n\n00:00.000 --> 00:01.000\n<v Rowan Reviewer>Hello.</v>\n"),
    );
    expect(vtt.response.body).toBe("WEBVTT\n\n00:00.000 --> 00:01.000\n<v A Person>Hello.</v>\n");
  });

  it("swaps the live check's own values for placeholders, in URLs and bodies, in every escaped form", async () => {
    const tenant = "72f988bf-86f1-41af-91ab-2d7cd011db47";
    const join = "https://teams.microsoft.com/l/meetup-join/19:m@thread.v2/0";
    const { request, response } = await recordOf(
      `https://graph.microsoft.com/v1.0/${tenant}/m?$filter=${encodeURIComponent(`J eq '${encodeURIComponent(join)}'`)}`,
      Response.json({ tenantId: tenant, joinWebUrl: join }),
      {
        replace: {
          [tenant]: "00000000-0000-4000-8000-000000000001",
          [join]: "https://example.com/join",
        },
      },
    );
    expect(JSON.stringify([request, response])).not.toContain(tenant);
    expect(JSON.stringify([request, response])).not.toContain(encodeURIComponent(join));
    expect(response.body).toEqual({
      tenantId: "00000000-0000-4000-8000-000000000001",
      joinWebUrl: "https://example.com/join",
    });
  });

  it("redacts a meeting's join credentials: its meeting id, its passcode, and its dial-in conference id", async () => {
    const { response } = await recordOf(
      "https://graph.microsoft.com/v1.0/users/o/onlineMeetings",
      Response.json({
        subject: "Risk review",
        joinMeetingIdSettings: { joinMeetingId: "1234567890", passcode: "aB3dEf" },
        audioConferencing: { conferenceId: "9876543", tollNumber: "+1 555 0100" },
      }),
    );
    const said = JSON.stringify(response.body);
    for (const secret of ["1234567890", "aB3dEf", "9876543"]) expect(said).not.toContain(secret);
    expect(said).toContain("Risk review");
  });

  it("refuses to write a recording that still holds a live value or a token", () => {
    const dir = mkdtempSync(join(tmpdir(), "exchanges-"));
    const at = pathToFileURL(join(dir, "x.recorded.json"));
    const holding = (body: unknown): ExchangeFile => ({
      ...file,
      exchanges: [
        {
          request: { method: "GET", url: "https://api.example.com/" },
          response: { status: 200, body },
        },
      ],
    });
    expect(() => writeExchanges(at, holding({ t: "T-live-1" }), { TENANT: "T-live-1" })).toThrow(
      "still holds the value of TENANT",
    );
    expect(() =>
      writeExchanges(at, holding({ t: encodeURIComponent("a b/c") }), { JOIN: "a b/c" }),
    ).toThrow("JOIN");
    expect(() => writeExchanges(at, holding({ t: "xoxb-1-2" }))).toThrow("token");
    writeExchanges(at, holding({ t: "fine" }), { TENANT: "T-live-1" });
    expect(JSON.parse(readFileSync(at, "utf8")).exchanges).toHaveLength(1);
  });

  it("refuses a file that does not say where its exchanges came from", () => {
    expect(exchangeFileProblems(file)).toEqual([]);
    expect(exchangeFileProblems({ ...file, source: { kind: "documentation", at: "x" } })).toEqual([
      "A documentation file names no pages.",
    ]);
    expect(exchangeFileProblems({ ...file, source: { kind: "guessed", at: "x" } })).toEqual([
      "Its source is neither recorded nor documentation.",
    ]);
  });

  it("runs a live check only by hand, naming every variable it is missing", () => {
    expect(() => liveEnvironment(["A"], { CI: "true", A: "1" })).toThrow("never in CI");
    expect(() => liveEnvironment(["A", "B", "C"], { B: "2" })).toThrow("Set A, C to run");
    expect(liveEnvironment(["A"], { A: "1" })).toEqual({ A: "1" });
  });
});

/**
 * A Graph meeting id as Graph sends it: base64 of `1*<organizer>*0**<thread>`, unpadded, since the
 * string is 3-aligned, with neither `+` nor `/`.
 */
const ORGANIZER = "dc17674c-81d9-4adb-bfb2-8f6a442e4622";
const THREAD = "19:meeting_MGQ4MDQyNTEtNTQ2NS00YjQxLTlkM2EtZWVkODYxODYzMmY2@thread.v2";
const idOf = (organizer: string, thread: string) => `1*${organizer}*0**${thread}`;
const REAL = idOf(ORGANIZER, THREAD);
const REAL_ID = Buffer.from(REAL).toString("base64");
/** A placeholder thread exactly as long as the real one, so the id it makes has the same shape. */
const STAND_IN = idOf(
  "00000000-0000-4000-8000-000000000002",
  `19:meeting_${"0".repeat(THREAD.length - "19:meeting_@thread.v2".length)}@thread.v2`,
);
const hidden: Hidden = {
  base64: { [REAL]: STAND_IN },
  replace: { [ORGANIZER]: "00000000-0000-4000-8000-000000000002" },
};

/** What `recordingFetch` records of one answer to `url`, hiding what `hidden` names. */
const recordOne = async (url: string, answer: Response, hide: Hidden): Promise<Exchange> => {
  const into: Exchange[] = [];
  await recordingFetch((async () => answer) as unknown as typeof fetch, into, hide)(url);
  return into[0] as Exchange;
};
type Asked = Parameters<typeof fetch>[0];

describe("a meeting id the recorder hides", () => {
  it("is real-shaped: 3-aligned, so unpadded, its placeholder alike", () => {
    expect(REAL_ID).not.toMatch(/[=+/]/);
    expect(Buffer.byteLength(STAND_IN) % 3).toBe(Buffer.byteLength(REAL) % 3);
  });

  it("refuses a placeholder that would pad unlike the real id, before it records anything", () => {
    const into: Exchange[] = [];
    expect(() =>
      recordingFetch(globalThis.fetch, into, { base64: { [REAL]: `${STAND_IN}x` } }),
    ).toThrow("modulo 3");
  });

  const body = {
    id: REAL_ID,
    transcriptContentUrl: `https://graph.microsoft.com/v1.0/$metadata#users('o')/onlineMeetings('${REAL_ID}')/transcripts`,
    prefixed: [`a${REAL_ID}`, `ab${REAL_ID}`, `abc${REAL_ID}`],
    escaped: encodeURIComponent(`${REAL_ID}=`),
  };

  it("is swapped wherever it stands: in a path, inside a body's URL, after a prefix of any length, escaped", async () => {
    const recorded = await recordOne(
      `https://graph.microsoft.com/v1.0/users/${ORGANIZER}/onlineMeetings/${encodeURIComponent(REAL_ID)}/transcripts`,
      Response.json(body),
      hidden,
    );
    const said = JSON.stringify(recorded);
    expect(said).not.toContain(REAL_ID);
    expect(said).not.toContain(ORGANIZER);
    const standIn = Buffer.from(STAND_IN).toString("base64");
    expect(recorded.request.url).toContain(`/onlineMeetings/${standIn}/transcripts`);
    expect(recorded.response.body).toMatchObject({
      id: standIn,
      prefixed: [`a${standIn}`, `ab${standIn}`, `abc${standIn}`],
    });
    const dir = mkdtempSync(join(tmpdir(), "exchanges-"));
    writeExchanges(
      pathToFileURL(join(dir, "m.recorded.json")),
      { ...file, exchanges: [recorded] },
      {
        ORGANIZER,
        MEETING_ID: REAL,
      },
    );
  });

  it("is refused at write wherever it is left, by the backstop that decodes each run at every offset", () => {
    const dir = mkdtempSync(join(tmpdir(), "exchanges-"));
    const at = pathToFileURL(join(dir, "m.recorded.json"));
    const left = (url: string, held: unknown): ExchangeFile => ({
      ...file,
      exchanges: [{ request: { method: "GET", url }, response: { status: 200, body: held } }],
    });
    const plainUrl = "https://graph.microsoft.com/v1.0/x";
    // Only the organizer is forbidden: the id hiding it is a near miss of the swap.
    for (const [url, held] of [
      [`https://graph.microsoft.com/v1.0/users/o/onlineMeetings/${REAL_ID}/transcripts`, {}],
      [plainUrl, { url: body.transcriptContentUrl }],
      [plainUrl, { v: `a${REAL_ID}` }],
      [plainUrl, { v: `ab${REAL_ID}` }],
      [plainUrl, { v: `abc${REAL_ID}` }],
      [`https://graph.microsoft.com/v1.0/m/${encodeURIComponent(`${REAL_ID}=`)}/t`, {}],
    ] as const)
      expect(() => writeExchanges(at, left(url, held), { ORGANIZER }), url).toThrow("ORGANIZER");
  });

  it("records, then replays: the adapter echoes the placeholder it was given, and every exchange matches", async () => {
    const vendor = async (input: Asked) => {
      const { pathname } = new URL(input instanceof Request ? input.url : String(input));
      if (pathname.endsWith("/onlineMeetings")) return Response.json({ value: [{ id: REAL_ID }] });
      return pathname.includes(`/${encodeURIComponent(REAL_ID)}/`)
        ? Response.json({ value: [{ id: "t-1" }] })
        : new Response(null, { status: 404 });
    };
    /** As the adapter asks: the meeting, then its transcripts by the id the meeting answered. */
    const asks = async (fetch: typeof globalThis.fetch, base: string, organizer: string) => {
      const found = (await (
        await fetch(`${base}/v1.0/users/${organizer}/onlineMeetings`)
      ).json()) as {
        value: { id: string }[];
      };
      const id = found.value[0]?.id ?? "";
      return fetch(
        `${base}/v1.0/users/${organizer}/onlineMeetings/${encodeURIComponent(id)}/transcripts`,
      );
    };
    const into: Exchange[] = [];
    const recording = recordingFetch(vendor as typeof fetch, into, hidden);
    await asks(recording, "https://graph.microsoft.com", ORGANIZER);
    const replay = replayExchanges({
      ...file,
      hosts: { graph: "https://graph.microsoft.com" },
      exchanges: into,
    });
    const replayed = (request: Asked) =>
      replay.fetch(request instanceof Request ? request : new Request(String(request)));
    // The replay asks as the replay test does: for the organizer the recording names.
    const standIn = "00000000-0000-4000-8000-000000000002";
    const answered = await asks(replayed as typeof fetch, "http://127.0.0.1/graph", standIn);
    expect(answered.status).toBe(200);
    expect(replay.unmatched()).toEqual([]);
    expect(replay.unused()).toEqual([]);
  });

  it("refuses an id that differs only in case or hyphens: upper case in a field, upper case inside a base64 id, and without hyphens", () => {
    const dir = mkdtempSync(join(tmpdir(), "exchanges-"));
    const at = pathToFileURL(join(dir, "c.recorded.json"));
    const holding = (body: unknown): ExchangeFile => ({
      ...file,
      exchanges: [
        {
          request: { method: "GET", url: "https://graph.microsoft.com/v1.0/x" },
          response: { status: 200, body },
        },
      ],
    });
    const upperId = Buffer.from(idOf(ORGANIZER.toUpperCase(), THREAD)).toString("base64");
    for (const body of [
      { id: ORGANIZER.toUpperCase() },
      { meeting: upperId },
      { id: ORGANIZER.replaceAll("-", "") },
    ])
      expect(() => writeExchanges(at, holding(body), { ORGANIZER }), JSON.stringify(body)).toThrow(
        "ORGANIZER",
      );
  });

  it("swaps an id given in upper case where the vendor writes it in lower case, and inside the meeting id it builds", async () => {
    const upper = ORGANIZER.toUpperCase();
    const recorded = await recordOne(
      `https://graph.microsoft.com/v1.0/users/${ORGANIZER}/onlineMeetings/${REAL_ID}`,
      Response.json({ organizer: ORGANIZER, id: REAL_ID }),
      {
        base64: { [idOf(upper, THREAD)]: STAND_IN },
        replace: { [upper]: "00000000-0000-4000-8000-000000000002" },
      },
    );
    const said = JSON.stringify(recorded);
    expect(said.toLowerCase()).not.toContain(ORGANIZER);
    expect(said).not.toContain(REAL_ID);
  });

  it("writes ordinary content without a false refusal", () => {
    const dir = mkdtempSync(join(tmpdir(), "exchanges-"));
    const ordinary: ExchangeFile = {
      ...file,
      exchanges: [
        {
          request: {
            method: "GET",
            url: "https://graph.microsoft.com/v1.0/users/00000000-0000-4000-8000-000000000002/onlineMeetings/MSo1N2Y5ZGFjYy03MWJmLTQ3NDMtYjQxMy01M2EdFGkdRWHJlQ/transcripts",
          },
          response: {
            status: 200,
            body: {
              value: [
                {
                  id: "MSMjMCMjNzU3ODc2ZDYtOTcwMi00MDhkLWFkNDItOTE2ZDNmZjkwZGY4",
                  createdDateTime: "2021-09-16T18:56:00Z",
                },
              ],
              text: "WEBVTT\n\n00:00:16.246 --> 00:00:17.726\n<v A Person>This is a transcript test.</v>\n",
            },
          },
        },
      ],
    };
    writeExchanges(pathToFileURL(join(dir, "o.recorded.json")), ordinary, {
      ORGANIZER,
      MEETING_ID: REAL,
      TENANT: "72f988bf-86f1-41af-91ab-2d7cd011db47",
    });
  });
});
