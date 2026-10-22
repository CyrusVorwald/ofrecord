import { createServer, type IncomingMessage, type Server } from "node:http";
import { type ChatCard, isPortError } from "@ofrecord/ports";
import { type ChatFixture, chatContract } from "@ofrecord/ports/testing";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FAKE_TEAMS_PATH, fakeTeams } from "./fake.ts";
import { applicationIdUri, teamsTab } from "./tab.ts";

/**
 * Teams for a boundary it cannot reach (ADR 0014, Boundary installs): the tab adapter against the
 * fake Teams' Graph and Entra. It takes nothing inbound, sends each card as an activity feed entry
 * that opens the tab at the card's page, and signs a person in to the tab by a Teams single
 * sign-on token of the app's tenant alone.
 */
const APP_ID = "00000000-0000-0000-0000-0000000000ab";
const TENANT = "11111111-2222-3333-4444-555555555555";
const PUBLIC = "https://ofrecord.agency.test";

let server: Server;
let origin = "";
let fake: ReturnType<typeof fakeTeams>;
/** Graph's answers for the refusal test, in order; the fake's otherwise. */
let script: Response[] = [];
/** The tenant key service's answers for the outage test, in order; the fake's otherwise. */
let keyScript: Response[] = [];

/** The scripted answer for a path, when the test scripted one. */
const scriptedFor = (url: string) => {
  if (url.includes("/graph/")) return script.shift();
  return url.includes("/discovery/") ? keyScript.shift() : undefined;
};

beforeAll(async () => {
  let surface: ((r: Request) => Promise<Response>) | undefined;
  server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method ?? "GET",
      headers: req.headers as Record<string, string>,
      ...(body && req.method !== "GET" ? { body } : {}),
    });
    const scripted = scriptedFor(req.url ?? "");
    const answered =
      scripted ?? (surface ? await surface(request) : new Response(null, { status: 404 }));
    res.writeHead(answered.status, Object.fromEntries(answered.headers));
    res.end(Buffer.from(await answered.arrayBuffer()));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  origin = `http://127.0.0.1:${address.port}`;
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  surface = fake.surface.fetch;
});

afterAll(() => {
  server.close();
});

/** Real time, moved on by `later` so a test can pass the five minutes between key reads. */
let ahead = 0;
const clock = { now: () => new Date(Date.now() + ahead) };
const audience = applicationIdUri(PUBLIC, APP_ID);
/** A single sign-on token the fake Teams issues for `asked`. */
const sso = async (asked: Json) =>
  (
    (await (
      await fetch(`${origin}${FAKE_TEAMS_PATH}/sso`, {
        method: "POST",
        body: JSON.stringify(asked),
      })
    ).json()) as { token: string }
  ).token;
/** The fake Teams answers the next feed entry with a refusal, for the contract. */
const refuseNext = (asked: { status: number; code?: string; retryAfter?: number }) => async () => {
  await fetch(`${origin}${FAKE_TEAMS_PATH}/refuse`, {
    method: "POST",
    body: JSON.stringify(asked),
  });
};
const port = () =>
  teamsTab({
    cloud: fake.cloud,
    appId: APP_ID,
    tenantId: TENANT,
    appSecret: "secret",
    publicUrl: PUBLIC,
    clock,
  });

type Json = Record<string, unknown>;
const notifications = async () =>
  (
    (await (await fetch(`${origin}${FAKE_TEAMS_PATH}/notifications`)).json()) as { body: Json }[]
  ).map((n) => n.body);

/** What Graph would refuse in an activity feed entry: no topic, a link off Teams, no preview. */
function problems(payload: unknown): string[] {
  const p = payload as Json;
  const topic = p.topic as Json | undefined;
  return [
    ...(topic?.source === "text" && typeof topic.value === "string" ? [] : ["no text topic"]),
    ...(String(topic?.webUrl).startsWith(fake.cloud.teamsWeb) ? [] : ["a link off Teams"]),
    ...(p.activityType === "systemDefault" ? [] : ["no activity type"]),
    ...(typeof (p.previewText as Json | undefined)?.content === "string" ? [] : ["no preview"]),
  ];
}

chatContract(
  "teams tab",
  (): ChatFixture => ({
    port: port(),
    sign: async (body) => ({ headers: { authorization: "Bearer anything" }, body }),
    forgeries: [],
    requests: { press: "{}", other: "{}", elsewhere: "{}" },
    pressData: {},
    problems,
    // An activity feed entry carries no button at all.
    decisionButtons: () => [],
    sent: notifications,
    // Graph's answers to sendActivityNotification: the app not installed for the person, slowed
    // down, or failed.
    refuse: {
      gone: refuseNext({ status: 403, code: "Forbidden" }),
      rate_limited: refuseNext({ status: 429, retryAfter: 120 }),
      provider_error: refuseNext({ status: 500 }),
    },
    tab: {
      person: { tenantId: TENANT, userId: "oid-ada", name: "Ada Approver" },
      token: () => sso({ tenantId: TENANT, userId: "oid-ada", name: "Ada Approver", audience }),
      forged: async () => {
        const { privateKey } = await generateKeyPair("RS256");
        return [
          // Another tenant's sign-in, another app's audience, another delegated scope (parity
          // P-C2), and one signed by a key Entra does not publish.
          await sso({ tenantId: "another-tenant", userId: "oid-ada", audience }),
          await sso({ tenantId: TENANT, userId: "oid-ada", audience: "api://elsewhere/x" }),
          await sso({ tenantId: TENANT, userId: "oid-ada", audience, scope: "User.Read" }),
          await new SignJWT({ tid: TENANT, oid: "oid-ada" })
            .setProtectedHeader({ alg: "RS256", kid: "forged" })
            .setIssuer(`${fake.cloud.loginEndpoint}/${TENANT}/v2.0`)
            .setAudience(audience)
            .setExpirationTime("1h")
            .sign(privateKey),
        ];
      },
    },
  }),
  { inbound: false, tab: true },
);

const card: ChatCard = {
  summary: "Approval is waiting on you. Laptop for Rowan.",
  title: "Laptop for Rowan",
  blocks: [],
  actions: [
    {
      kind: "decide",
      label: "Approve",
      confirmation: "Approve ends Case 12 as approved.",
      data: { o: "o" },
    },
    {
      kind: "open",
      label: "Open in OfRecord",
      url: `${PUBLIC}/projects/p/cases/c?requirement=approval&via=teams`,
    },
  ],
};

describe("the Teams tab", () => {
  it("sends a card as an activity feed entry that opens the tab at the card's page", async () => {
    const sent = await port().post({ user: { tenantId: TENANT, userId: "oid-ada" } }, card);
    expect(sent).toMatchObject({
      conversationId: "oid-ada",
      messageId: expect.stringMatching(/^activity:/),
    });
    const entry = (await notifications()).at(-1) as Json;
    expect(problems(entry)).toEqual([]);
    expect(entry.previewText).toEqual({ content: card.summary });
    const link = new URL(String((entry.topic as Json).webUrl));
    expect(link.pathname).toBe(`${new URL(fake.cloud.teamsWeb).pathname}/l/entity/${APP_ID}/work`);
    expect(JSON.parse(link.searchParams.get("context") ?? "{}")).toEqual({
      subEntityId: "/projects/p/cases/c?requirement=approval&via=teams",
    });
    expect(JSON.stringify(entry)).not.toContain("Approve ends");
  });

  it("says the app is gone for a person Graph will not notify", async () => {
    script = [new Response(JSON.stringify({ error: { code: "Forbidden" } }), { status: 403 })];
    await expect(
      port().post({ user: { tenantId: TENANT, userId: "oid-gone" } }, card),
    ).rejects.toSatisfy((e) => isPortError(e, "gone"));
  });

  it("asks for a new token once when Graph answers 401, and sends the entry", async () => {
    script = [new Response(null, { status: 401 })];
    const sent = await port().post({ user: { tenantId: TENANT, userId: "oid-ada" } }, card);
    expect(sent.messageId).toMatch(/^activity:/);
    expect(script).toEqual([]);
  });

  it("fails a sign-in with provider_error, never as a token that does not hold, when the tenant's keys cannot be read", async () => {
    const tab = port().tab;
    if (!tab) throw new Error("no tab");
    const token = await new SignJWT({ tid: TENANT, oid: "oid-ada" })
      .setProtectedHeader({ alg: "RS256", kid: "k" })
      .setExpirationTime("1h")
      .sign((await generateKeyPair("RS256")).privateKey);
    for (const answer of [
      new Response(null, { status: 503 }),
      new Response("<html>Down for maintenance</html>", { status: 200 }),
      Response.json({ keys: "none" }),
    ]) {
      keyScript = [answer];
      await expect(port().tab?.signIn(token)).rejects.toMatchObject({
        name: "PortError",
        code: "provider_error",
      });
    }
    keyScript = [];
  });

  it("signs in with a key Entra rotated in since its keys were read, reading them once more", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const before = { ...(await exportJWK(publicKey)), kid: "before", alg: "RS256", use: "sig" };
    const tab = port().tab;
    if (!tab) throw new Error("no tab");
    const signed = await new SignJWT({ tid: TENANT, oid: "oid-ada", scp: "access_as_user" })
      .setProtectedHeader({ alg: "RS256", kid: "before" })
      .setIssuer(`${fake.cloud.loginEndpoint}/${TENANT}/v2.0`)
      .setAudience(audience)
      .setExpirationTime("1h")
      .sign(privateKey);
    // Entra publishes the old key alone, then the fake's own key once it has rotated.
    keyScript = [Response.json({ keys: [before] })];
    expect(await tab.signIn(signed)).toMatchObject({ userId: "oid-ada" });
    ahead = 6 * 60 * 1000;
    try {
      const rotated = await sso({ tenantId: TENANT, userId: "oid-ada", audience });
      expect(await tab.signIn(rotated)).toMatchObject({ userId: "oid-ada" });
    } finally {
      ahead = 0;
    }
  });

  it("refuses a card with no page to open as invalid_input, since an entry must open the tab somewhere", async () => {
    const closed = { ...card, actions: card.actions.filter((a) => a.kind !== "open") };
    await expect(
      port().post({ user: { tenantId: TENANT, userId: "oid-ada" } }, closed),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_input"));
    expect(script).toEqual([]);
  });

  // The sign-in itself is the chat contract's tab case.
  it("names the tab's application ID URI by the deployment's host and the app", () => {
    expect(audience).toBe(`api://ofrecord.agency.test/${APP_ID}`);
  });
});
