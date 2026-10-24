import {
  type ChatInbound,
  isJsonObject,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
} from "@ofrecord/ports";
import { TEAMS_CHANNEL } from "./verify.ts";

/**
 * The Bot Framework activity Teams posts (https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference#activity-object),
 * read only once its token is verified, and only the fields the core needs. The rest of the
 * platform's shape stays here.
 */

const malformed = (what: string) =>
  new PortError("invalid_input", `Teams sent an activity without ${what}.`);

/** The JSON body, which must be an object. */
export function activityOf(body: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PortError("invalid_input", "Teams sent a body that is not JSON.");
  }
  if (!isJsonObject(parsed))
    throw new PortError("invalid_input", "Teams sent a body that is not an activity.");
  return parsed;
}

/**
 * Refuses an activity from any channel but Teams. An Azure Bot has Web Chat on by default, and a
 * Web Chat or Direct Line client writes its own `from` and `channelData`, so an activity from one
 * could name any person and tenant. Bot Framework passes the channel to its endorsement check
 * (`jwtTokenExtractor.js`); the Teams SDK does not check it at all.
 */
export function fromTeams(activity: JsonObject): void {
  if (activity.channelId !== TEAMS_CHANNEL)
    throw new PortError(
      "invalid_token",
      "The request to Teams was refused: it came from another channel than Teams.",
    );
}

/** The activity's `serviceUrl`, which its token must name too. */
export const serviceUrlOf = (activity: JsonObject) => textOf(activity.serviceUrl);

/** The person who acted, from the activity Teams vouched for: tenant, Entra object id, app id, name. */
function userOf(activity: JsonObject) {
  const tenantId =
    textOf(jsonAt(activity, "conversation", "tenantId")) ??
    textOf(jsonAt(activity, "channelData", "tenant", "id"));
  const userId = textOf(jsonAt(activity, "from", "aadObjectId"));
  if (!tenantId) throw malformed("a tenant");
  if (!userId) throw malformed("the person's Entra id");
  const appUserId = textOf(jsonAt(activity, "from", "id"));
  const name = textOf(jsonAt(activity, "from", "name"));
  return { tenantId, userId, ...(appUserId ? { appUserId } : {}), ...(name ? { name } : {}) };
}

function conversationOf(activity: JsonObject) {
  const serviceUrl = serviceUrlOf(activity);
  const conversationId = textOf(jsonAt(activity, "conversation", "id"));
  if (!serviceUrl || !conversationId) throw malformed("its conversation");
  return { serviceUrl, conversationId };
}

/**
 * An address on the app's domain pasted in a compose box or a message, which Teams asks the app's
 * messaging extension to preview (wave 7, CMP-7; the manifest's `messageHandlers` of type `link`,
 * https://learn.microsoft.com/en-us/microsoftteams/platform/messaging-extensions/how-to/link-unfurling):
 * the invoke `composeExtension/queryLink`, whose `value.url` is the address. Answered in place.
 */
function linkOf(activity: JsonObject): ChatInbound {
  const url = textOf(jsonAt(activity, "value", "url"));
  if (!url) throw malformed("the address pasted");
  return { kind: "link", urls: [url], user: userOf(activity), at: {} };
}

/**
 * What the activity asks: a Universal Action (`adaptiveCard/action`), a press or the card asking
 * to be refreshed; a pasted link to preview (`composeExtension/queryLink`); the app added for a
 * person (`installationUpdate`, `add`); anything else ignored.
 */
export function inboundOf(activity: JsonObject): ChatInbound {
  if (activity.type === "invoke" && activity.name === "composeExtension/queryLink")
    return linkOf(activity);
  if (activity.type === "invoke" && activity.name === "adaptiveCard/action") {
    const action = jsonAt(activity, "value", "action");
    const verb = textOf(jsonAt(action, "verb"));
    const interactionId = textOf(activity.id);
    if (!verb) throw malformed("the action's verb");
    if (!interactionId) throw malformed("an id");
    const data = jsonAt(action, "data");
    const messageId = textOf(activity.replyToId);
    return {
      kind: "action",
      interactionId,
      verb,
      data: isJsonObject(data) ? data : {},
      user: userOf(activity),
      conversation: conversationOf(activity),
      ...(messageId ? { messageId } : {}),
    };
  }
  const added = activity.action === "add" || activity.action === "add-upgrade";
  if (
    activity.type === "installationUpdate" &&
    added &&
    jsonAt(activity, "conversation", "conversationType") === "personal"
  )
    return { kind: "installed", user: userOf(activity), conversation: conversationOf(activity) };
  return { kind: "ignored" };
}
