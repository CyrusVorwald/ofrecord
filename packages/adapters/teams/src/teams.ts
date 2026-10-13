import {
  boundedFetch,
  type ChatCard,
  type ChatConversation,
  type ChatMessageRef,
  type ChatPort,
  type ChatUser,
  type Clock,
  PortError,
} from "@ofrecord/ports";
import { activityOf, fromTeams, inboundOf, serviceUrlOf } from "./activity.ts";
import { adaptiveCard, CARD_TYPE, messageOf } from "./cards.ts";
import type { TeamsCloud } from "./cloud.ts";
import { sameServiceUrl, verifier } from "./verify.ts";

/**
 * Approval cards in Microsoft Teams (ADR 0018, section 5): the bot's messaging endpoint and its
 * calls to the Bot Connector, in the cloud the profile names. Inbound, every request's token is
 * checked before its body is read (verify.ts); outbound, the bot's own token comes from Entra by
 * client credentials, and cards are posted and rewritten through the Bot Connector's REST API
 * (https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference).
 * A `serviceUrl` is only ever one a verified request named, one stored from such a request, or
 * the cloud's own address for opening a conversation.
 */
export interface TeamsOptions {
  cloud: TeamsCloud;
  /** The bot's Entra application id, the audience of every inbound token. */
  appId: string;
  /** The tenant the bot's Entra application is registered in (single-tenant bots). */
  tenantId: string;
  appSecret: string;
  clock: Clock;
  /** Where a held key set kept in use is said; the process log by default. */
  log?: (message: string) => void;
}

/** Teams answers within 5 seconds of a press; an outbound call gets as long. */
const TIMEOUT_MS = 5000;
/** A token is used until five minutes before it ends. */
const TOKEN_MARGIN_MS = 5 * 60 * 1000;

const join = (serviceUrl: string, path: string) =>
  `${serviceUrl.endsWith("/") ? serviceUrl : `${serviceUrl}/`}${path}`;

export function teamsChat(options: TeamsOptions): ChatPort {
  const { cloud, appId, clock } = options;
  const checker = verifier({ cloud, appId, clock, log: options.log ?? console.error });
  let token: { value: string; until: number } | undefined;

  async function botToken(): Promise<string> {
    const now = clock.now().getTime();
    if (token && now < token.until) return token.value;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: appId,
      client_secret: options.appSecret,
      scope: cloud.botScope,
    });
    const answered = JSON.parse(
      await boundedFetch(
        `${cloud.loginEndpoint}/${encodeURIComponent(options.tenantId)}/oauth2/v2.0/token`,
        { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } },
        { who: "Microsoft sign-in service", timeoutMs: TIMEOUT_MS },
      ),
    ) as { access_token?: unknown; expires_in?: unknown };
    if (typeof answered.access_token !== "string")
      throw new PortError("provider_error", "The Microsoft sign-in service answered no token.");
    const life = typeof answered.expires_in === "number" ? answered.expires_in * 1000 : 3_600_000;
    token = { value: answered.access_token, until: now + life - TOKEN_MARGIN_MS };
    return token.value;
  }

  /** One call to the Bot Connector with the bot's token, answering its JSON. */
  async function connector(method: "POST" | "PUT", url: string, body: unknown) {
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
      { who: "Teams", timeoutMs: TIMEOUT_MS },
    );
    return (answered ? JSON.parse(answered) : {}) as { id?: unknown };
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

    async receive({ authorization, body }) {
      // The token first: the body is read only once it holds, must come from Teams, and must name
      // the token's endpoint.
      const named = await checker.verify(authorization);
      const activity = activityOf(body);
      fromTeams(activity);
      sameServiceUrl(named, serviceUrlOf(activity));
      return inboundOf(activity);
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
