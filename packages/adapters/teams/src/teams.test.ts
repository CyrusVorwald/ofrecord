import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import type { ChatPort, ChatRequest } from "@ofrecord/ports";
import { type ChatFixture, chatContract, type Forgery, serve } from "@ofrecord/ports/testing";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installation, queryLink, universalAction } from "./activities.ts";
import { CARD_TYPE } from "./cards.ts";
import type { TeamsCloud } from "./cloud.ts";
import { FAKE_TEAMS_PATH, fakeTeams } from "./fake.ts";

import { teamsChat } from "./teams.ts";

/**
 * The Teams adapter against Microsoft's side of the wire played locally: the fake Teams for the
 * Bot Connector and the bot's token, and this test's own key service, so it can sign with a key
 * Teams publishes and forge with one it does not. The requests are the drafted fixtures under
 * src/fixtures (its README names their sources): activities shaped from Microsoft's documentation and the Teams SDK's models
 * (an `adaptiveCard/action` press and refresh, an `installationUpdate`, a message), with made-up
 * ids; no live tenant was used.
 */
const APP_ID = "00000000-0000-0000-0000-000000000001";
const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");

const clock = { now: () => new Date() };

let origin = "";
let server: Server;
type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let ours: KeyPair & { jwk: JWK };
let theirs: KeyPair;
/** A key the key service publishes, endorsed for Web Chat alone, as Microsoft's keys are endorsed per channel. */
let webchat: KeyPair & { jwk: JWK };
let fake: ReturnType<typeof fakeTeams>;
/** How often the key service was asked, and whether it is away, for the stale-key test. */
let keyReads = 0;
let keysDown = false;
/** What the key set's address answers in place of the keys, for the malformed-answer test. */
let keySetAnswer: (() => Response) | undefined;
/** The key service's OpenID metadata, counted, or 503 while it is away. */
function openId(): Response {
  keyReads += 1;
  if (keysDown) return new Response(null, { status: 503 });
  return Response.json({
    issuer: "https://api.botframework.test",
    jwks_uri: `${origin}/keys/jwks`,
  });
}
/** The Bot Connector's answers for the error tests, in order, and the token each call carried. */
let script: Response[] = [];
const scripted: string[] = [];
function scriptedConnector(request: Request): Response {
  scripted.push(request.headers.get("authorization") ?? "");
  return script.shift() ?? Response.json({ id: "m-1" }, { status: 201 });
}
/** The fake Teams answers the next card posted or rewritten with a refusal, for the contract. */
const refuseNext = (asked: { status: number; code?: string; retryAfter?: number }) => async () => {
  await fetch(`${origin}${FAKE_TEAMS_PATH}/refuse`, {
    method: "POST",
    body: JSON.stringify(asked),
  });
};

/** The bot endpoint behind the fake: what the adapter read, or 401. */
async function botAnswer(at: ChatPort, request: Request): Promise<Response> {
  const read = await at
    .receive({
      headers: { authorization: request.headers.get("authorization") ?? undefined },
      body: await request.text(),
    })
    .catch(() => undefined);
  return read ? Response.json(read) : new Response(null, { status: 401 });
}
/** What the bot endpoint behind the fake answered, for the loop test. */
let bot: ChatPort | undefined;

/**
 * The test's own answers before the fake's: its key service, the scripted connector, the bot
 * endpoint.
 */
async function ownAnswer(request: Request, path: string): Promise<Response | undefined> {
  if (path === "/keys/openid") return openId();
  if (path.startsWith("/scripted/")) return scriptedConnector(request);
  if (path === "/keys/jwks")
    return keySetAnswer?.() ?? Response.json({ keys: [ours.jwk, webchat.jwk] });
  if (path === "/bot" && bot) return botAnswer(bot, request);
  return undefined;
}

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  const endorsed = (jwk: JWK, kid: string, endorsements: string[]) => ({
    ...jwk,
    kid,
    alg: "RS256",
    endorsements,
  });
  ours = { ...pair, jwk: endorsed(await exportJWK(pair.publicKey), "ours", ["msteams", "skype"]) };
  theirs = await generateKeyPair("RS256");
  const webPair = await generateKeyPair("RS256", { extractable: true });
  webchat = {
    ...webPair,
    jwk: endorsed(await exportJWK(webPair.publicKey), "webchat", ["webchat", "directline"]),
  };
  let fakeSurface: ((r: Request) => Promise<Response>) | undefined;
  const served = await serve(async (request) => {
    const path = new URL(request.url).pathname;
    const own = await ownAnswer(request, path);
    if (own) return own;
    if (path.startsWith(FAKE_TEAMS_PATH) && fakeSurface) return fakeSurface(request);
    return new Response(null, { status: 404 });
  });
  server = served.server;
  origin = served.origin;
  fake = fakeTeams({ publicUrl: origin, appId: APP_ID, botEndpoint: `${origin}/bot` });
  fakeSurface = fake.surface.fetch;
});

afterAll(() => {
  server?.close();
});

/** The fake's connector and sign-in, this test's keys and issuer. */
const cloud = (): TeamsCloud => ({
  ...fake.cloud,
  openIdMetadataUrl: `${origin}/keys/openid`,
  tokenIssuer: "https://api.botframework.test",
});

/** The tenant the fixtures' people are in, which the bot is registered in. */
const HOME_TENANT = "72f988bf-86f1-41af-91ab-2d7cd011db47";

const port = () =>
  teamsChat({ cloud: cloud(), appId: APP_ID, tenantId: HOME_TENANT, appSecret: "secret", clock });

/** The cards the fake's connector holds, every version of each, in order. */
async function sent(): Promise<unknown[]> {
  const conversations = (await (
    await fetch(`${origin}${FAKE_TEAMS_PATH}/conversations`)
  ).json()) as {
    messages: { cards: unknown[] }[];
  }[];
  return conversations.flatMap((c) => c.messages.flatMap((m) => m.cards));
}

/** The request Teams would send with `body`, its token in `authorization`, or a forged one. */
async function sign(body: string, forgery?: Forgery): Promise<ChatRequest> {
  return { headers: { authorization: await token(body, forgery) }, body };
}

async function token(body: string, forgery?: Forgery): Promise<string | undefined> {
  if (forgery === "unsigned") return undefined;
  const { serviceUrl } = JSON.parse(body) as { serviceUrl: string };
  const jwt = new SignJWT({
    serviceurl: forgery === "other-endpoint" ? "https://elsewhere.test/" : serviceUrl,
  })
    .setProtectedHeader({ alg: "RS256", kid: forgery === "other-channel-key" ? "webchat" : "ours" })
    .setIssuer(
      forgery === "other-issuer" ? "https://api.botframework.us" : "https://api.botframework.test",
    )
    .setAudience(forgery === "other-audience" ? "another-app" : APP_ID)
    .setIssuedAt();
  if (forgery === "expired")
    jwt.setIssuedAt(Math.floor(Date.now() / 1000) - 3600).setExpirationTime("-30m");
  else jwt.setExpirationTime("5m");
  const key =
    forgery === "other-key"
      ? theirs.privateKey
      : forgery === "other-channel-key"
        ? webchat.privateKey
        : ours.privateKey;
  return `Bearer ${await jwt.sign(key)}`;
}

/** The Adaptive Card inside a payload: an invoke answer's `value`, or the card itself. */
function cardOf(payload: unknown): Record<string, unknown> {
  const p = payload as Record<string, unknown>;
  return (p.type === CARD_TYPE ? p.value : p) as Record<string, unknown>;
}

/** Every object in a payload, depth first. */
function* objects(value: unknown): Generator<Record<string, unknown>> {
  if (Array.isArray(value)) for (const v of value) yield* objects(v);
  else if (value && typeof value === "object") {
    yield value as Record<string, unknown>;
    for (const v of Object.values(value)) yield* objects(v);
  }
}

/**
 * What Teams would refuse in a card (https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-reference):
 * an Adaptive Card at 1.5 with fallback text, a body of known elements, each Universal Action an
 * `Action.Execute` with a verb and data, inside an action set, and a refresh by `Action.Execute`.
 */
function problems(payload: unknown): string[] {
  const answer = payload as Record<string, unknown>;
  const card = cardOf(payload);
  const refresh = card.refresh as { action?: { type?: string; verb?: string } } | undefined;
  return [
    ...(answer.type === CARD_TYPE && answer.statusCode !== 200
      ? ["invoke answer without status 200"]
      : []),
    ...(card.type === "AdaptiveCard" ? [] : ["not an AdaptiveCard"]),
    ...(card.version === "1.5" ? [] : [`version ${card.version}`]),
    ...(typeof card.fallbackText === "string" && card.fallbackText ? [] : ["no fallback text"]),
    ...(Array.isArray(card.body) && card.body.length ? [] : ["no body"]),
    ...(card.actions ? ["actions outside an ActionSet"] : []),
    ...(refresh && (refresh.action?.type !== "Action.Execute" || refresh.action.verb !== "refresh")
      ? ["a refresh that is not an Action.Execute"]
      : []),
    ...[...objects(card.body)].flatMap(elementProblems),
  ];
}

const known = new Set([
  "TextBlock",
  "FactSet",
  "Container",
  "ActionSet",
  "Action.Execute",
  "Action.OpenUrl",
]);

/** What Teams would refuse in one element of a card's body. */
function elementProblems(o: Record<string, unknown>): string[] {
  if (typeof o.type === "string" && !known.has(o.type)) return [`unknown element ${o.type}`];
  if (o.type === "Action.Execute" && (typeof o.verb !== "string" || typeof o.data !== "object"))
    return ["an Action.Execute without verb or data"];
  if (o.type === "Action.OpenUrl" && !URL.canParse(String(o.url)))
    return ["an Action.OpenUrl without a URL"];
  return [];
}

const decisionButtons = (payload: unknown) =>
  [...objects(cardOf(payload).body)]
    .filter((o) => o.type === "Action.Execute" && o.verb === "decide")
    .map((o) => String(o.title));

chatContract(
  "teams",
  (): ChatFixture => ({
    port: port(),
    sign,
    forgeries: [
      "unsigned",
      "other-key",
      "other-audience",
      "other-issuer",
      "expired",
      "other-endpoint",
      "other-channel-key",
    ],
    requests: {
      press: fixture("invoke-action.json"),
      refresh: fixture("invoke-refresh.json"),
      installed: fixture("installation-update.json"),
      other: fixture("message.json"),
      elsewhere: JSON.stringify({
        ...JSON.parse(fixture("invoke-action.json")),
        serviceUrl: "https://elsewhere.test/",
      }),
      otherChannel: fixture("webchat-action.json"),
      link: {
        body: fixture("invoke-query-link.json"),
        url: JSON.parse(fixture("invoke-query-link.json")).value.url,
      },
    },
    pressData: JSON.parse(fixture("invoke-action.json")).value.action.data,
    problems,
    decisionButtons,
    sent,
    // Microsoft's words for each (learn.microsoft.com/microsoftteams/platform/bots/build-conversational-capability#status-codes-from-bot-conversational-apis).
    refuse: {
      gone: refuseNext({ status: 403, code: "MessageWritesBlocked" }),
      rate_limited: refuseNext({ status: 429, retryAfter: 120 }),
      provider_error: refuseNext({ status: 500, code: "ServiceError" }),
    },
  }),
);

describe("Teams' link previews (wave 7, CMP-7)", () => {
  const body = fixture("invoke-query-link.json");
  const url = JSON.parse(body).value.url as string;

  it("reads a pasted address as a link, with the person Teams vouched for, answered in place", async () => {
    expect(await port().receive(await sign(body))).toEqual({
      kind: "link",
      urls: [url],
      user: {
        tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47",
        userId: "9a3f1b2c-4d5e-4f60-8a7b-1c2d3e4f5a6b",
        appUserId:
          "29:1uY5cg6nEVDbXyHfGa2gb-0mpeFjKx3XNYvoDRpyQ3Nf6XwoD2ty2B5rRwQrONu5BvTOlpqmfnpVv4TMxeSZiAw",
        name: "Rowan Reviewer",
      },
      at: {},
    });
  });

  it("refuses an address pasted by a person of another tenant", async () => {
    const elsewhere = JSON.parse(body);
    elsewhere.conversation.tenantId = "00000000-0000-0000-0000-0000000000ee";
    elsewhere.channelData.tenant.id = "00000000-0000-0000-0000-0000000000ee";
    const read = port().receive(await sign(JSON.stringify(elsewhere)));
    await expect(read).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("answers a preview as the card with a thumbnail for the list, and an offer to connect as Teams' sign-in prompt", async () => {
    const chat = port();
    const link = await chat.receive(await sign(body));
    if (link.kind !== "link") throw new Error(`read as ${link.kind}`);
    const unfurl = chat.unfurl as NonNullable<typeof chat.unfurl>;
    const card = {
      summary: "Purchase request, case 12. In Review.",
      eyebrow: "Purchase request",
      title: "Case 12",
      blocks: [{ kind: "text" as const, text: "Waiting on Rowan Reviewer for Legal review." }],
      actions: [{ kind: "open" as const, label: "Open in OfRecord", url }],
    };
    const shown = unfurl(link, { previews: [{ url, card }] }).body as {
      composeExtension: { type: string; attachments: Record<string, unknown>[] };
    };
    expect(shown.composeExtension).toMatchObject({
      type: "result",
      attachmentLayout: "list",
      suggestedActions: { actions: [{ type: "setCachePolicy", value: '{"type":"no-cache"}' }] },
    });
    const [attached] = shown.composeExtension.attachments;
    expect(attached).toMatchObject({
      contentType: "application/vnd.microsoft.card.adaptive",
      preview: {
        contentType: "application/vnd.microsoft.card.thumbnail",
        content: { title: "Case 12", text: "Purchase request, case 12. In Review." },
      },
    });
    expect(problems(attached?.content)).toEqual([]);
    expect(
      unfurl(link, { connect: { url: "https://ofrecord.test/chat/connect/t", text: "Connect" } })
        .body,
    ).toEqual({
      composeExtension: {
        type: "auth",
        suggestedActions: {
          actions: [
            { type: "openUrl", value: "https://ofrecord.test/chat/connect/t", title: "Connect" },
          ],
        },
      },
    });
  });

  it("builds the fake's link activity in the fixture's shape", () => {
    const built = queryLink({
      serviceUrl: "https://smba.trafficmanager.net/amer/",
      appId: APP_ID,
      user: { tenantId: "t", userId: "u" },
      conversationId: "19:1",
      url,
    });
    expect(built).toMatchObject({ type: "invoke", name: JSON.parse(body).name, value: { url } });
  });
});

describe("the Teams adapter", () => {
  it("reads the press fixture's person, conversation, message, and interaction as Teams vouched for them", async () => {
    const body = fixture("invoke-action.json");
    expect(await port().receive(await sign(body))).toEqual({
      kind: "action",
      interactionId: "f:6743b1e6-cd11-6ed6-bf1d-a2d1b9a3c3f0",
      verb: "decide",
      data: {
        o: "0199d0a1-0000-7000-8000-00000000000a",
        c: "0199d0a1-0000-7000-8000-00000000000c",
        outcome: "Approve",
      },
      user: {
        tenantId: "72f988bf-86f1-41af-91ab-2d7cd011db47",
        userId: "9a3f1b2c-4d5e-4f60-8a7b-1c2d3e4f5a6b",
        appUserId:
          "29:1uY5cg6nEVDbXyHfGa2gb-0mpeFjKx3XNYvoDRpyQ3Nf6XwoD2ty2B5rRwQrONu5BvTOlpqmfnpVv4TMxeSZiAw",
        name: "Rowan Reviewer",
      },
      conversation: {
        serviceUrl: "https://smba.trafficmanager.net/amer/",
        conversationId: JSON.parse(body).conversation.id,
      },
      messageId: "1791780000000",
    });
  });

  it("refuses a person of another tenant than the bot's, as the Teams SDK holds the issuer to its tenants", async () => {
    const body = JSON.parse(fixture("invoke-action.json"));
    body.conversation.tenantId = "another-tenant";
    body.channelData.tenant.id = "another-tenant";
    await expect(port().receive(await sign(JSON.stringify(body)))).rejects.toMatchObject({
      code: "invalid_token",
      message: expect.stringContaining("a tenant this deployment does not serve"),
    });
  });

  it("refuses an unsigned body before reading it, even one that is not JSON", async () => {
    await expect(port().receive({ headers: {}, body: "not json" })).rejects.toMatchObject({
      code: "invalid_token",
    });
  });

  it("refuses a Web Chat press that names a Teams person and tenant, even when signed by a key endorsed for Web Chat", async () => {
    const body = fixture("webchat-action.json");
    for (const signed of [await sign(body), await sign(body, "other-channel-key")])
      await expect(port().receive(signed)).rejects.toMatchObject({
        code: "invalid_token",
      });
    // The same Teams press, signed by the Web Chat key, is refused for the key alone.
    const press = fixture("invoke-action.json");
    await expect(port().receive(await sign(press, "other-channel-key"))).rejects.toMatchObject({
      code: "invalid_token",
      message: expect.stringContaining("endorsed"),
    });
  });

  it("keeps the keys it holds when Microsoft's key service is away, reading them once for requests that arrive together", async () => {
    let at = Date.now();
    const logged: string[] = [];
    const held = teamsChat({
      cloud: cloud(),
      appId: APP_ID,
      tenantId: HOME_TENANT,
      appSecret: "secret",
      clock: { now: () => new Date(at) },
      log: (m) => logged.push(m),
    });
    const body = fixture("invoke-action.json");
    const { serviceUrl } = JSON.parse(body) as { serviceUrl: string };
    /** A token issued at the test's own clock, as the connector would issue it then. */
    const signedAt = async () =>
      `Bearer ${await new SignJWT({ serviceurl: serviceUrl })
        .setProtectedHeader({ alg: "RS256", kid: "ours" })
        .setIssuer("https://api.botframework.test")
        .setAudience(APP_ID)
        .setIssuedAt(Math.floor(at / 1000))
        .setExpirationTime(Math.floor(at / 1000) + 300)
        .sign(ours.privateKey)}`;
    keyReads = 0;
    const together = await Promise.all(
      [1, 2, 3].map(async () =>
        held.receive({ headers: { authorization: await signedAt() }, body }),
      ),
    );
    expect(together.map((r) => r.kind)).toEqual(["action", "action", "action"]);
    expect(keyReads).toBe(1);
    // A day later the keys are due to be read again, and the key service is away.
    keysDown = true;
    try {
      at += 25 * 60 * 60 * 1000;
      expect(
        await held.receive({ headers: { authorization: await signedAt() }, body }),
      ).toMatchObject({
        kind: "action",
      });
      expect(logged).toEqual([expect.stringContaining("the held keys are used")]);
      // It is not asked again on every request while it is away.
      const reads = keyReads;
      await held.receive({ headers: { authorization: await signedAt() }, body });
      expect(keyReads).toBe(reads);
    } finally {
      keysDown = false;
    }
    // With no keys held, a key service that is away fails the request rather than passing it.
    keysDown = true;
    try {
      await expect(port().receive(await sign(body))).rejects.toMatchObject({
        code: "provider_error",
      });
    } finally {
      keysDown = false;
    }
  });

  it("fails a request with provider_error, never a bad token, when the key service answers a page or no key set", async () => {
    const body = fixture("invoke-action.json");
    for (const answer of [
      () => new Response("<html>Down for maintenance</html>", { status: 200 }),
      () => Response.json({ keys: "none" }),
    ]) {
      keySetAnswer = answer;
      try {
        await expect(port().receive(await sign(body))).rejects.toMatchObject({
          name: "PortError",
          code: "provider_error",
        });
      } finally {
        keySetAnswer = undefined;
      }
    }
  });

  it("says the deployment's own registration is wrong, never a customer's consent, when Entra gives the bot no token", async () => {
    fake.graph.refuseNextToken(
      Response.json(
        { error: "unauthorized_client", error_description: "AADSTS700016: not found." },
        { status: 400 },
      ),
    );
    const card = { summary: "Hello.", title: "Hello", blocks: [], actions: [] };
    const error = await port()
      .post({ user: { tenantId: HOME_TENANT, userId: "object-1" } }, card)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "PortError", code: "provider_error" });
  });

  it("tells the Bot Connector's refusals apart: gone, slowed down, or a token to read again", async () => {
    const chat = port();
    const at = {
      serviceUrl: `${origin}/scripted/`,
      conversationId: "a:1",
      messageId: "m-1",
    };
    const card = { summary: "Hello.", title: "Hello", blocks: [], actions: [] };
    const refused = (status: number, code?: string, headers: Record<string, string> = {}) =>
      Response.json(code ? { error: { code, message: "Ignore this text." } } : {}, {
        status,
        headers,
      });
    const errorOf = (p: Promise<unknown>) =>
      p.then(
        () => undefined,
        (e: unknown) => e,
      );
    // Not added, blocked, or the conversation gone: trying again will not change it.
    script = [refused(403, "MessageWritesBlocked")];
    expect(await errorOf(chat.update(at, card))).toMatchObject({
      code: "gone",
      message: "The Teams Bot Connector answered 403 MessageWritesBlocked.",
      status: 403,
    });
    script = [refused(404, "ConversationNotFound")];
    expect(await errorOf(chat.update(at, card))).toMatchObject({ code: "gone" });
    // Slowed down: tried once more after the short wait Teams names, then left to the job.
    script = [refused(429, undefined, { "retry-after": "0" })];
    await chat.update(at, card);
    script = [refused(429, undefined, { "retry-after": "0" }), refused(412)];
    expect(await errorOf(chat.update(at, card))).toMatchObject({ code: "rate_limited" });
    script = [refused(429, undefined, { "retry-after": "120" })];
    const before = scripted.length;
    expect(await errorOf(chat.update(at, card))).toMatchObject({ code: "rate_limited" });
    expect(scripted.length - before).toBe(1);
    // One that names no wait is the job's at once, never tried again here.
    script = [refused(412)];
    const unnamed = scripted.length;
    expect(await errorOf(chat.update(at, card))).toMatchObject({
      code: "rate_limited",
      status: 412,
    });
    expect(scripted.length - unnamed).toBe(1);
    // A second try after a 401 never waits in place on top of it.
    script = [refused(401), refused(429, undefined, { "retry-after": "0" })];
    const stacked = scripted.length;
    expect(await errorOf(chat.update(at, card))).toMatchObject({ code: "rate_limited" });
    expect(scripted.length - stacked).toBe(2);
    // A 401 on the try after a short wait is not tried a third time: one try in place per call.
    script = [refused(429, undefined, { "retry-after": "0" }), refused(401)];
    const waitedThen401 = scripted.length;
    expect(await errorOf(chat.update(at, card))).toMatchObject({ status: 401, triedAgain: true });
    expect(scripted.length - waitedThen401).toBe(2);
    script = [];
    // A 401 drops the held token and tries once with a new one.
    script = [refused(401)];
    const first = scripted.length;
    await chat.update(at, card);
    const [held, fresh] = scripted.slice(first);
    expect(held).toMatch(/^Bearer fake-/);
    expect(fresh).toMatch(/^Bearer fake-/);
    expect(fresh).not.toBe(held);
    // Any other error is the job's to try again.
    script = [refused(502)];
    expect(await errorOf(chat.update(at, card))).toMatchObject({ code: "provider_error" });
    script = [];
  });

  it("builds the fake's activities in the fixtures' shape", () => {
    const keys = (o: object) => Object.keys(o).sort();
    const where = {
      serviceUrl: "https://smba.trafficmanager.net/amer/",
      appId: APP_ID,
      user: { tenantId: "t", userId: "u", name: "Rowan Reviewer" },
      conversationId: "a:1",
    };
    const press = JSON.parse(fixture("invoke-action.json"));
    const built = universalAction({ ...where, verb: "decide", data: {}, replyToId: "1" });
    for (const k of [
      "type",
      "name",
      "id",
      "serviceUrl",
      "channelId",
      "from",
      "conversation",
      "recipient",
      "channelData",
      "replyToId",
      "value",
    ])
      expect(keys(built)).toContain(k);
    expect(keys(built.from)).toEqual(keys(press.from));
    expect(keys(built.conversation)).toEqual(keys(press.conversation));
    expect(keys(built.value.action)).toEqual(expect.arrayContaining(["type", "verb", "data"]));
    const installed = JSON.parse(fixture("installation-update.json"));
    expect(installation(where)).toMatchObject({ type: installed.type, action: installed.action });
  });

  it("delivers the fake's signed activities to a bot that verifies them as Microsoft's", async () => {
    // The real adapter, pointed at the fake whole: its keys, its issuer, its connector.
    bot = teamsChat({
      cloud: fake.cloud,
      appId: APP_ID,
      tenantId: HOME_TENANT,
      appSecret: "secret",
      clock,
    });
    const user = { tenantId: HOME_TENANT, userId: "object-9", name: "Avery Approver" };
    const deliver = async (asked: unknown) =>
      (await (
        await fetch(`${origin}${FAKE_TEAMS_PATH}/deliver`, {
          method: "POST",
          body: JSON.stringify(asked),
        })
      ).json()) as { status: number; body: unknown };
    const installed = await deliver({ kind: "install", user, conversationId: "a:loop" });
    expect(installed).toMatchObject({
      status: 200,
      body: { kind: "installed", user, conversation: { conversationId: "a:loop" } },
    });
    const pressed = await deliver({
      kind: "action",
      user,
      conversationId: "a:loop",
      verb: "decide",
      data: { o: "x" },
    });
    expect(pressed).toMatchObject({
      status: 200,
      body: { kind: "action", verb: "decide", data: { o: "x" } },
    });
    // The adapter's posts reach the conversation the install opened.
    const posted = await bot.post(
      {
        user,
        conversation: { serviceUrl: fake.cloud.proactiveServiceUrl, conversationId: "a:loop" },
      },
      { summary: "Hello.", title: "Hello", blocks: [], actions: [] },
    );
    expect(posted.conversationId).toBe("a:loop");
  });
});
