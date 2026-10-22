import {
  boundedFetch,
  type ChatCard,
  type ChatConversation,
  type ChatInbound,
  type ChatMessageRef,
  type ChatPort,
  type ChatUser,
  type Clock,
  PortError,
} from "@ofrecord/ports";
import { activityOf, fromTeams, inboundOf, serviceUrlOf } from "./activity.ts";
import { adaptiveCard, CARD_TYPE, messageOf } from "./cards.ts";
import type { TeamsCloud } from "./cloud.ts";
import { appLink, tabSignIn } from "./tab.ts";
import { appToken } from "./token.ts";
import { sameServiceUrl, verifier } from "./verify.ts";

/**
 * Approval cards in Microsoft Teams (ADR 0014, section 4): the bot's messaging endpoint and its
 * calls to the Bot Connector, in the cloud the profile names. Inbound, every request's token is
 * checked before its body is read (verify.ts); outbound, the bot's own token comes from Entra by
 * client credentials, and cards are posted and rewritten through the Bot Connector's REST API
 * (https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference).
 * A `serviceUrl` is only ever one a verified request named, one stored from such a request, or
 * the cloud's own address for opening a conversation.
 */
/**
 * Refuses a person of another tenant than the bot's. A Bot Framework token proves the activity came
 * through the Bot Connector for this app, not which tenant sent it: any tenant that adds the app
 * reaches the endpoint. The Teams SDK's validator holds a token's issuer to the allowed tenants
 * (`jwt-validator.ts`, `validateIssuer`); this holds the person to the bot's own.
 */
function ofTenant(inbound: ChatInbound, tenantId: string): ChatInbound {
  if (inbound.kind !== "ignored" && inbound.user.tenantId !== tenantId)
    throw new PortError(
      "invalid_token",
      "The request to Teams was refused: it came from a tenant this deployment does not serve.",
    );
  return inbound;
}

export interface TeamsOptions {
  cloud: TeamsCloud;
  /** The bot's Entra application id, the audience of every inbound token. */
  appId: string;
  /**
   * The tenant the bot's Entra application is registered in (single-tenant bots): the one tenant
   * whose people it hears, so an activity from another tenant is refused (static review C-3).
   */
  tenantId: string;
  appSecret: string;
  clock: Clock;
  /** Where a held key set kept in use is said; the process log by default. */
  log?: (message: string) => void;
  /** The deployment's public origin, when its tab takes Teams single sign-on too. */
  publicUrl?: string;
}

/** Teams answers within 5 seconds of a press; an outbound call gets as long. */
const TIMEOUT_MS = 5000;

/** The longest wait Teams may name for a call tried again in place; a longer one is the job's to wait. */
const MAX_WAIT_MS = 5000;

/** A refusal by the Bot Connector, with what trying again needs to know. */
class ConnectorRefusal extends PortError {
  readonly status: number;
  /** For a 429 or 412, how long to wait before the one more try, when short enough to wait here. */
  readonly retryAfterMs: number | undefined;
  constructor(
    code: "gone" | "rate_limited" | "provider_error",
    message: string,
    status: number,
    retryAfterMs?: number,
  ) {
    super(code, message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Seconds, or an HTTP date, as `Retry-After` names them; a second when it names neither. */
function waitOf(headers: Headers): number {
  const named = headers.get("retry-after");
  const seconds = Number(named);
  if (named && Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = named ? Date.parse(named) : Number.NaN;
  return Number.isNaN(at) ? 1000 : Math.max(0, at - Date.now());
}

/** Microsoft's error code in a refusal's body (`{ error: { code } }`), never its message. */
function errorCodeOf(body: string): string | undefined {
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } }).error?.code;
    return typeof code === "string" && /^[A-Za-z]{1,64}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Bot Connector's refusals as Microsoft describes them
 * (https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/rate-limit): 403
 * (`MessageWritesBlocked`, `BotNotInConversationRoster`, the app not added) and 404 (the
 * conversation gone) are `gone`, which trying again will not change; 429 and 412 are
 * `rate_limited`, tried once more after the wait Teams names when it is short; 401 drops the held
 * token for one more try; the rest are `provider_error`, which the job tries again.
 */
function refusalOf({ status, headers, body }: { status: number; headers: Headers; body: string }) {
  const code = errorCodeOf(body);
  const said = `Teams answered ${status}${code ? ` ${code}` : ""}.`;
  if (status === 403 || status === 404) return new ConnectorRefusal("gone", said, status);
  if (status === 429 || status === 412) {
    const wait = waitOf(headers);
    return new ConnectorRefusal(
      "rate_limited",
      said,
      status,
      wait <= MAX_WAIT_MS ? wait : undefined,
    );
  }
  return new ConnectorRefusal("provider_error", said, status);
}

const join = (serviceUrl: string, path: string) =>
  `${serviceUrl.endsWith("/") ? serviceUrl : `${serviceUrl}/`}${path}`;

export function teamsChat(options: TeamsOptions): ChatPort {
  const { cloud, appId, clock } = options;
  const checker = verifier({ cloud, appId, clock, log: options.log ?? console.error });
  const token = appToken({ ...options, scope: cloud.botScope });
  const botToken = token.get;

  /** One try at the Bot Connector with the bot's token, its refusals told apart by `refusalOf`. */
  async function call(method: "POST" | "PUT", url: string, body: unknown) {
    const answered = await boundedFetch(
      url,
      {
        method,
        body: JSON.stringify(body),
        headers: {
          authorization: `Bearer ${await botToken()}`,
          "content-type": "application/json",
        },
      },
      { who: "Teams", timeoutMs: TIMEOUT_MS, refusal: refusalOf },
    );
    return (answered ? JSON.parse(answered) : {}) as { id?: unknown };
  }

  /**
   * One call to the Bot Connector, answering its JSON, tried once more when that can help: after
   * a 401 with a new token, since the held one may have been revoked; after a 429 or 412 once the
   * wait Teams names has passed, when it is short.
   */
  async function connector(method: "POST" | "PUT", url: string, body: unknown) {
    try {
      return await call(method, url, body);
    } catch (error) {
      if (!(error instanceof ConnectorRefusal)) throw error;
      if (error.status === 401) token.drop();
      else if (error.retryAfterMs === undefined) throw error;
      else await new Promise((done) => setTimeout(done, error.retryAfterMs));
    }
    return call(method, url, body);
  }

  /** Opens the person's conversation with the app, which Teams allows once the app is added for them. */
  async function opened(user: ChatUser): Promise<ChatConversation> {
    const serviceUrl = cloud.proactiveServiceUrl;
    const created = await connector("POST", join(serviceUrl, "v3/conversations"), {
      bot: { id: `28:${appId}` },
      members: [{ id: user.appUserId ?? user.userId }],
      isGroup: false,
      tenantId: user.tenantId,
      channelData: { tenant: { id: user.tenantId } },
    });
    if (typeof created.id !== "string")
      throw new PortError("provider_error", "Teams opened no conversation.");
    return { serviceUrl, conversationId: created.id };
  }

  const activities = (at: ChatConversation) =>
    join(at.serviceUrl, `v3/conversations/${encodeURIComponent(at.conversationId)}/activities`);

  return {
    platform: "teams",
    inbound: true,
    appUrl: appLink(cloud, appId),
    ...(options.publicUrl ? { tab: tabSignIn({ ...options, publicUrl: options.publicUrl }) } : {}),

    async receive({ headers, body }) {
      // The token first: the body is read only once it holds, must come from Teams, and must name
      // the token's endpoint.
      const named = await checker.verify(headers.authorization);
      const activity = activityOf(body);
      fromTeams(activity);
      sameServiceUrl(named, serviceUrlOf(activity));
      return ofTenant(inboundOf(activity), options.tenantId);
    },

    answer(card: ChatCard) {
      return { status: 200, body: { statusCode: 200, type: CARD_TYPE, value: adaptiveCard(card) } };
    },

    async post(to, card) {
      const conversation = to.conversation ?? (await opened(to.user));
      const sent = await connector("POST", activities(conversation), messageOf(card));
      if (typeof sent.id !== "string")
        throw new PortError("provider_error", "Teams kept no message.");
      return { ...conversation, messageId: sent.id };
    },

    async update(at: ChatMessageRef, card) {
      await connector("PUT", `${activities(at)}/${encodeURIComponent(at.messageId)}`, {
        ...messageOf(card),
        id: at.messageId,
      });
    },
  };
}
