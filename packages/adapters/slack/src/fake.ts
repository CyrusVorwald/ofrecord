import { randomUUID } from "node:crypto";
import type { HttpSurface } from "@ofrecord/ports";
import type { SlackHost } from "./hosts.ts";
import { signatureOf } from "./verify.ts";

/**
 * A local Slack for development and the browser tests (ADR 0014; docs/deployment-profiles.md,
 * Slack): Slack's side of the wire, served at `/fake-slack` by the dev profile only. One workspace
 * with four people, named as the dev sign-in's. It serves the Add to Slack and Sign in with Slack
 * pages, answers the OAuth exchanges with a bot token and an ID token, records the direct messages
 * it opens and every card posted, rewritten, or answered through a response URL, and delivers a
 * press of a button it holds to the app's Interactivity URL, signed with the app's signing secret
 * as Slack signs. So the full loop runs without a workspace: add the app, connect, a card, a
 * press, "Recording your decision…", and the rewritten card. It also sends a `link_shared` event
 * for an address a person posts (`POST /fake-slack/share`) to the app's Event Subscriptions URL,
 * signed the same way, and records the `chat.unfurl` the app answers with (wave 7, CMP-7).
 */
export const FAKE_SLACK_PATH = "/fake-slack";

const FAKE_SLACK_TEAM = { id: "T0FAKE0001", name: "Kettle Basin" };

/** The workspace's people: Slack user ids, and the names the dev sign-in uses. */
export const FAKE_SLACK_USERS = [
  { id: "U0FAKEADMN", name: "admin", realName: "Avery Admin" },
  { id: "U0FAKEAPPR", name: "approver", realName: "Ada Approver" },
  { id: "U0FAKERVWR", name: "reviewer", realName: "Rowan Reviewer" },
  { id: "U0FAKERQST", name: "requester", realName: "Riley Requester" },
] as const;

interface Message {
  ts: string;
  /** Each version of the message, oldest first: the post, then every rewrite. */
  versions: Json[];
}

interface Conversation {
  id: string;
  user: string;
  messages: Message[];
  /** What response URLs showed only to the person, in order. */
  ephemeral: Json[];
}

export interface FakeSlack {
  surface: HttpSurface;
  /** The host the Slack adapter is pointed at to talk to this fake. */
  host: SlackHost;
  /** A response URL for a press on the message at `channel` and `ts`, as Slack issues one. */
  replyUrl(channel: string, ts: string): string;
}

type Json = Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const slackError = (error: string) => json({ ok: false, error });
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/**
 * The stand-in pages' look (wave 7, SA-12): a card in the system font with real buttons, so a demo
 * does not look broken, and a line saying the page stands in for Slack.
 */
const STYLE = `body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f4ede4;font:15px/1.5 system-ui,sans-serif;color:#1d1c1d}
main{width:min(440px,calc(100vw - 32px));background:#fff;border-radius:12px;padding:28px;box-shadow:0 1px 3px #0002}
h1{font-size:20px;margin:0 0 8px}p{margin:0 0 16px}.note{font-size:13px;color:#616061}
form{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 8px}label{display:flex;flex-direction:column;gap:4px;flex:1}
input{font:inherit;padding:8px;border:1px solid #bbb;border-radius:6px}
button,a.cancel{font:inherit;font-weight:600;padding:8px 16px;border-radius:6px;border:1px solid #bbb;background:#fff;color:#1d1c1d;cursor:pointer;text-decoration:none}
button{background:#007a5a;border-color:#007a5a;color:#fff}`;
const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style><main><p class="note">This page stands in for Slack in the demo.</p><h1>${escapeHtml(title)}</h1>${body}</main>`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );

/** Builds a `block_actions` payload as Slack sends it for a press of `button` on a message. */
function blockActions(input: {
  appId: string;
  user: { id: string; name: string };
  teamId: string;
  channel: string;
  messageTs: string;
  button: Json;
  responseUrl: string;
  triggerId?: string;
}): Json {
  const now = Date.now() / 1000;
  return {
    type: "block_actions",
    user: {
      id: input.user.id,
      username: input.user.name,
      name: input.user.name,
      team_id: input.teamId,
    },
    api_app_id: input.appId,
    token: "deprecated-verification-token",
    container: {
      type: "message",
      message_ts: input.messageTs,
      channel_id: input.channel,
      is_ephemeral: false,
    },
    trigger_id:
      input.triggerId ??
      `${Math.floor(now)}.${Math.floor(Math.random() * 1e10)}.${randomUUID().replaceAll("-", "")}`,
    team: { id: input.teamId, domain: "kettle-basin" },
    enterprise: null,
    is_enterprise_install: false,
    channel: { id: input.channel, name: "directmessage" },
    state: { values: {} },
    response_url: input.responseUrl,
    actions: [
      {
        action_id: input.button.action_id,
        block_id: "actions",
        text: input.button.text,
        ...(input.button.value !== undefined ? { value: input.button.value } : {}),
        ...(input.button.url !== undefined ? { url: input.button.url } : {}),
        type: "button",
        action_ts: now.toFixed(6),
      },
    ],
  };
}

/** The form body Slack posts an interaction as. */
export const formOf = (payload: Json) =>
  new URLSearchParams({ payload: JSON.stringify(payload) }).toString();

/** The headers Slack signs a body with, at `at` seconds. */
export const signedHeaders = (
  secret: string,
  body: string,
  at = Math.floor(Date.now() / 1000),
) => ({
  "x-slack-request-timestamp": String(at),
  "x-slack-signature": signatureOf(secret, String(at), body),
});

/** The buttons of a message's actions block. */
const buttonsOf = (message: Json): Json[] =>
  ((message.blocks as Json[] | undefined) ?? [])
    .filter((b) => b.type === "actions")
    .flatMap((b) => (b.elements as Json[]) ?? []);

const labelOf = (button: Json) => String((button.text as Json | undefined)?.text ?? "");

export function fakeSlack(options: {
  /** The origin the process is reached at, which the fake's addresses are built on. */
  publicUrl: string;
  appId: string;
  clientId: string;
  clientSecret: string;
  signingSecret: string;
  /** Where the app's Interactivity URL is, on the same process. */
  actionsEndpoint: string;
  /** Where the app's Event Subscriptions Request URL is, on the same process. */
  eventsEndpoint: string;
}): FakeSlack {
  const origin = new URL(options.publicUrl).origin;
  const base = `${origin}${FAKE_SLACK_PATH}`;
  const host: SlackHost = {
    api: `${base}/api/`,
    installUrl: `${base}/oauth/v2/authorize`,
    signInUrl: `${base}/openid/connect/authorize`,
    replyPrefix: `${base}/hooks/`,
    issuer: base,
  };
  /**
   * Bot tokens carry when they were issued, so a token outlives a restart of the process, as the
   * stored workspace does; ended ones are kept, and an uninstall ends every token issued before it.
   */
  const ended = new Set<string>();
  let uninstalledAt = 0;
  const live = (token: string) => {
    const issued = Number(/^xoxb-fake-(\d+)-/.exec(token)?.[1]);
    return issued > uninstalledAt && !ended.has(token);
  };
  const codes = new Map<
    string,
    { kind: "install" } | { kind: "sign-in"; user: string; nonce: string }
  >();
  const conversations = new Map<string, Conversation>();
  const hooks = new Map<string, { channel: string; ts: string }>();
  /** Every card body posted, rewritten, or answered, in order, for the tests. */
  const sent: Json[] = [];
  /** Messages shown to one person in a channel, newest last. */
  const ephemerals: { channel: string; user: string; message: Json }[] = [];
  let clock = 0;
  const replyUrl = (channel: string, ts: string) => {
    const id = randomUUID();
    hooks.set(id, { channel, ts });
    return `${host.replyPrefix}${id}`;
  };

  /**
   * A person of the workspace: one of the four, or any other Slack-shaped user id, so each browser
   * test run can sign in as an account of its own.
   */
  const userById = (id: string) =>
    FAKE_SLACK_USERS.find((u) => u.id === id) ??
    (/^[UW][A-Z0-9]{4,20}$/.test(id)
      ? { id, name: id.toLowerCase(), realName: `Slack user ${id}` }
      : undefined);
  const dmOf = (user: string) => {
    const id = `D${user.slice(1)}`;
    if (!conversations.has(id)) conversations.set(id, { id, user, messages: [], ephemeral: [] });
    return conversations.get(id) as Conversation;
  };
  const messageAt = (channel: string, ts: string) =>
    conversations.get(channel)?.messages.find((m) => m.ts === ts);

  /** A redirect back to the app, only ever to the process's own origin. */
  function back(params: URLSearchParams, extra: Record<string, string>) {
    const to = params.get("redirect_uri") ?? "";
    if (!URL.canParse(to) || new URL(to).origin !== origin)
      return json({ error: "bad_redirect_uri" }, 400);
    const url = new URL(to);
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);
    url.searchParams.set("state", params.get("state") ?? "");
    return new Response(null, { status: 302, headers: { location: url.toString() } });
  }

  /** Where Cancel goes: back to the caller with its own redirect and state, escaped for an attribute. */
  const cancelQuery = (params: URLSearchParams) =>
    escapeHtml(
      new URLSearchParams({
        redirect_uri: params.get("redirect_uri") ?? "",
        state: params.get("state") ?? "",
      }).toString(),
    );

  const hidden = (params: URLSearchParams, keys: string[]) =>
    keys
      .map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(params.get(k) ?? "")}">`)
      .join("");

  const bearer = (request: Request) => {
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    return live(token);
  };
  const basic = (request: Request) =>
    request.headers.get("authorization") ===
    `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64")}`;

  const nextTs = () => `${Math.floor(Date.now() / 1000)}.${String(++clock).padStart(6, "0")}`;

  /** Slack's Web API, by method name: the OAuth exchanges first, then those that need the bot token. */
  const exchanges: Record<string, (form: URLSearchParams) => Response> = {
    "oauth.v2.access": (form) => {
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (code?.kind !== "install") return slackError("invalid_code");
      const token = `xoxb-fake-${Date.now()}-${randomUUID()}`;

      return json({
        ok: true,
        access_token: token,
        token_type: "bot",
        scope: "chat:write,im:write",
        bot_user_id: "B0FAKEBOT1",
        app_id: options.appId,
        team: FAKE_SLACK_TEAM,
        enterprise: null,
        is_enterprise_install: false,
        authed_user: { id: FAKE_SLACK_USERS[0].id },
      });
    },
    "openid.connect.token": (form) => {
      const code = codes.get(form.get("code") ?? "");
      codes.delete(form.get("code") ?? "");
      if (code?.kind !== "sign-in") return slackError("invalid_code");
      const user = userById(code.user);
      const claims = {
        iss: base,
        aud: options.clientId,
        sub: code.user,
        nonce: code.nonce,
        name: user?.realName,
        "https://slack.com/user_id": code.user,
        "https://slack.com/team_id": FAKE_SLACK_TEAM.id,
        "https://slack.com/team_name": FAKE_SLACK_TEAM.name,
      };
      const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
      return json({
        ok: true,
        access_token: `xoxp-fake-${randomUUID()}`,
        token_type: "Bearer",
        id_token: `${part({ alg: "none", typ: "JWT" })}.${part(claims)}.`,
      });
    },
  };

  const methods: Record<string, (body: Json, token: string) => Response> = {
    "conversations.open": (body) => {
      const user = userById(String(body.users ?? ""));
      return user
        ? json({ ok: true, channel: { id: dmOf(user.id).id } })
        : slackError("user_not_found");
    },
    "chat.postMessage": (body) => {
      // A direct message opened before a restart is opened again, as Slack still holds it.
      const channel = String(body.channel ?? "");
      const conversation =
        conversations.get(channel) ??
        (/^D[A-Z0-9]+$/.test(channel) ? dmOf(`U${channel.slice(1)}`) : undefined);
      if (!conversation) return slackError("channel_not_found");
      const ts = nextTs();
      conversation.messages.push({ ts, versions: [body] });
      sent.push(body);
      return json({ ok: true, channel: conversation.id, ts });
    },
    "chat.update": (body) => {
      const message = messageAt(String(body.channel ?? ""), String(body.ts ?? ""));
      if (!message) return slackError("message_not_found");
      message.versions.push(body);
      sent.push(body);
      return json({ ok: true, channel: body.channel, ts: body.ts });
    },
    // A link's previews, or the private prompt to connect, kept with every other body sent.
    "chat.unfurl": (body) => {
      if (!body.unfurls && body.user_auth_required !== true) return slackError("invalid_arguments");
      sent.push(body);
      return json({ ok: true });
    },
    // A message to one person in a channel, which only they see: kept, and pressable (`choose`).
    "chat.postEphemeral": (body) => {
      if (typeof body.channel !== "string" || typeof body.user !== "string")
        return slackError("invalid_arguments");
      sent.push(body);
      ephemerals.push({ channel: body.channel, user: body.user, message: body });
      return json({ ok: true, message_ts: nextTs() });
    },
    "auth.revoke": (_body, token) => {
      ended.add(token);
      return json({ ok: true, revoked: true });
    },
  };

  async function api(request: Request, method: string): Promise<Response> {
    const exchange = exchanges[method];
    if (exchange) {
      if (!basic(request)) return slackError("invalid_client");
      return exchange(new URLSearchParams(await request.text()));
    }
    const handle = methods[method];
    if (!handle) return slackError("unknown_method");
    if (!bearer(request)) return slackError("invalid_auth");
    const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
    return handle((await request.json()) as Json, token);
  }

  /** A response URL's answer: the message replaced, or a reply only its person sees. */
  async function hook(request: Request, id: string): Promise<Response> {
    const at = hooks.get(id);
    if (!at) return json({ ok: false, error: "expired_url" }, 404);
    const body = (await request.json()) as Json;
    sent.push(body);
    const conversation = conversations.get(at.channel);
    if (body.response_type === "ephemeral" || body.replace_original === false)
      conversation?.ephemeral.push(body);
    else messageAt(at.channel, at.ts)?.versions.push(body);
    return json({ ok: true });
  }

  /**
   * Presses the button labelled `label` on a person's message, as it now stands (their latest
   * card unless `ts` names one), signs the interaction as Slack does, and posts it to the app.
   */
  async function deliver(asked: Json): Promise<Response> {
    const user = userById(String(asked.user ?? ""));
    if (!user) return json({ error: "unknown_user" }, 400);
    const conversation = dmOf(user.id);
    const message =
      typeof asked.ts === "string"
        ? messageAt(conversation.id, asked.ts)
        : conversation.messages.at(-1);
    const shown = message?.versions.at(-1);
    const button = shown && buttonsOf(shown).find((b) => labelOf(b) === asked.label);
    if (!message || !button) return json({ error: "no_such_button" }, 404);
    const payload = blockActions({
      appId: options.appId,
      user,
      teamId: FAKE_SLACK_TEAM.id,
      channel: conversation.id,
      messageTs: message.ts,
      button,
      responseUrl: replyUrl(conversation.id, message.ts),
      ...(typeof asked.trigger_id === "string" ? { triggerId: asked.trigger_id } : {}),
    });
    const body = formOf(payload);
    const answered = await fetch(options.actionsEndpoint, {
      method: "POST",
      headers: {
        ...signedHeaders(options.signingSecret, body),
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    return json({
      status: answered.status,
      body: await answered.text(),
      trigger_id: payload.trigger_id,
    });
  }

  /**
   * Presses the button labelled `label` on the newest message shown to that person alone in a
   * channel, as Slack posts the press, signed, to the app's Interactivity URL.
   */
  async function choose(asked: Json): Promise<Response> {
    const user = userById(String(asked.user ?? ""));
    const shown = ephemerals.findLast((e) => e.user === user?.id);
    const button = shown && buttonsOf(shown.message).find((b) => labelOf(b) === asked.label);
    if (!user || !shown || !button) return json({ error: "no_such_button" }, 404);
    const payload = blockActions({
      appId: options.appId,
      user,
      teamId: FAKE_SLACK_TEAM.id,
      channel: shown.channel,
      messageTs: nextTs(),
      button,
      responseUrl: replyUrl(shown.channel, nextTs()),
    });
    const body = formOf(payload);
    const answered = await fetch(options.actionsEndpoint, {
      method: "POST",
      headers: {
        ...signedHeaders(options.signingSecret, body),
        "content-type": "application/x-www-form-urlencoded",
      },
      body,
    });
    return json({ status: answered.status, body: await answered.text() });
  }

  /**
   * Sends `link_shared` for `url` posted by a person in a channel (`channel`, else their direct
   * message with the app), as Slack sends it on send (`message_ts`), signed with the signing
   * secret, to the app's Events URL; answers what the app answered.
   */
  async function share(asked: Json): Promise<Response> {
    const user = userById(String(asked.user ?? ""));
    const url = typeof asked.url === "string" ? asked.url : "";
    if (!user || !url) return json({ error: "unknown_user_or_url" }, 400);
    const channel = typeof asked.channel === "string" ? asked.channel : dmOf(user.id).id;
    const ts = nextTs();
    const event = {
      token: "deprecated-verification-token",
      team_id: FAKE_SLACK_TEAM.id,
      api_app_id: options.appId,
      type: "event_callback",
      event_id: `Ev${randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase()}`,
      event_time: Math.floor(Date.now() / 1000),
      authorizations: [
        {
          team_id: FAKE_SLACK_TEAM.id,
          user_id: "U0FAKEBOT0",
          is_bot: true,
          is_enterprise_install: false,
        },
      ],
      is_ext_shared_channel: asked.shared === true,
      event: {
        type: "link_shared",
        channel,
        is_bot_user_member: true,
        user: user.id,
        message_ts: ts,
        unfurl_id: `${channel}.${ts}`,
        source: "conversations_history",
        links: [{ domain: new URL(url).hostname, url }],
      },
    };
    const body = JSON.stringify(event);
    const answered = await fetch(options.eventsEndpoint, {
      method: "POST",
      headers: {
        ...signedHeaders(options.signingSecret, body),
        "content-type": "application/json",
      },
      body,
    });
    return json({ status: answered.status, body: await answered.text(), channel, ts });
  }

  const routes: Record<
    string,
    (request: Request, parts: string[]) => Promise<Response> | Response
  > = {
    "GET oauth": (request) => {
      const params = new URL(request.url).searchParams;
      // Cancel returns as Slack's does: an `error` in place of a code.
      if (request.url.includes("/cancel")) return back(params, { error: "access_denied" });
      if (request.url.includes("/approve")) {
        const code = randomUUID();
        codes.set(code, { kind: "install" });
        return back(params, { code });
      }
      return page(
        `Add OfRecord to ${FAKE_SLACK_TEAM.name}`,
        `<p>OfRecord asks to send you messages and approval cards.</p><form action="${FAKE_SLACK_PATH}/oauth/v2/approve">${hidden(params, ["redirect_uri", "state"])}<button>Allow</button><a class="cancel" href="${FAKE_SLACK_PATH}/oauth/v2/cancel?${cancelQuery(params)}">Cancel</a></form>`,
      );
    },
    "GET openid": (request) => {
      const params = new URL(request.url).searchParams;
      const chosen = params.get("user");
      if (request.url.includes("/cancel")) return back(params, { error: "access_denied" });
      if (request.url.includes("/approve") && chosen && userById(chosen)) {
        const code = randomUUID();
        codes.set(code, { kind: "sign-in", user: chosen, nonce: params.get("nonce") ?? "" });
        return back(params, { code });
      }
      return page(
        `Sign in to ${FAKE_SLACK_TEAM.name}`,
        [
          ...FAKE_SLACK_USERS.map(
            (u) =>
              `<form action="${FAKE_SLACK_PATH}/openid/connect/approve">${hidden(params, ["redirect_uri", "state", "nonce"])}<input type="hidden" name="user" value="${u.id}"><button>Continue as ${escapeHtml(u.realName)}</button></form>`,
          ),
          `<form action="${FAKE_SLACK_PATH}/openid/connect/approve">${hidden(params, ["redirect_uri", "state", "nonce"])}<label>Slack user id <input name="user" pattern="[UW][A-Z0-9]{4,20}" required></label><button>Continue as this user</button></form>`,
          `<p><a class="cancel" href="${FAKE_SLACK_PATH}/openid/connect/cancel?${cancelQuery(params)}">Cancel</a></p>`,
        ].join(""),
      );
    },
    "POST api": (request, parts) => api(request, parts[1] ?? ""),
    "POST hooks": (request, parts) => hook(request, parts[1] ?? ""),
    "GET conversations": () => json([...conversations.values()]),
    "GET sent": () => json(sent),
    "POST deliver": async (request) => deliver((await request.json()) as Json),
    "POST share": async (request) => share((await request.json()) as Json),
    "POST choose": async (request) => choose((await request.json()) as Json),
    /** Ends every token, as removing the app from the workspace does. */
    "POST uninstall": () => {
      uninstalledAt = Date.now();
      return json({ ok: true });
    },
  };

  async function handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.slice(FAKE_SLACK_PATH.length);
    const parts = path.split("/").filter(Boolean);
    const route = routes[`${request.method} ${parts[0]}`];
    return route ? route(request, parts) : json({ error: "not_found" }, 404);
  }

  return { surface: { path: FAKE_SLACK_PATH, fetch: handle }, host, replyUrl };
}
