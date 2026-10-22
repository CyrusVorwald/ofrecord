import { randomUUID } from "node:crypto";
import type { HttpSurface } from "@ofrecord/ports";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { type FakeUser, installation, universalAction } from "./activities.ts";
import type { TeamsCloud } from "./cloud.ts";
import { type FakeGraph, fakeGraph } from "./fake-graph.ts";
import { TAB_SCOPE } from "./tab.ts";

/**
 * A local Microsoft Teams for development and the browser tests (ADR 0014; docs/deployment-
 * profiles.md, Teams): Microsoft's side of the wire, served at `/fake-teams` by the dev profile
 * only. It publishes OpenID metadata and a signing key, as the Bot Connector does; answers the
 * bot's token request; records the conversations it opens and every card it posts and rewrites;
 * and delivers activities to the bot's endpoint, each signed with a JWT the real adapter verifies
 * as it verifies Microsoft's. So the full loop runs without a tenant: an install, a card, a press,
 * "Recording your decision…", and the rewritten card.
 */
export const FAKE_TEAMS_PATH = "/fake-teams";

interface Message {
  id: string;
  /** Each version of the card, oldest first: the post, then every rewrite. */
  cards: unknown[];
}

interface Conversation {
  id: string;
  tenantId: string;
  members: unknown[];
  messages: Message[];
}

export interface FakeTeams {
  surface: HttpSurface;
  /** The cloud the Teams adapter is pointed at to talk to this fake. */
  cloud: TeamsCloud;
  /** Graph's meetings and calendars, answered from the recording (fake-graph.ts). */
  graph: FakeGraph;
}

type Json = Record<string, unknown>;
/** Outlook on the web as the fake writes its links; `.test` is reserved, so nothing calls it. */
const FAKE_OUTLOOK_WEB = "https://outlook.ofrecord.test";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const notFound = () => json({ error: { code: "NotFound" } }, 404);

export function fakeTeams(options: {
  /** The origin the process is reached at, which the fake's addresses are built on. */
  publicUrl: string;
  appId: string;
  /** Where the bot's messaging endpoint is, on the same process. */
  botEndpoint: string;
}): FakeTeams {
  const base = `${new URL(options.publicUrl).origin}${FAKE_TEAMS_PATH}`;
  const cloud: TeamsCloud = {
    loginEndpoint: `${base}/login`,
    botScope: "https://api.botframework.com/.default",
    openIdMetadataUrl: `${base}/openid`,
    tokenIssuer: base,
    proactiveServiceUrl: `${base}/service/`,
    graph: `${base}/graph`,
    teamsWeb: `${base}/web`,
    // Outlook's links are only parsed, never opened: a reserved host stands for it.
    outlookWeb: [FAKE_OUTLOOK_WEB],
    frameAncestors: [new URL(options.publicUrl).origin],
  };
  const keys = (async () => {
    const pair = await generateKeyPair("RS256", { extractable: true });
    const kid = randomUUID();
    // Endorsed for Teams, as Microsoft endorses each key for the channels it signs for.
    const jwk: JWK & { endorsements: string[] } = {
      ...(await exportJWK(pair.publicKey)),
      kid,
      alg: "RS256",
      use: "sig",
      endorsements: ["msteams"],
    };
    return { ...pair, kid, jwk };
  })();
  const issued = new Set<string>();
  const graph = fakeGraph({ base, validateEndpoints: true });
  /** Each activity feed entry Graph was asked to send, in order. */
  const notifications: { userId: string; body: Json }[] = [];

  /** A Teams single sign-on token for a person, as Entra issues one for the tab (version 2). */
  async function ssoToken(asked: Json) {
    const { privateKey, kid } = await keys;
    const tenantId = String(asked.tenantId);
    return new SignJWT({
      tid: tenantId,
      oid: asked.userId,
      name: asked.name,
      ver: "2.0",
      scp: typeof asked.scope === "string" ? asked.scope : TAB_SCOPE,
    })
      .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
      .setIssuer(`${cloud.loginEndpoint}/${tenantId}/v2.0`)
      .setAudience(String(asked.audience))
      .setSubject(`pairwise-${String(asked.userId)}`)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
  }
  const conversations = new Map<string, Conversation>();

  /** Signs an activity as the Bot Connector would, and posts it to the bot. */
  async function deliver(activity: Json) {
    const { privateKey, kid } = await keys;
    const token = await new SignJWT({ serviceurl: activity.serviceUrl })
      .setProtectedHeader({ alg: "RS256", kid, typ: "JWT" })
      .setIssuer(cloud.tokenIssuer)
      .setAudience(options.appId)
      .setIssuedAt()
      .setNotBefore("0s")
      .setExpirationTime("5m")
      .sign(privateKey);
    const answered = await fetch(options.botEndpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(activity),
    });
    const text = await answered.text();
    return { status: answered.status, body: text ? JSON.parse(text) : null, activity };
  }

  /** Where an activity for `asked` comes from: its person and their conversation with the app. */
  const whereFor = (asked: Json) => ({
    serviceUrl: cloud.proactiveServiceUrl,
    appId: options.appId,
    user: asked.user as FakeUser,
    conversationId:
      typeof asked.conversationId === "string" ? asked.conversationId : `a:${randomUUID()}`,
  });

  /** The app added for a person, opening their conversation here. */
  function installFor(asked: Json): Json {
    const where = whereFor(asked);
    if (!conversations.has(where.conversationId))
      conversations.set(where.conversationId, {
        id: where.conversationId,
        tenantId: where.user.tenantId,
        members: [where.user],
        messages: [],
      });
    return installation(where);
  }

  /** A press of a verb with its data on a message, or a refresh. */
  const actionFor = (asked: Json): Json =>
    universalAction({
      ...whereFor(asked),
      verb: String(asked.verb),
      data: (asked.data as Json) ?? {},
      ...(typeof asked.replyToId === "string" ? { replyToId: asked.replyToId } : {}),
      ...(typeof asked.id === "string" ? { id: asked.id } : {}),
    });

  const builders: Record<string, (asked: Json) => Json> = {
    install: installFor,
    action: actionFor,
  };

  const bearer = (request: Request) => {
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    return issued.has(token) || graph.isAppToken(token);
  };

  /** The card a message carries. */
  const cardIn = (body: Json) =>
    (body.attachments as { content: unknown }[] | undefined)?.[0]?.content;

  /** The Bot Connector: open a conversation, post a message, rewrite one; by the path's length. */
  const connector: Record<string, (body: Json, at: string[]) => Response> = {
    "POST 2": (body) => {
      const id = `a:${randomUUID()}`;
      const members = body.members as unknown[];
      conversations.set(id, { id, tenantId: String(body.tenantId), members, messages: [] });
      return json({ id }, 201);
    },
    "POST 4": (body, at) => {
      const conversation = conversations.get(decodeURIComponent(at[2] ?? ""));
      if (!conversation) return notFound();
      const id = String(Date.now() + conversation.messages.length);
      conversation.messages.push({ id, cards: [cardIn(body)] });
      return json({ id }, 201);
    },
    "PUT 5": (body, at) => {
      const conversation = conversations.get(decodeURIComponent(at[2] ?? ""));
      const message = conversation?.messages.find((m) => m.id === decodeURIComponent(at[4] ?? ""));
      if (!message) return notFound();
      message.cards.push(cardIn(body));
      return json({ id: message.id });
    },
  };

  /**
   * Teams' answers to the next cards posted or rewritten, in place of the fake's, as a test or the
   * dev demo asks (`POST /fake-teams/refuse {"status": 403, "code": "MessageWritesBlocked"}`, with
   * an optional `retryAfter` in seconds): the Bot Connector's refusal, or Graph's for the feed.
   */
  const refusals: Response[] = [];
  const answerable = (status: unknown): status is number =>
    Number.isInteger(status) && (status as number) >= 200 && (status as number) <= 599;
  const refusalOf = (asked: Json) =>
    new Response(
      JSON.stringify(asked.code ? { error: { code: asked.code, message: asked.code } } : {}),
      {
        // A refusal asked for with no status, or one no HTTP answer has, is a bad request.
        status: answerable(asked.status) ? asked.status : 400,
        headers: {
          "content-type": "application/json",
          ...(asked.retryAfter === undefined ? {} : { "retry-after": String(asked.retryAfter) }),
        },
      },
    );

  async function service(request: Request, parts: string[]): Promise<Response> {
    if (!bearer(request)) return json({ error: { code: "Unauthorized" } }, 401);
    // A card posted or rewritten, not a conversation opened.
    const refusal = parts.length >= 4 ? refusals.shift() : undefined;
    if (refusal) return refusal;
    const route = connector[`${request.method} ${parts.length}`];
    return route ? route((await request.json()) as Json, parts) : notFound();
  }

  /** Microsoft's side by the path's first part, and the test's own: the conversations and delivery. */
  const routes: Record<string, (request: Request, parts: string[]) => Promise<Response>> = {
    "GET openid": async () => json({ issuer: cloud.tokenIssuer, jwks_uri: `${base}/keys` }),
    "GET keys": async () => json({ keys: [(await keys).jwk] }),
    // Entra's token endpoint: the app's own tokens, and a work account's calendar grant.
    "POST login": async (request, parts) => (await graph.login(request, parts)) ?? notFound(),
    "POST service": (request, parts) => service(request, parts.slice(1)),
    "PUT service": (request, parts) => service(request, parts.slice(1)),
    "GET conversations": async () => json([...conversations.values()]),
    // Entra's sign-in page for a calendar, and its keys for a tenant's sign-ins, which sign the
    // tab's single sign-on tokens too.
    "GET login": async (request, parts) => {
      const signIn = await graph.login(request, parts);
      if (signIn) return signIn;
      const { jwk } = await keys;
      const { endorsements: _, ...key } = jwk;
      return json({ keys: [key] });
    },
    // Graph's activity feed: recorded, answered 204 as Graph answers it; the rest is meetings'.
    "POST graph": async (request, parts) => {
      if (parts.at(-1) !== "sendActivityNotification") return graph.graph(request, parts);
      if (!bearer(request)) return json({ error: { code: "InvalidAuthenticationToken" } }, 401);
      const refusal = refusals.shift();
      if (refusal) return refusal;
      notifications.push({
        userId: decodeURIComponent(parts[3] ?? ""),
        body: (await request.json()) as Json,
      });
      return new Response(null, { status: 204 });
    },
    "GET graph": (request, parts) => graph.graph(request, parts),
    "PATCH graph": (request, parts) => graph.graph(request, parts),
    "DELETE graph": (request, parts) => graph.graph(request, parts),
    "POST graph-control": (request, parts) => graph.control(request, parts),
    "GET graph-control": (request, parts) => graph.control(request, parts),
    "GET notifications": async () => json(notifications),
    "POST refuse": async (request) => {
      refusals.push(refusalOf((await request.json()) as Json));
      return json({ queued: refusals.length });
    },
    "POST sso": async (request) => json({ token: await ssoToken((await request.json()) as Json) }),
    "POST deliver": async (request) => {
      const asked = (await request.json()) as Json;
      const build = builders[String(asked.kind)];
      return build
        ? json(await deliver(build(asked)))
        : json({ error: { code: "BadRequest" } }, 400);
    },
  };

  async function handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.slice(FAKE_TEAMS_PATH.length);
    const parts = path.split("/").filter(Boolean);
    const route = routes[`${request.method} ${parts[0]}`];
    return route ? route(request, parts) : notFound();
  }

  return { surface: { path: FAKE_TEAMS_PATH, fetch: handle }, cloud, graph };
}
