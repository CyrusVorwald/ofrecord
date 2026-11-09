import { type channels, chatPlatformNames } from "./lists.ts";

/**
 * Each channel's words after a history line's verb: how a change came when it was not the web or
 * the System. "in Teams" or "in Slack" is a button on an approval card (ADR 0014), "through the
 * assistant" what the in-app assistant did as the person who asked (ADR 0013). Typed by the list,
 * so a channel added to `channels` fails the typecheck until it has words.
 */
const words: Record<(typeof channels)[number], string> = {
  web: "",
  system: "",
  check: "",
  email: "by email",
  api: "through the API",
  assistant: "through the assistant",
  import: "by import",
  fac: "from the FAC",
  teams: `in ${chatPlatformNames.teams}`,
  slack: `in ${chatPlatformNames.slack}`,
};

const isListed = (channel: string): channel is keyof typeof words => Object.hasOwn(words, channel);

/**
 * How a change came, as the record history and the case history say it after the verb, with no
 * leading space: "by email", "in Teams", an MCP client by its slug in words ("through claude code",
 * until the server names the client: web-12 owner question 2), and nothing for the web, the
 * System, a Check, or an App acting as itself (`app:<slug>`), which the line already names as its
 * Actor (wave 7, CMP-4). A channel it does not know is said as it is, so none is hidden.
 */
export function channelWords(channel: string): string {
  if (isListed(channel)) return words[channel];
  if (channel.startsWith("app:")) return "";
  if (channel.startsWith("mcp:")) return `through ${channel.slice(4).replaceAll("-", " ")}`;
  return channel;
}
