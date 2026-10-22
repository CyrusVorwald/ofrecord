import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  base64Forms,
  base64Swaps,
  type Exchange,
  type ExchangeFile,
  exchangeFileProblems,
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
    replace: Record<string, string> = {},
  ): Promise<Exchange> => {
    const into: Exchange[] = [];
    await recordingFetch((async () => answer) as unknown as typeof fetch, into, replace)(url);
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
      { [tenant]: "00000000-0000-4000-8000-000000000001", [join]: "https://example.com/join" },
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

  it("swaps a value hidden in a base64 id, in each form, for the same form of its placeholder", async () => {
    const organizer = "dc17674c-81d9-4adb-bfb2-8f6a442e4622";
    const id = (who: string) => `1*${who}*0**19:meeting_x@thread.v2`;
    const placeholder = "00000000-0000-4000-8000-000000000002";
    const [real] = base64Forms(id(organizer));
    const { request, response } = await recordOf(
      `https://graph.microsoft.com/v1.0/users/o/onlineMeetings/${real}/transcripts`,
      Response.json({ value: [{ meetingId: real }] }),
      base64Swaps(id(organizer), id(placeholder)),
    );
    const [swapped] = base64Forms(id(placeholder));
    expect(request.url).toContain(`/onlineMeetings/${swapped}/`);
    expect(response.body).toEqual({ value: [{ meetingId: swapped }] });
    expect(JSON.stringify([request, response])).not.toContain(real);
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
    // An id that hides a live value in base64 is refused all the same.
    const [hidden] = base64Forms("1*T-live-1*0**19:meeting_x@thread.v2");
    expect(() => writeExchanges(at, holding({ id: hidden }), { TENANT: "T-live-1" })).toThrow(
      "TENANT",
    );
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
