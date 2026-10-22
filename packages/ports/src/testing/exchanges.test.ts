import { describe, expect, it } from "vitest";
import {
  type Exchange,
  type ExchangeFile,
  exchangeFileProblems,
  liveEnvironment,
  recordingFetch,
  replayExchanges,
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
