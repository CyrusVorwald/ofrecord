import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import { type ChatCard, type ChatRequest, isPortError } from "@ofrecord/ports";
import {
  type ChatFixture,
  chatContract,
  type Forgery,
  replayExchanges,
  serve,
  vendorExchanges,
} from "@ofrecord/ports/testing";
import type { ActionsBlockElement, Button, HeaderBlock, KnownBlock } from "@slack/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blocksOf } from "./blocks.ts";
import {
  FAKE_SLACK_PATH,
  FAKE_SLACK_USERS,
  type FakeSlack,
  fakeSlack,
  formOf,
  signedHeaders,
} from "./fake.ts";
import { type SlackHost, slackHost } from "./hosts.ts";
import { slackChat } from "./slack.ts";

/**
 * The Slack adapter against Slack's side of the wire played locally: the fake Slack for the Web
 * API, the OAuth exchanges, and response URLs. The requests are the drafted fixtures under
 * src/fixtures (its README names their source): `block_actions` payloads shaped from Slack's reference
 * (https://docs.slack.dev/reference/interaction-payloads/block_actions-payload), a press of a
 * decision button, of the Open in OfRecord button, and one from a workspace in an Enterprise
 * organization, with made-up ids; no live workspace was used. Each is signed here as Slack signs.
 */
const APP_ID = "A07R1D2F3GH";
const SECRET = "8f742231b10e8888abcd99yyyzzz85a5";
const CLIENT = { clientId: "7000000000.7000000001", clientSecret: "client-secret" };
const fixture = (name: string) =>
  JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8")) as Record<
    string,
    unknown
  >;

let server: Server;
let origin = "";
let fake: FakeSlack;
/** The Web API's refusal of the next message posted or rewritten, for the contract. */
const refusals: Response[] = [];
/** Slack's own error words (docs.slack.dev/reference/methods/chat.postMessage, Errors). */
const refuseWith = (error: string) => () => {
  refusals.push(Response.json({ ok: false, error }));
};

/** The Web API's answers for the error tests, in order. */
let script: Response[] = [];
let scriptedCalls = 0;

beforeAll(async () => {
  let surface: ((r: Request) => Promise<Response>) | undefined;
  const served = await serve(async (request) => {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/scripted/")) {
      scriptedCalls += 1;
      return script.shift() ?? Response.json({ ok: true, channel: "D1", ts: "1.1" });
    }
    const refusal = /\/api\/chat\.(postMessage|update)$/.test(path) ? refusals.shift() : undefined;
    if (refusal) return refusal;
    if (path.startsWith(FAKE_SLACK_PATH) && surface) return surface(request);
    return new Response(null, { status: 404 });
  });
  server = served.server;
  origin = served.origin;
  fake = fakeSlack({
    publicUrl: origin,
    appId: APP_ID,
    ...CLIENT,
    signingSecret: SECRET,
    actionsEndpoint: `${origin}/actions`,
    eventsEndpoint: `${origin}/events`,
  });
  surface = fake.surface.fetch;
});

afterAll(() => {
  server?.close();
});

const clock = { now: () => new Date() };
const port = (host: SlackHost = fake.host) =>
  slackChat({ host, appId: APP_ID, ...CLIENT, signingSecret: SECRET, clock });

/** A token the fake honours, from an install through its own pages. */
async function botToken(): Promise<string> {
  const chat = port();
  const redirectUri = `${origin}/installed`;
  const approve = await fetch(
    `${origin}${FAKE_SLACK_PATH}/oauth/v2/approve?redirect_uri=${encodeURIComponent(redirectUri)}&state=s`,
    { redirect: "manual" },
  );
  const code = new URL(approve.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const grant = await chat.oauth?.install({ code, redirectUri });
  return grant?.token ?? "";
}

/** The fixture's press, its response URL one the fake answers, as a form body. */
function pressBody(
  name = "block-actions.json",
  edit: (p: Record<string, unknown>) => void = () => {},
) {
  const payload = fixture(name);
  payload.response_url = fake.replyUrl("D07QK2C1P0R", "1791780000.000100");
  edit(payload);
  return formOf(payload);
}

const SHARED_URL =
  "https://ofrecord.test/projects/purchasing/cases/0199d0a1-0000-7000-8000-0000000000c1";

/** The `link_shared` fixture, edited as a case needs. */
function linkShared(edit: (e: Record<string, unknown>) => void = () => {}) {
  const event = fixture("event-link-shared.json");
  edit(event);
  return event;
}

/** The request Slack would send with `body`, signed, or forged as asked. */
async function sign(body: string, forgery?: Forgery): Promise<ChatRequest> {
  if (forgery === "unsigned") return { headers: {}, body };
  const now = Math.floor(Date.now() / 1000);
  const at = forgery === "expired" ? now - 6 * 60 : now;
  const headers = signedHeaders(forgery === "other-key" ? "another-secret" : SECRET, body, at);
  return { headers, body };
}

const sentCards = async (): Promise<unknown[]> =>
  (await (await fetch(`${origin}${FAKE_SLACK_PATH}/sent`)).json()) as unknown[];

type Json = Record<string, unknown>;

/** A message as `chat.postMessage` takes it, its blocks in Slack's own types. */
type Message = { text?: string; blocks?: KnownBlock[] };

/**
 * What Slack would refuse in a message that its types cannot say
 * (https://docs.slack.dev/reference/block-kit/blocks): the limits of a header, a label, a value,
 * the blocks and the buttons; unique action ids; a button that goes somewhere; and the `text` a
 * notification reads. Also the product's rule that a context holds plain text alone. The shapes
 * themselves, block and element types and `plain_text` where Slack wants it, are `@slack/types`',
 * which `blocks.ts` is built with.
 */
function problems(payload: unknown): string[] {
  const { text, blocks = [] } = payload as Message;
  return [
    ...(text ? [] : ["no text"]),
    ...(blocks.length > 0 && blocks.length <= 50 ? [] : [`${blocks.length} blocks`]),
    ...blocks.flatMap(blockProblems),
  ];
}

function blockProblems(block: KnownBlock): string[] {
  if (block.type === "header")
    return block.text.text.length <= 150 ? [] : ["a header past 150 characters"];
  if (block.type === "context")
    return block.elements.every((e) => e.type === "plain_text")
      ? []
      : ["a context element that is not plain text"];
  if (block.type === "actions") return buttonProblems(block.elements);
  return [];
}

function buttonProblems(elements: ActionsBlockElement[]): string[] {
  const buttons = elements.filter((e): e is Button => e.type === "button");
  const ids = buttons.map((b) => b.action_id);
  return [
    ...(new Set(ids).size === ids.length ? [] : ["two buttons with one action id"]),
    ...(buttons.length <= 25 ? [] : ["more than 25 buttons"]),
    ...buttons.flatMap((b) => [
      ...(b.text.text.length <= 75 ? [] : ["a label past 75 characters"]),
      ...(b.value === undefined || b.value.length <= 2000 ? [] : ["a value past 2000"]),
      ...(b.url === undefined || URL.canParse(b.url) ? [] : ["a button URL that is not one"]),
      ...(b.value === undefined && b.url === undefined ? ["a button that carries nothing"] : []),
    ]),
  ];
}

const decisionButtons = (payload: unknown) =>
  (((payload as Json).blocks as Json[] | undefined) ?? [])
    .filter((b) => b.type === "actions")
    .flatMap((b) => b.elements as Json[])
    .filter((b) => String(b.action_id).startsWith("decide:"))
    .map((b) => String((b.text as Json).text));

chatContract("slack", async (): Promise<ChatFixture> => {
  const token = await botToken();
  const chat = port();
  return {
    port: {
      ...chat,
      // The contract's made-up token and person stand for the fake's own.
      post: (to, card) =>
        chat.post(
          { ...to, user: { ...to.user, userId: FAKE_SLACK_USERS[1].id }, access: { token } },
          card,
        ),
      update: (at, card) => chat.update(at, card, { token }),
      unfurl: (link, answer) =>
        (chat.unfurl as NonNullable<typeof chat.unfurl>)(link, answer, { token }),
    },
    sign,
    forgeries: ["unsigned", "other-key", "expired"],
    requests: {
      press: pressBody(),
      other: pressBody("block-actions-open.json"),
      elsewhere: pressBody("block-actions.json", (p) => {
        p.trigger_id = "1791780099.1.ffff";
      }),
      link: { body: JSON.stringify(linkShared()), url: SHARED_URL },
    },
    pressData: JSON.parse(String((fixture("block-actions.json").actions as Json[])[0]?.value)),
    problems,
    decisionButtons,
    sent: sentCards,
    refuse: {
      gone: refuseWith("channel_not_found"),
      access_revoked: refuseWith("token_revoked"),
      // A wait too long to wait in place goes to the job, which waits as long as Slack named.
      rate_limited: () => {
        refusals.push(
          Response.json(
            { ok: false, error: "ratelimited" },
            { status: 429, headers: { "retry-after": "30" } },
          ),
        );
      },
      provider_error: refuseWith("fatal_error"),
    },
  };
});

describe("Slack's link previews (wave 7, CMP-7)", () => {
  const read = async (event: unknown) => port().receive(await sign(JSON.stringify(event)));

  it("answers the Events URL's check with its challenge, once its signature holds", async () => {
    const check = fixture("event-url-verification.json");
    expect(await read(check)).toEqual({
      kind: "handshake",
      answer: { challenge: check.challenge },
    });
    const unsigned = port().receive(await sign(JSON.stringify(check), "unsigned"));
    await expect(unsigned).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
  });

  it("reads link_shared as the link, who posted it, the workspace, and where the previews go", async () => {
    expect(await read(linkShared())).toEqual({
      kind: "link",
      urls: [SHARED_URL],
      user: { tenantId: "T0FAKE0001", userId: "U0FAKEAPPR" },
      at: { unfurl_id: "C07QK2C1P0R.1791780000.000200.abcdef", source: "conversations_history" },
      later: true,
      // A posted message in a channel Slack says is not shared: its poster may be asked (B1).
      posted: { conversationId: "C07QK2C1P0R", messageId: "1791780000.000200" },
    });
    // Without a composer's id, the message by its channel and timestamp.
    const posted = await read(
      linkShared((e) => {
        const inner = e.event as Record<string, unknown>;
        delete inner.unfurl_id;
        delete inner.source;
      }),
    );
    expect(posted).toMatchObject({ at: { channel: "C07QK2C1P0R", ts: "1791780000.000200" } });
  });

  it("asks no one where Slack cannot say the channel is the workspace's own: the composer, or no shared flag (S2)", async () => {
    const composer = await read(
      linkShared((e) => {
        const inner = e.event as Record<string, unknown>;
        inner.channel = "COMPOSER";
        inner.source = "composer";
        inner.message_ts =
          "U0FAKEAPPR-909b5454-75f8-4ac4-b325-1b40e230bbd8-gryl3kb80b3wm49ihzoo35fyqoq08n2y";
      }),
    );
    expect(composer).toMatchObject({ kind: "link" });
    expect(composer).not.toHaveProperty("posted");
    const unsaid = await read(linkShared((e) => delete e.is_ext_shared_channel));
    expect(unsaid).not.toHaveProperty("posted");
  });

  it("keys a workspace's install by the installation's workspace, not the event's (N1)", async () => {
    const elsewhere = await read(linkShared((e) => (e.team_id = "T0ELSEWHERE")));
    expect(elsewhere).toMatchObject({ user: { tenantId: "T0FAKE0001" } });
  });

  it("ignores Slack's retry of an event it was answered for (N3)", async () => {
    const body = JSON.stringify(linkShared());
    const signed = await sign(body);
    const again = await port().receive({
      ...signed,
      headers: { ...signed.headers, "x-slack-retry-num": "1" },
    });
    expect(again).toEqual({ kind: "ignored" });
  });

  it("keys an org-wide install by its Enterprise organization, as a press is keyed", async () => {
    const org = await read(
      linkShared((e) => {
        e.enterprise_id = "E0FAKE0001";
        e.authorizations = [
          { enterprise_id: "E0FAKE0001", team_id: null, is_enterprise_install: true },
        ];
      }),
    );
    expect(org).toMatchObject({ kind: "link", user: { tenantId: "E0FAKE0001" } });
  });

  it("ignores a channel shared with another organization, every other event, and refuses another app's", async () => {
    expect(await read(linkShared((e) => (e.is_ext_shared_channel = true)))).toEqual({
      kind: "ignored",
    });
    expect(
      await read(linkShared((e) => ((e.event as Record<string, unknown>).type = "app_mention"))),
    ).toEqual({ kind: "ignored" });
    const other = read(linkShared((e) => (e.api_app_id = "A0SOMEONEELSE")));
    await expect(other).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
    const broken = port().receive(await sign("{ not json"));
    await expect(broken).rejects.toSatisfy((e) => isPortError(e, "invalid_input"));
  });

  it("previews by chat.unfurl after the answer, or asks Slack to prompt the person to connect", async () => {
    const token = await botToken();
    const link = await read(linkShared());
    if (link.kind !== "link") throw new Error(`read as ${link.kind}`);
    const chat = port();
    const unfurl = chat.unfurl as NonNullable<typeof chat.unfurl>;
    const preview: ChatCard = {
      summary: "Purchase request, case 12. In Review.",
      eyebrow: "Purchase request",
      title: "Case 12",
      blocks: [{ kind: "text", text: "Waiting on Rowan Reviewer for Legal review." }],
      actions: [{ kind: "open", label: "Open in OfRecord", url: SHARED_URL }],
    };
    const answered = unfurl(link, { previews: [{ url: SHARED_URL, card: preview }] }, { token });
    expect(answered).toMatchObject({ status: 200, body: "" });
    const said: string[] = [];
    await answered.reply?.((m) => said.push(m));
    expect(said).toEqual([]);
    const sent = (await sentCards()).at(-1) as Json;
    expect(sent).toMatchObject({ unfurl_id: link.at.unfurl_id, source: "conversations_history" });
    expect(JSON.stringify((sent.unfurls as Json)[SHARED_URL])).toContain(
      "Waiting on Rowan Reviewer for Legal review.",
    );
    await unfurl(
      link,
      { connect: { url: "https://ofrecord.test/chat/connect/t", text: "Connect your account." } },
      { token },
    ).reply?.(() => {});
    expect((await sentCards()).at(-1)).toMatchObject({
      user_auth_required: true,
      user_auth_url: "https://ofrecord.test/chat/connect/t",
      user_auth_message: "Connect your account.",
    });
    // The question to the poster goes to them alone, in the channel, where Slack said it was posted.
    const posted = await read(linkShared());
    if (posted.kind !== "link") throw new Error(`read as ${posted.kind}`);
    const question: ChatCard = {
      summary: "Show where Case 12 stands to everyone here?",
      title: "Case 12",
      blocks: [],
      actions: [
        { kind: "choose", label: "Show", data: { k: "preview", show: "1" }, primary: true },
        { kind: "choose", label: "Not now", data: { k: "preview", show: "0" } },
      ],
    };
    await unfurl(
      posted,
      { previews: [{ url: SHARED_URL, card: preview }], offer: question },
      {
        token,
      },
    ).reply?.(() => {});
    const asked = (await sentCards()).at(-1) as Json;
    expect(asked).toMatchObject({ channel: "C07QK2C1P0R", user: "U0FAKEAPPR" });
    expect(JSON.stringify(asked)).toContain('"action_id":"choose:0"');
    // A refusal is said and changes nothing.
    const refused: string[] = [];
    await unfurl(link, { previews: [] }, { token: "xoxb-ended" }).reply?.((m) => refused.push(m));
    expect(refused).toEqual([expect.stringMatching(/^chat\.unfurl_failed: /)]);
  });
});

describe("the Slack adapter", () => {
  it("reads the press fixture's person, conversation, message, press, and reply address as Slack signed them", async () => {
    const body = pressBody();
    const read = await port().receive(await sign(body));
    expect(read).toEqual({
      kind: "action",
      interactionId: "1791780031.7464928735.4fd5bba3c1e3a2f1d9b8c7e6a5f4d3c2",
      verb: "decide",
      data: {
        o: "0199d0a1-0000-7000-8000-00000000000a",
        c: "0199d0a1-0000-7000-8000-00000000000c",
        v: "7",
        e: "",
        outcome: "Approve",
      },
      user: { tenantId: "T07QJ3L5N8A", userId: "U07QK2B9M4D", name: "rowan.reviewer" },
      conversation: { serviceUrl: fake.host.api, conversationId: "D07QK2C1P0R" },
      messageId: "1791780000.000100",
      replyUrl: expect.stringContaining(`${FAKE_SLACK_PATH}/hooks/`),
    });
  });

  it("names a person in an Enterprise organization by the organization, whose user ids span its workspaces", async () => {
    const read = await port().receive(await sign(pressBody("block-actions-enterprise.json")));
    expect(read).toMatchObject({ user: { tenantId: "E07PZ1A2B3C", userId: "W07QK2B9M4D" } });
  });

  it("names a press under a workspace's own install by the workspace, even inside an Enterprise organization", async () => {
    // Bolt keys an installation `isEnterpriseInstall ? enterpriseId : teamId`; two workspaces of one
    // Enterprise organization, each added on its own, must not share one tenant.
    const body = pressBody("block-actions-enterprise.json", (p) => {
      p.is_enterprise_install = false;
    });
    const read = await port().receive(await sign(body));
    expect(read).toMatchObject({ user: { tenantId: "T07QJ3L5N8A", userId: "W07QK2B9M4D" } });
  });

  it("keeps a response URL only when it is Slack's own, on the profile's host", async () => {
    const body = pressBody("block-actions.json", (p) => {
      p.response_url = "https://hooks.slack.com.evil.test/actions/T/1/x";
    });
    const commercial = slackChat({
      host: slackHost("slack.com"),
      appId: APP_ID,
      ...CLIENT,
      signingSecret: SECRET,
      clock,
    });
    const read = await commercial.receive(await sign(body));
    expect(read.kind).toBe("action");
    expect(read).not.toHaveProperty("replyUrl");
    const real = await commercial.receive(await sign(formOf(fixture("block-actions.json"))));
    expect(real).toMatchObject({
      replyUrl: expect.stringMatching(/^https:\/\/hooks\.slack\.com\//),
    });
  });

  it("refuses before parsing: a timestamp from the future, a signature in another form, another app, and a body Slack does not send", async () => {
    const body = pressBody();
    const later = Math.floor(Date.now() / 1000) + 6 * 60;
    const refusals: [ChatRequest, string][] = [
      [{ headers: signedHeaders(SECRET, body, later), body }, "invalid_token"],
      [
        { headers: { ...signedHeaders(SECRET, body), "x-slack-signature": "v1=abc" }, body },
        "invalid_token",
      ],
      [
        await sign(
          pressBody("block-actions.json", (p) => {
            p.api_app_id = "A0ANOTHER";
          }),
        ),
        "invalid_token",
      ],
      [await sign("not a form"), "invalid_input"],
      [await sign("payload=%7Bnope"), "invalid_input"],
    ];
    for (const [request, code] of refusals)
      await expect(port().receive(request)).rejects.toSatisfy((e) =>
        isPortError(e, code as "invalid_token"),
      );
  });

  it("answers at once with 200 and nothing, and replies in place, or beside the card for an offer to connect", async () => {
    const chat = port();
    const pressed = await chat.receive(await sign(pressBody()));
    if (pressed.kind !== "action") throw new Error("not a press");
    const card: ChatCard = {
      summary: "Connect.",
      title: "Connect your Slack account",
      blocks: [],
      actions: [],
    };
    const inPlace = chat.answer(card, pressed);
    expect(inPlace).toMatchObject({ status: 200, body: "" });
    await inPlace.reply?.(() => {});
    expect((await sentCards()).at(-1)).toMatchObject({ replace_original: true });
    await chat.answer({ ...card, aside: true }, pressed).reply?.(() => {});
    expect((await sentCards()).at(-1)).toMatchObject({
      response_type: "ephemeral",
      replace_original: false,
    });
    // A response URL that has gone is said in the log, never thrown at the request.
    const logged: string[] = [];
    await chat
      .answer(card, { ...pressed, replyUrl: `${fake.host.replyPrefix}gone` })
      .reply?.((m) => logged.push(m));
    expect(logged).toEqual([expect.stringContaining("chat.reply_failed")]);
  });

  it("draws text literally, cuts to Slack's limits, and sends a decision it cannot carry to OfRecord", () => {
    const long = "x".repeat(2100);
    const blocks = blocksOf({
      summary: "s",
      title: `*Laptop* <for> ${"y".repeat(200)}`,
      blocks: Array.from({ length: 60 }, (_, i) => ({ kind: "text" as const, text: `line ${i}` })),
      actions: [
        { kind: "decide", label: "Approve", confirmation: "Approve ends it.", data: { o: long } },
        { kind: "open", label: "Open in OfRecord", url: "https://ofrecord.test/c" },
      ],
    });
    expect(blocks.length).toBe(50);
    const header = blocks.find((b): b is HeaderBlock => b.type === "header");
    expect(header?.text.text).toMatch(/^\*Laptop\* <for> y+…$/);
    expect(header?.text.text).toHaveLength(150);
    expect(JSON.stringify(blocks)).toContain("Open it in OfRecord to decide.");
    expect(JSON.stringify(blocks)).not.toContain("Approve ends it.");
    expect(decisionButtons({ blocks })).toEqual([]);
  });

  it("gives each decision button a spoken name and the first the primary style", () => {
    const blocks = blocksOf({
      summary: "s",
      title: "Laptop for Rowan",
      blocks: [],
      actions: [
        { kind: "decide", label: "Approve", confirmation: "a", data: { o: "1" } },
        { kind: "decide", label: "Approve with note", confirmation: "b", data: { o: "2" } },
      ],
    });
    const actions = blocks.at(-1);
    if (actions?.type !== "actions") throw new Error("The card ends in no buttons.");
    const [first, second] = actions.elements;
    expect(first).toMatchObject({
      style: "primary",
      accessibility_label: "Approve: Laptop for Rowan",
    });
    expect(second).not.toHaveProperty("style");
  });

  // Each refusal's code is the chat contract's; here, the one wait in place and no token.
  it("waits once in place for a short wait Slack names, and sends nothing without a token", async () => {
    const chat = port({ ...fake.host, api: `${origin}/scripted/` });
    const at = { serviceUrl: "x", conversationId: "D1", messageId: "1.1" };
    const access = { token: "xoxb-1" };
    const card: ChatCard = { summary: "s", title: "t", blocks: [], actions: [] };
    script = [
      new Response(JSON.stringify({ ok: false, error: "ratelimited" }), {
        status: 429,
        headers: { "retry-after": "0" },
      }),
      Response.json({ ok: true }),
    ];
    scriptedCalls = 0;
    await chat.update(at, card, access);
    expect(scriptedCalls).toBe(2);
    script = [
      new Response(null, { status: 429, headers: { "retry-after": "30" } }),
      Response.json({ ok: true }),
    ];
    await expect(chat.update(at, card, access)).rejects.toSatisfy(
      (e) =>
        isPortError(e, "rate_limited") && (e as { retryAfterMs?: number }).retryAfterMs === 30_000,
    );
    // A 429 naming no wait goes to the job at once, never tried again in place.
    script = [new Response(null, { status: 429 }), Response.json({ ok: true })];
    scriptedCalls = 0;
    await expect(chat.update(at, card, access)).rejects.toSatisfy(
      (e) =>
        isPortError(e, "rate_limited") &&
        (e as { retryAfterMs?: number }).retryAfterMs === undefined,
    );
    expect(scriptedCalls).toBe(1);
    // A body that is not a JSON object is the Web API's error, an array among them.
    script = [Response.json([{ ok: true }])];
    await expect(chat.update(at, card, access)).rejects.toSatisfy(
      (e) =>
        isPortError(e, "provider_error") &&
        (e as Error).message === "The Slack Web API answered a body that is not a JSON object.",
    );
    // With no token, nothing is sent.
    await expect(chat.update(at, card)).rejects.toSatisfy((e) => isPortError(e, "access_revoked"));
  });

  it("keys an org-wide install by its Enterprise organization, and refuses an answer without a conversation or an ID token that reads", async () => {
    const chat = port({ ...fake.host, api: `${origin}/scripted/` });
    const oauth = chat.oauth;
    if (!oauth) throw new Error("no OAuth");
    script = [
      Response.json({
        ok: true,
        access_token: "xoxb-e",
        token_type: "bot",
        scope: "chat:write,im:write",
        is_enterprise_install: true,
        team: null,
        enterprise: { id: "E0GRID01", name: "Acme Grid" },
      }),
    ];
    expect(await oauth.install({ code: "c", redirectUri: `${origin}/i` })).toEqual({
      tenantId: "E0GRID01",
      enterpriseId: "E0GRID01",
      name: "Acme Grid",
      scopes: ["chat:write", "im:write"],
      token: "xoxb-e",
    });
    // An install that names no scopes would show the workspace as missing every one.
    script = [
      Response.json({
        ok: true,
        access_token: "xoxb-e",
        token_type: "bot",
        team: { id: "T0FAKE0001" },
      }),
    ];
    await expect(oauth.install({ code: "c", redirectUri: `${origin}/i` })).rejects.toSatisfy((e) =>
      isPortError(e, "provider_error"),
    );
    const card: ChatCard = { summary: "s", title: "t", blocks: [], actions: [] };
    script = [Response.json({ ok: true, channel: {} })];
    await expect(
      chat.post({ user: { tenantId: "T1", userId: "U1" }, access: { token: "xoxb-1" } }, card),
    ).rejects.toSatisfy(
      (e) =>
        isPortError(e, "provider_error") &&
        (e as Error).message === "Slack opened no conversation.",
    );
    for (const answered of [{ ok: true }, { ok: true, id_token: "a.not-json.c" }]) {
      script = [Response.json(answered)];
      await expect(
        oauth.signIn({ code: "c", redirectUri: `${origin}/c`, nonce: "n" }),
      ).rejects.toSatisfy((e) => isPortError(e, "provider_error"));
    }
  });

  it("stands in for Slack's consent pages, saying so, and returns a cancel as Slack does, with an error for a code", async () => {
    const redirectUri = `${origin}/installed`;
    const query = `redirect_uri=${encodeURIComponent(redirectUri)}&state=s`;
    const consent = await (
      await fetch(`${origin}${FAKE_SLACK_PATH}/oauth/v2/authorize?${query}`)
    ).text();
    expect(consent).toContain("This page stands in for Slack in the demo.");
    expect(consent).toContain(`${FAKE_SLACK_PATH}/oauth/v2/cancel?`);
    for (const path of ["oauth/v2/cancel", "openid/connect/cancel"]) {
      const cancelled = await fetch(`${origin}${FAKE_SLACK_PATH}/${path}?${query}`, {
        redirect: "manual",
      });
      const back = new URL(cancelled.headers.get("location") ?? "");
      expect([
        back.pathname,
        back.searchParams.get("error"),
        back.searchParams.get("state"),
      ]).toEqual(["/installed", "access_denied", "s"]);
      expect(back.searchParams.has("code")).toBe(false);
    }
  });

  it("adds the app by OAuth v2, signs a person in by OpenID Connect with the sign-in's nonce, and revokes a token", async () => {
    const chat = port();
    const oauth = chat.oauth;
    if (!oauth) throw new Error("no OAuth");
    const install = new URL(
      oauth.authorizeUrl("install", { state: "st", redirectUri: `${origin}/i`, nonce: "n" }),
    );
    expect(Object.fromEntries(install.searchParams)).toEqual({
      client_id: CLIENT.clientId,
      scope: "chat:write,im:write,links:read,links:write",
      redirect_uri: `${origin}/i`,
      state: "st",
    });
    const signIn = new URL(
      oauth.authorizeUrl("sign-in", { state: "st", redirectUri: `${origin}/c`, nonce: "n1" }),
    );
    expect(signIn.searchParams.get("scope")).toBe("openid profile");
    expect(signIn.searchParams.get("nonce")).toBe("n1");
    const person = FAKE_SLACK_USERS[1];
    const codeFor = async (nonce: string) => {
      const answered = await fetch(
        `${origin}${FAKE_SLACK_PATH}/openid/connect/approve?user=${person.id}&nonce=${nonce}&state=st&redirect_uri=${encodeURIComponent(`${origin}/c`)}`,
        { redirect: "manual" },
      );
      return new URL(answered.headers.get("location") ?? "").searchParams.get("code") ?? "";
    };
    expect(
      await oauth.signIn({ code: await codeFor("n1"), redirectUri: `${origin}/c`, nonce: "n1" }),
    ).toEqual({ tenantId: "T0FAKE0001", userId: person.id, name: person.realName });
    await expect(
      oauth.signIn({ code: await codeFor("n1"), redirectUri: `${origin}/c`, nonce: "n2" }),
    ).rejects.toSatisfy((e) => isPortError(e, "invalid_token"));
    const token = await botToken();
    const user = { tenantId: "T0FAKE0001", userId: person.id };
    const card: ChatCard = { summary: "s", title: "t", blocks: [], actions: [] };
    await chat.post({ user, access: { token } }, card);
    await oauth.revoke({ token });
    await oauth.revoke({ token });
    await expect(chat.post({ user, access: { token } }, card)).rejects.toSatisfy((e) =>
      isPortError(e, "access_revoked"),
    );
  });
});

/**
 * The adapter on Slack's own exchanges (`exchanges/chat.*.json`): recorded by
 * `pnpm --filter @ofrecord/adapter-slack test:live` once it has run, Slack's published examples until then.
 */
describe("the Slack adapter on Slack's own exchanges", () => {
  it("opens the person's conversation, posts a card there, and rewrites it, asking only what the exchanges answer", async () => {
    const replay = replayExchanges(
      vendorExchanges(new URL("./exchanges/", import.meta.url), "chat"),
    );
    const served = await serve((request) => replay.fetch(request));
    try {
      const chat = port({ ...slackHost("slack.com"), api: `${served.origin}/slack/api/` });
      const access = { token: "xoxb-replayed" };
      const card: ChatCard = {
        summary: "Approval is waiting on you.",
        title: "Laptop",
        blocks: [],
        actions: [],
      };
      const posted = await chat.post({ user: { tenantId: "T1", userId: "U1" }, access }, card);
      expect(posted.conversationId).not.toBe("");
      expect(posted.messageId).toMatch(/^\d+\.\d+$/);
      await chat.update(posted, { ...card, summary: "You chose Approve." }, access);
      expect(replay.unmatched()).toEqual([]);
      expect(replay.unused()).toEqual([]);
    } finally {
      await new Promise<void>((done) => served.server.close(() => done()));
    }
  });
});
