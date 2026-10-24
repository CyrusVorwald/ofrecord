import {
  type ChatInbound,
  isJsonObject,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
} from "@ofrecord/ports";

/**
 * What Slack's Events API posts to the app's Event Subscriptions Request URL (wave 7, CMP-7;
 * https://docs.slack.dev/apis/events-api/), read only once its signature holds, as a press is:
 * the endpoint's check (`url_verification`, answered with its challenge), and `link_shared`
 * (https://docs.slack.dev/reference/events/link_shared), sent when a person posts an address on a
 * domain the app registered, which the app answers with `chat.unfurl`. Every other event is
 * ignored. Only the fields the core needs leave this file.
 */

const malformed = (what: string) =>
  new PortError("invalid_input", `Slack sent an event without ${what}.`);

/** The JSON body, which must be an object. */
export function eventOf(body: string): JsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new PortError("invalid_input", "Slack sent an event that is not JSON.");
  }
  if (!isJsonObject(parsed))
    throw new PortError("invalid_input", "Slack sent an event that is not an object.");
  return parsed;
}

/**
 * The install the event came under, keyed as `payload.ts` keys a press's: the Enterprise
 * organization for an org-wide install, else the workspace. Slack names the installation that
 * received it in `authorizations` (https://docs.slack.dev/apis/events-api/#authorizations).
 */
function tenantOf(event: JsonObject): string | undefined {
  const authorizations = event.authorizations;
  const first = Array.isArray(authorizations) ? authorizations[0] : undefined;
  if (jsonAt(first, "is_enterprise_install") === true)
    return textOf(jsonAt(first, "enterprise_id")) ?? textOf(event.enterprise_id);
  return textOf(event.team_id) ?? textOf(jsonAt(first, "team_id"));
}

/** The addresses a `link_shared` names, each once, in order. */
function urlsOf(links: unknown): string[] {
  const urls = Array.isArray(links) ? links.map((l) => textOf(jsonAt(l, "url"))) : [];
  return [...new Set(urls.filter((u): u is string => u !== undefined))];
}

/**
 * Where the previews go back: the message by its channel and timestamp, or, for a link still in the
 * composer, its `unfurl_id` and `source`, as `chat.unfurl` takes either.
 */
function placeOf(inner: JsonObject): Record<string, string> | undefined {
  const unfurlId = textOf(inner.unfurl_id);
  const source = textOf(inner.source);
  if (unfurlId && source) return { unfurl_id: unfurlId, source };
  const channel = textOf(inner.channel);
  const ts = textOf(inner.message_ts);
  return channel && ts ? { channel, ts } : undefined;
}

/**
 * What a verified event asks. A link shared in a channel another organization also holds (Slack
 * Connect, `is_ext_shared_channel`) is ignored: its people are outside, and a preview would show
 * them what the Case waits on.
 */
export function eventInboundOf(event: JsonObject): ChatInbound {
  if (event.type === "url_verification") {
    const challenge = textOf(event.challenge);
    if (!challenge) throw malformed("a challenge");
    return { kind: "handshake", answer: { challenge } };
  }
  const inner = jsonAt(event, "event");
  if (event.type !== "event_callback" || !isJsonObject(inner) || inner.type !== "link_shared")
    return { kind: "ignored" };
  if (event.is_ext_shared_channel === true) return { kind: "ignored" };
  const tenantId = tenantOf(event);
  const userId = textOf(inner.user);
  if (!tenantId) throw malformed("a workspace");
  if (!userId) throw malformed("the person's id");
  const at = placeOf(inner);
  if (!at) throw malformed("the message it is in");
  const urls = urlsOf(inner.links);
  if (!urls.length) return { kind: "ignored" };
  return { kind: "link", urls, user: { tenantId, userId }, at, later: true };
}
