import type { Channel } from "./history.ts";
import { type channels, chatPlatformNames, slugWords } from "./lists.ts";

/** ADR 0013's REST OAuth client's channel, which `Channel` holds once that sign-in ships. */
type ApiClientChannel = `api:${string}`;

/**
 * Each listed channel: the words after a history line's verb, and its name in a column. "in Teams"
 * or "in Slack" is a button on an approval card (ADR 0014), "through the assistant" what the in-app
 * assistant did as the person who asked (ADR 0013). Typed by the list, so a channel added to
 * `channels` fails the typecheck until it has both.
 */
const said: Record<(typeof channels)[number], { after: string; name: string }> = {
  web: { after: "", name: "Web" },
  system: { after: "", name: "OfRecord" },
  check: { after: "", name: "Check" },
  email: { after: "by email", name: "Email" },
  api: { after: "through the API", name: "API" },
  assistant: { after: "through the assistant", name: "Assistant" },
  import: { after: "by import", name: "Import" },
  fac: { after: "from the FAC", name: "FAC" },
  teams: { after: `in ${chatPlatformNames.teams}`, name: chatPlatformNames.teams },
  slack: { after: `in ${chatPlatformNames.slack}`, name: chatPlatformNames.slack },
};

const isListed = (channel: string): channel is keyof typeof said => Object.hasOwn(said, channel);

/** A connected client's slug, from its channel (`mcp:<client>` or `api:<client>`), or null for any other. */
const clientSlug = (channel: string): string | null =>
  channel.startsWith("mcp:") || channel.startsWith("api:") ? channel.slice(4) : null;

/**
 * How a change came, as the record history and the case history say it after the verb, with no
 * leading space: "by email", "in Teams", a connected client (`mcp:<client>` or `api:<client>`) by
 * the name the server sends (`client_name`), its slug in words only when the server has none
 * ("through claude code"), and nothing for the web, the System, a Check, or an App acting as itself
 * (`app:<slug>`), which the line already names as its Actor (wave 7, CMP-4). A channel it does not
 * know is said as it is, so none is hidden.
 */
export function channelWords(
  channel: Channel | ApiClientChannel,
  client: string | null = null,
): string {
  if (isListed(channel)) return said[channel].after;
  if (channel.startsWith("app:")) return "";
  const slug = clientSlug(channel);
  if (slug !== null) return `through ${client ?? slugWords(slug)}`;
  return channel;
}

/**
 * A channel's name in a column, such as the audit log's How or the Audit package's Channel: "Web",
 * "Email", "Import", "App" for an App (the Who column names which), and a connected client by
 * `client`, the name its caller holds (the audit log's client list, or the package's `clients`),
 * its slug in words when that is null. A channel it does not know is said as it is, so none is
 * hidden.
 */
export function channelName(
  channel: Channel | ApiClientChannel,
  client: string | null = null,
): string {
  if (isListed(channel)) return said[channel].name;
  if (channel.startsWith("app:")) return "App";
  const slug = clientSlug(channel);
  if (slug !== null) return client ?? slugWords(slug);
  return channel;
}
