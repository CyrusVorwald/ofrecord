import {
  type ChatInbound,
  isJsonObject,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
} from "@ofrecord/ports";
import { CHOOSE_ACTION, DECIDE_ACTION } from "./blocks.ts";
import type { SlackHost } from "./hosts.ts";

/**
 * The interaction payload Slack posts to the app's Interactivity URL
 * (https://docs.slack.dev/reference/interaction-payloads/block_actions-payload), read only once its
 * signature holds, and only the fields the core needs. The rest of Slack's shape stays here.
 */

const malformed = (what: string) =>
  new PortError("invalid_input", `Slack sent an interaction without ${what}.`);

/** The form body's `payload` field, which must hold a JSON object. */
export function payloadOf(body: string): JsonObject {
  const field = new URLSearchParams(body).get("payload");
  if (!field) throw new PortError("invalid_input", "Slack sent a body with no payload.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(field);
  } catch {
    throw new PortError("invalid_input", "Slack sent a payload that is not JSON.");
  }
  if (!isJsonObject(parsed))
    throw new PortError("invalid_input", "Slack sent a payload that is not an object.");
  return parsed;
}

/**
 * Refuses a payload for another app. The signing secret is the app's own, so a payload signed with
 * it names this app; checked all the same, as Slack's own SDKs check a verification token's app.
 */
export function forApp(payload: JsonObject, appId: string): void {
  if (payload.api_app_id !== appId)
    throw new PortError(
      "invalid_token",
      "The request to Slack's endpoint was refused: it names another app.",
    );
}

/**
 * The person who pressed: the install they pressed under, keyed as Bolt keys an installation
 * (`isEnterpriseInstall ? enterpriseId : teamId`): an Enterprise organization's id for an org-wide
 * install, else the workspace's, so two workspaces of one Enterprise organization each added on
 * their own stay apart (static review C-4); their Slack user id; and the name Slack gave.
 */
function userOf(payload: JsonObject) {
  const tenantId =
    payload.is_enterprise_install === true
      ? textOf(jsonAt(payload, "enterprise", "id"))
      : (textOf(jsonAt(payload, "team", "id")) ?? textOf(jsonAt(payload, "user", "team_id")));
  const userId = textOf(jsonAt(payload, "user", "id"));
  if (!tenantId) throw malformed("a workspace");
  if (!userId) throw malformed("the person's id");
  const name =
    textOf(jsonAt(payload, "user", "name")) ?? textOf(jsonAt(payload, "user", "username"));
  return { tenantId, userId, ...(name ? { name } : {}) };
}

/** The data a decision button carried in its `value`, as OfRecord drew it: a JSON object. */
function dataOf(value: unknown): JsonObject {
  try {
    const parsed: unknown = JSON.parse(String(value));
    if (isJsonObject(parsed)) return parsed;
  } catch {
    // Read as no data below, which records nothing and draws the copy anew.
  }
  return {};
}

/**
 * What the payload asks: a press of one of OfRecord's decision buttons (`block_actions` whose
 * action is `decide:<n>`), or of a button answering a question OfRecord asked (`choose:<n>`), with Slack's `trigger_id` as the press's id, unique to it, and the
 * `response_url` the answer goes to, kept only when it is Slack's own; anything else, the Open in
 * OfRecord button included, which Slack reports too, is ignored.
 */
export function inboundOf(payload: JsonObject, host: SlackHost): ChatInbound {
  if (payload.type !== "block_actions") return { kind: "ignored" };
  const actions = payload.actions;
  const action = Array.isArray(actions) && isJsonObject(actions[0]) ? actions[0] : undefined;
  const actionId = textOf(action?.action_id);
  const verb = actionId?.startsWith(`${DECIDE_ACTION}:`)
    ? "decide"
    : actionId?.startsWith(`${CHOOSE_ACTION}:`)
      ? "choose"
      : undefined;
  if (!action || !verb) return { kind: "ignored" };
  const interactionId = textOf(payload.trigger_id);
  const conversationId =
    textOf(jsonAt(payload, "channel", "id")) ?? textOf(jsonAt(payload, "container", "channel_id"));
  if (!interactionId) throw malformed("a trigger id");
  if (!conversationId) throw malformed("its conversation");
  const messageId = textOf(jsonAt(payload, "container", "message_ts"));
  const reply = textOf(payload.response_url);
  return {
    kind: "action",
    interactionId,
    verb,
    data: dataOf(action.value),
    user: userOf(payload),
    conversation: { serviceUrl: host.api, conversationId },
    ...(messageId ? { messageId } : {}),
    ...(reply?.startsWith(host.replyPrefix) ? { replyUrl: reply } : {}),
  };
}
