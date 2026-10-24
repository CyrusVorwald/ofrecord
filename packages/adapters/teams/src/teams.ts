import {
  type Answered,
  type ChatCard,
  type ChatConversation,
  type ChatInbound,
  type ChatMessageRef,
  type ChatPort,
  type ChatUser,
  type Clock,
  jsonAt,
  PortError,
  type PortErrorCode,
  vendorClient,
} from "@ofrecord/ports";
import { activityOf, fromTeams, inboundOf, serviceUrlOf } from "./activity.ts";
import { adaptiveCard, CARD_TYPE, composeAnswer, messageOf } from "./cards.ts";
import type { TeamsCloud } from "./cloud.ts";
import { appLink, tabSignIn } from "./tab.ts";
import { appToken, withToken } from "./token.ts";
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
  if (inbound.kind === "ignored" || inbound.kind === "handshake") return inbound;
  if (inbound.user.tenantId !== tenantId)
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

/** Microsoft's error code in a refusal's body (`{ error: { code } }`), never its message. */
function errorCodeOf(answered: Answered): string | undefined {
  let code: unknown;
  try {
    code = jsonAt(answered.json(), "error", "code");
  } catch {
    return undefined;
  }
  return typeof code === "string" && /^[A-Za-z]{1,64}$/.test(code) ? code : undefined;
}

/**
 * The Bot Connector's refusals as Microsoft describes them
 * (https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/rate-limit): 403
 * (`MessageWritesBlocked`, `BotNotInConversationRoster`, the app not added) and 404 (the
 * conversation gone) are `gone`, which trying again will not change; 429 and 412 are
 * `rate_limited`, tried once more in place after the wait Teams names when it is short; the rest
 * are `provider_error`, which the job tries again. A 401 drops the held token for one more try.
 */
function refusalOf(answered: Answered) {
  const { status } = answered;
  const vendorCode = errorCodeOf(answered);
  const code: PortErrorCode =
    status === 403 || status === 404
      ? "gone"
      : status === 429 || status === 412
        ? "rate_limited"
        : "provider_error";
  return vendorCode ? { code, vendorCode } : code;
}

/** The Bot Connector, which a person's press waits on, so a short wait is waited here. */
const connectorClient = vendorClient({
  who: "Teams Bot Connector",
  timeoutMs: TIMEOUT_MS,
  refusal: refusalOf,
  waitOnce: { maxWaitMs: MAX_WAIT_MS },
});

const join = (serviceUrl: string, path: string) =>
  `${serviceUrl.endsWith("/") ? serviceUrl : `${serviceUrl}/`}${path}`;

export function teamsChat(options: TeamsOptions): ChatPort {
  const { cloud, appId, clock } = options;
  const checker = verifier({ cloud, appId, clock, log: options.log ?? console.error });
  const token = appToken({ ...options, scope: cloud.botScope });

  /**
   * One call to the Bot Connector with the bot's token, answering its JSON, tried once more when
   * that can help, and only once: after a 401 with a new token, since the held one may have been
   * revoked (`withToken`), or after a 429 or 412 once the short wait Teams names has passed.
   */
  const connector = (method: "POST" | "PUT", url: string, body: unknown) =>
    withToken(token, async (bearer, again) => {
      const init = {
        method,
        body: JSON.stringify(body),
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      };
      return (await connectorClient.ok(url, init, again ? { waitOnce: false } : {})).json();
    });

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

    unfurl(_link, answer) {
      return { status: 200, body: { composeExtension: composeAnswer(answer) } };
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
