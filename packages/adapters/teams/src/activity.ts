import { type ChatInbound, PortError } from "@ofrecord/ports";
import { TEAMS_CHANNEL } from "./verify.ts";

/**
 * The Bot Framework activity Teams posts (https://learn.microsoft.com/en-us/azure/bot-service/rest-api/bot-framework-rest-connector-api-reference#activity-object),
 * read only once its token is verified, and only the fields the core needs. The rest of the
 * platform's shape stays here.
 */
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const at = (v: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((x, key) => (isObject(x) ? x[key] : undefined), v);

const malformed = (what: string) =>
  new PortError("invalid_input", `Teams sent an activity without ${what}.`);

/** The JSON body, which must be an object. */
export function activityOf(body: string): Json {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PortError("invalid_input", "Teams sent a body that is not JSON.");
  }
  if (!isObject(parsed))
    throw new PortError("invalid_input", "Teams sent a body that is not an activity.");
  return parsed;
}

/**
 * Refuses an activity from any channel but Teams. An Azure Bot has Web Chat on by default, and a
 * Web Chat or Direct Line client writes its own `from` and `channelData`, so an activity from one
 * could name any person and tenant. Bot Framework passes the channel to its endorsement check
 * (`jwtTokenExtractor.js`); the Teams SDK does not check it at all.
 */
export function fromTeams(activity: Json): void {
  if (activity.channelId !== TEAMS_CHANNEL)
    throw new PortError(
      "invalid_token",
      "The request to Teams was refused: it came from another channel than Teams.",
    );
}

/** The activity's `serviceUrl`, which its token must name too. */
export const serviceUrlOf = (activity: Json) => text(activity.serviceUrl);

/** The person who acted, from the activity Teams vouched for: tenant, Entra object id, app id, name. */
function userOf(activity: Json) {
  const tenantId =
    text(at(activity, "conversation", "tenantId")) ??
    text(at(activity, "channelData", "tenant", "id"));
  const userId = text(at(activity, "from", "aadObjectId"));
  if (!tenantId) throw malformed("a tenant");
  if (!userId) throw malformed("the person's Entra id");
  const appUserId = text(at(activity, "from", "id"));
  const name = text(at(activity, "from", "name"));
  return { tenantId, userId, ...(appUserId ? { appUserId } : {}), ...(name ? { name } : {}) };
}

function conversationOf(activity: Json) {
  const serviceUrl = serviceUrlOf(activity);
  const conversationId = text(at(activity, "conversation", "id"));
  if (!serviceUrl || !conversationId) throw malformed("its conversation");
  return { serviceUrl, conversationId };
}

/**
 * What the activity asks: a Universal Action (`adaptiveCard/action`), a press or the card asking
 * to be refreshed; the app added for a person (`installationUpdate`, `add`); anything else ignored.
 */
export function inboundOf(activity: Json): ChatInbound {
  if (activity.type === "invoke" && activity.name === "adaptiveCard/action") {
    const action = at(activity, "value", "action");
    const verb = text(at(action, "verb"));
    const interactionId = text(activity.id);
    if (!verb) throw malformed("the action's verb");
    if (!interactionId) throw malformed("an id");
    const data = at(action, "data");
    const messageId = text(activity.replyToId);
    return {
      kind: "action",
      interactionId,
      verb,
      data: isObject(data) ? data : {},
      user: userOf(activity),
      conversation: conversationOf(activity),
      ...(messageId ? { messageId } : {}),
    };
  }
  const added = activity.action === "add" || activity.action === "add-upgrade";
  if (
    activity.type === "installationUpdate" &&
    added &&
    at(activity, "conversation", "conversationType") === "personal"
  )
    return { kind: "installed", user: userOf(activity), conversation: conversationOf(activity) };
  return { kind: "ignored" };
}
