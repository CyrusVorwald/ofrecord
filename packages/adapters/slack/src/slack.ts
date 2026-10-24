import {
  boundedFetch,
  type ChatAccess,
  type ChatCard,
  type ChatInbound,
  type ChatOAuth,
  type ChatPort,
  type ChatUnfurl,
  type Clock,
  PortError,
} from "@ofrecord/ports";
import { blocksOf, messageOf } from "./blocks.ts";
import { eventInboundOf, eventOf } from "./events.ts";
import type { SlackHost } from "./hosts.ts";
import { forApp, inboundOf, payloadOf } from "./payload.ts";
import { verifySignature } from "./verify.ts";

/**
 * Approval cards in Slack (ADR 0014, section 4): the app's Interactivity URL and its calls to the
 * Web API, on the host the profile names (`slack.com` or GovSlack's `slack-gov.com`), by plain
 * `fetch` through the shared bounded fetch, as ADR 0014 allows. Inbound, every request's signature
 * is checked before its body is parsed (verify.ts). Outbound, each workspace's bot token comes in
 * from the core with the call, so the adapter holds none. A press is answered with 200 and an
 * empty body at once, inside Slack's three seconds, and the card it shows from then on goes
 * through the press's `response_url`; every later rewrite through `chat.update`.
 */
export interface SlackOptions {
  host: SlackHost;
  /** The app's id, which every payload must name (`api_app_id`). */
  appId: string;
  clientId: string;
  clientSecret: string;
  signingSecret: string;
  clock: Clock;
}

/** Slack's three seconds to acknowledge; an outbound call gets five. */
const TIMEOUT_MS = 5000;
/** The longest wait Slack may name for a call tried again in place; a longer one is the job's to wait. */
const MAX_WAIT_MS = 5000;

/**
 * What the bot token may do: open a direct message with a person, and write in it; and hear an
 * address on the app's domain posted where it is, and preview it (wave 7, CMP-7). Nothing reads
 * a message. A workspace added before previews holds the first two until it is added again, and
 * its previews are refused and logged, nothing else.
 */
const BOT_SCOPES = ["chat:write", "im:write", "links:read", "links:write"];

/**
 * Slack's error codes (`{ ok: false, error }`) as the port's refusals
 * (https://docs.slack.dev/reference/methods/chat.postMessage, Errors): the person or the
 * conversation gone is `gone`; the workspace's token gone, or short of a scope, is
 * `access_revoked`, which the workspace's administrator fixes by adding the app again.
 */
const goneCodes = new Set([
  "channel_not_found",
  "is_archived",
  "user_not_found",
  "user_disabled",
  "users_not_found",
  "cannot_dm_bot",
  "message_not_found",
  "cant_update_message",
  "not_in_channel",
  "messages_tab_disabled",
  "restricted_action",
  "team_access_not_granted",
]);
const revokedCodes = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
  "missing_scope",
  "no_permission",
  "app_uninstalled",
]);

/** A refusal by Slack, with how long it asked to wait when short enough to wait here. */
class SlackRefusal extends PortError {
  readonly retryAfterMs: number | undefined;
  constructor(
    code: "gone" | "access_revoked" | "rate_limited" | "provider_error",
    message: string,
    retryAfterMs?: number,
  ) {
    super(code, message);
    this.retryAfterMs = retryAfterMs;
  }
}

/** Slack's error code, kept only when it is one of Slack's words, never a message. */
const codeOf = (said: unknown) =>
  typeof said === "string" && /^[a-z_]{1,64}$/.test(said) ? said : undefined;

function refusalOfCode(error: string | undefined): SlackRefusal {
  const said = `Slack answered ${error ?? "an error"}.`;
  if (error && goneCodes.has(error)) return new SlackRefusal("gone", said);
  if (error && revokedCodes.has(error)) return new SlackRefusal("access_revoked", said);
  if (error === "ratelimited") return new SlackRefusal("rate_limited", said);
  return new SlackRefusal("provider_error", said);
}

/** An HTTP refusal: 429 is `rate_limited`, waited once when Slack names a short wait. */
function refusalOfStatus({ status, headers }: { status: number; headers: Headers }) {
  if (status !== 429) return new SlackRefusal("provider_error", `Slack answered ${status}.`);
  const seconds = Number(headers.get("retry-after"));
  const wait = Number.isFinite(seconds) ? seconds * 1000 : 1000;
  return new SlackRefusal(
    "rate_limited",
    "Slack answered 429.",
    wait <= MAX_WAIT_MS ? wait : undefined,
  );
}

type Json = Record<string, unknown>;

const parsed = (body: string): Json => {
  try {
    const value: unknown = JSON.parse(body);
    if (value && typeof value === "object") return value as Json;
  } catch {
    // Not JSON: refused below.
  }
  throw new PortError("provider_error", "Slack answered something that is not JSON.");
};

/** The claims of an ID token received straight from Slack's token endpoint over TLS. */
function claimsOf(idToken: unknown): Json {
  const payload = typeof idToken === "string" ? idToken.split(".")[1] : undefined;
  if (!payload) throw new PortError("provider_error", "Slack answered no ID token.");
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Json;
  } catch {
    throw new PortError("provider_error", "Slack answered an ID token that does not read.");
  }
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export function slackChat(options: SlackOptions): ChatPort {
  const { host, clock } = options;

  /** One call to the Web API; Slack answers 200 with `ok: false` for most refusals. */
  async function once(method: string, init: RequestInit): Promise<Json> {
    const answered = parsed(
      await boundedFetch(`${host.api}${method}`, init, {
        who: "Slack",
        timeoutMs: TIMEOUT_MS,
        refusal: refusalOfStatus,
      }),
    );
    if (answered.ok !== true) throw refusalOfCode(codeOf(answered.error));
    return answered;
  }

  /** One call, tried once more after a short wait Slack named for a 429. */
  async function call(method: string, init: RequestInit): Promise<Json> {
    try {
      return await once(method, init);
    } catch (error) {
      if (!(error instanceof SlackRefusal) || error.retryAfterMs === undefined) throw error;
      await new Promise((done) => setTimeout(done, error.retryAfterMs));
    }
    return once(method, init);
  }

  const withToken = (method: string, body: Json, access: ChatAccess | undefined) => {
    if (!access) throw new PortError("access_revoked", "No Slack workspace token was given.");
    return call(method, {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        authorization: `Bearer ${access.token}`,
        "content-type": "application/json; charset=utf-8",
      },
    });
  };

  /** An OAuth exchange: the app's own credentials by HTTP Basic, the code in the form. */
  const exchange = (method: string, form: Record<string, string>) =>
    call(method, {
      method: "POST",
      body: new URLSearchParams(form),
      headers: {
        authorization: `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString("base64")}`,
        "content-type": "application/x-www-form-urlencoded",
      },
    });

  /** Sends the card where a press said answers go: in place of the message, or beside it. */
  async function replyTo(url: string, card: ChatCard, log: (message: string) => void) {
    const body = card.aside
      ? { response_type: "ephemeral", replace_original: false, ...messageOf(card) }
      : { replace_original: true, ...messageOf(card) };
    try {
      await boundedFetch(
        url,
        {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json; charset=utf-8" },
        },
        { who: "Slack response URL", timeoutMs: TIMEOUT_MS },
      );
    } catch (error) {
      log(`chat.reply_failed: ${(error as Error).message}`);
    }
  }

  /**
   * `chat.unfurl` for a link shared (https://docs.slack.dev/reference/methods/chat.unfurl): each
   * address's preview as Block Kit, or, for a person not connected, Slack's own private prompt to
   * connect (`user_auth_required`, with OfRecord's Connect link and a sentence). A refusal is said
   * in `log` and changes nothing: a preview never marks a workspace lost.
   */
  async function previewIn(
    link: Extract<ChatInbound, { kind: "link" }>,
    answer: ChatUnfurl,
    access: ChatAccess | undefined,
    log: (message: string) => void,
  ) {
    const body =
      "previews" in answer
        ? {
            ...link.at,
            unfurls: Object.fromEntries(
              answer.previews.map((p) => [p.url, { blocks: blocksOf(p.card) }]),
            ),
          }
        : {
            ...link.at,
            user_auth_required: true,
            user_auth_url: answer.connect.url,
            user_auth_message: answer.connect.text,
          };
    try {
      await withToken("chat.unfurl", body, access);
      // The poster alone is asked whether to show more, where Slack said it was posted.
      if ("previews" in answer && answer.offer && link.posted)
        await withToken(
          "chat.postEphemeral",
          {
            channel: link.posted.conversationId,
            user: link.user.userId,
            ...messageOf(answer.offer),
          },
          access,
        );
    } catch (error) {
      log(`chat.unfurl_failed: ${(error as Error).message}`);
    }
  }

  const oauth: ChatOAuth = {
    authorizeUrl(kind, { state, redirectUri, nonce }) {
      const url = new URL(kind === "install" ? host.installUrl : host.signInUrl);
      const params =
        kind === "install"
          ? {
              client_id: options.clientId,
              scope: BOT_SCOPES.join(","),
              redirect_uri: redirectUri,
              state,
            }
          : {
              response_type: "code",
              scope: "openid profile",
              client_id: options.clientId,
              redirect_uri: redirectUri,
              state,
              nonce,
            };
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      return url.toString();
    },

    async install({ code, redirectUri }) {
      const answered = await exchange("oauth.v2.access", { code, redirect_uri: redirectUri });
      const token = text(answered.access_token);
      const team = answered.team as Json | null | undefined;
      const enterprise = answered.enterprise as Json | null | undefined;
      const teamId = text(team?.id);
      const enterpriseId = text(enterprise?.id);
      // Keyed as Bolt's installer keys it: an org-wide install by its Enterprise organization, a
      // workspace's own install by the workspace, even inside an Enterprise organization (C-4).
      const tenantId = answered.is_enterprise_install === true ? enterpriseId : teamId;
      if (answered.token_type !== "bot" || !token || !tenantId)
        throw new PortError("provider_error", "Slack answered no bot token for a workspace.");
      return {
        tenantId,
        ...(teamId ? { teamId } : {}),
        ...(enterpriseId ? { enterpriseId } : {}),
        name: text(team?.name) ?? text(enterprise?.name) ?? tenantId,
        scopes: String(answered.scope ?? "")
          .split(",")
          .filter(Boolean),
        token,
      };
    },

    async signIn({ code, redirectUri, nonce }) {
      const answered = await exchange("openid.connect.token", { code, redirect_uri: redirectUri });
      const claims = claimsOf(answered.id_token);
      if (claims.iss !== host.issuer || claims.aud !== options.clientId || claims.nonce !== nonce)
        throw new PortError("invalid_token", "Slack's sign-in answer is not for this sign-in.");
      // Slack namespaces its claims by its own origin; GovSlack's documentation does not say
      // whether it keeps `https://slack.com/` or uses its issuer's, so both are read, the
      // issuer's first (DECISIONS.md, GovSlack's sign-in claims).
      const claim = (name: string) =>
        text(claims[`${host.issuer}/${name}`]) ?? text(claims[`https://slack.com/${name}`]);
      const userId = claim("user_id");
      const teamId = claim("team_id");
      const enterpriseId = claim("enterprise_id");
      const tenantId = enterpriseId ?? teamId;
      if (!userId || !tenantId)
        throw new PortError("provider_error", "Slack's sign-in answer names no person.");
      const name = text(claims.name);
      return {
        tenantId,
        userId,
        ...(teamId && teamId !== tenantId ? { teamId } : {}),
        ...(name ? { name } : {}),
      };
    },

    async revoke(access) {
      await withToken("auth.revoke", {}, access).catch((error: unknown) => {
        // A token Slack already ended is what revoking it asks for.
        if (!(error instanceof PortError && error.code === "access_revoked")) throw error;
      });
    },
  };

  return {
    platform: "slack",
    inbound: true,
    oauth,

    async receive({ headers, body }) {
      // The signature first: the body is parsed only once it holds.
      verifySignature({ secret: options.signingSecret, headers, body, now: clock.now() });
      // The Events API posts JSON; Interactivity posts a form with a `payload` field.
      if (body.trimStart().startsWith("{")) {
        const event = eventOf(body);
        if (event.type !== "url_verification") forApp(event, options.appId);
        // Slack tries an event again when the first answer was slow; the first is answered (N3).
        if (headers["x-slack-retry-num"] && event.type !== "url_verification")
          return { kind: "ignored" };
        return eventInboundOf(event);
      }
      const payload = payloadOf(body);
      forApp(payload, options.appId);
      return inboundOf(payload, host);
    },

    unfurl(link, answer, access) {
      return {
        status: 200,
        body: "",
        reply: (log) => previewIn(link, answer, access, log),
      };
    },

    answer(card, to) {
      const url = to?.replyUrl;
      return {
        status: 200,
        body: "",
        ...(url ? { reply: (log: (m: string) => void) => replyTo(url, card, log) } : {}),
      };
    },

    async post({ user, conversation, access }, card) {
      const channel =
        conversation?.conversationId ??
        text(
          ((await withToken("conversations.open", { users: user.userId }, access)).channel as Json)
            ?.id,
        );
      if (!channel) throw new PortError("provider_error", "Slack opened no conversation.");
      const sent = await withToken(
        "chat.postMessage",
        { channel, ...messageOf(card), unfurl_links: false, unfurl_media: false },
        access,
      );
      const ts = text(sent.ts);
      if (!ts) throw new PortError("provider_error", "Slack kept no message.");
      return { serviceUrl: host.api, conversationId: text(sent.channel) ?? channel, messageId: ts };
    },

    async update(at, card, access) {
      await withToken(
        "chat.update",
        { channel: at.conversationId, ts: at.messageId, ...messageOf(card) },
        access,
      );
    },
  };
}
