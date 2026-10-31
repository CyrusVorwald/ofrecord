import {
  byCodeUnit,
  type Clock,
  type ContextAccess,
  type ContextCandidate,
  type ContextSourcePort,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { type GraphToken, graphReader, listOf, pages } from "./graph.ts";

/**
 * Teams messages as context (ADR 0014, section 7), read only, with the app's own token in the
 * Organization's tenant: a channel post with its replies, or one message of a channel or a chat.
 * The app holds resource-specific consent per team and chat (`ChannelMessage.Read.Group`,
 * `ChatMessage.Read.Chat`), granted by the team's or chat's owner when the app is added there, not
 * a tenant-wide grant. Reads are outbound, so a boundary may link a pasted message too; the "Add
 * to case" message action is the bot's and needs Teams' inbound path.
 *
 * An item's key names where it is and whether it is the thread or one message:
 * `thread/channel/<team>/<channel>/<root>`, `message/channel/<team>/<channel>/<root>/<message>`,
 * or `message/chat/<chat>/<message>`, each part escaped. A message is outside text when its author
 * is not a member of the tenant (a guest of another tenant, an anonymous or federated user), and
 * when an app or a bot posted it, since an incoming webhook relays what anyone sends it (static
 * review SA-5).
 *
 * The app's token reads any team or chat that added it, so a pasted link is read only once the
 * person who pasted it is found among that chat's or channel's members by their Entra object id
 * (static review SB-2: the app never reads for someone what they could not), through the
 * resource-specific `ChatMember.Read.Chat` and `ChannelMember.Read.Group`.
 */
export interface GraphTeamsMessagesOptions {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
  clock: Clock;
  /** The tenant the app is registered in, for a deployment that serves one; absent for SaaS. */
  homeTenant?: string;
}

/** A thread's replies, 50 a page (Graph's most), to four pages. */
const REPLIES_PAGE = 50;
const REPLIES_PAGES = 4;
const TEXT_MAX = 100_000;
const TITLE_MAX = 300;
const TITLE_WORDS = 80;

/** Where a message is. A reply's `root` is the post it replies to; a root's is itself. */
export type TeamsPlace =
  | { in: "channel"; teamId: string; channelId: string; rootId: string; messageId: string }
  | { in: "chat"; chatId: string; messageId: string };

const esc = encodeURIComponent;

/** The key of the thread, or of one message, at a place. */
export function teamsKey(place: TeamsPlace, thread: boolean): string {
  if (place.in === "chat") return `message/chat/${esc(place.chatId)}/${esc(place.messageId)}`;
  const base = `channel/${esc(place.teamId)}/${esc(place.channelId)}/${esc(place.rootId)}`;
  return thread ? `thread/${base}` : `message/${base}/${esc(place.messageId)}`;
}

/** The place and scope a key names, or null when it is not one. */
export function teamsKeyPlace(key: string): { place: TeamsPlace; thread: boolean } | null {
  const [scope, where, ...ids] = key.split("/");
  let parts: string[];
  try {
    parts = ids.map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts.some((p) => !p)) return null;
  if (where === "chat" && scope === "message" && parts.length === 2) {
    const [chatId = "", messageId = ""] = parts;
    return { place: { in: "chat", chatId, messageId }, thread: false };
  }
  if (where !== "channel") return null;
  const [teamId = "", channelId = "", rootId = "", messageId = rootId] = parts;
  if (scope === "thread" && parts.length === 3)
    return { place: { in: "channel", teamId, channelId, rootId, messageId: rootId }, thread: true };
  if (scope === "message" && parts.length === 4)
    return { place: { in: "channel", teamId, channelId, rootId, messageId }, thread: false };
  return null;
}

/**
 * The place a Teams message link names (`/l/message/<conversation>/<message>?groupId=&parentMessageId=`),
 * or null when it is not Teams' in this cloud. A channel's link names its team by `groupId`; a
 * chat's names none.
 */
export function teamsLinkPlace(url: string, teamsWeb: string): TeamsPlace | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const base = new URL(teamsWeb);
  const prefix = `${base.pathname.replace(/\/$/, "")}/l/message/`;
  if (u.origin !== base.origin || !u.pathname.startsWith(prefix)) return null;
  const [conversation, message] = u.pathname.slice(prefix.length).split("/");
  let conversationId: string;
  let messageId: string;
  try {
    conversationId = decodeURIComponent(conversation ?? "");
    messageId = decodeURIComponent(message ?? "");
  } catch {
    return null;
  }
  if (!conversationId || !/^\d{1,20}$/.test(messageId)) return null;
  const teamId = u.searchParams.get("groupId");
  if (!teamId) return { in: "chat", chatId: conversationId, messageId };
  const parent = u.searchParams.get("parentMessageId");
  const rootId = parent && /^\d{1,20}$/.test(parent) && parent !== "0" ? parent : messageId;
  return { in: "channel", teamId, channelId: conversationId, rootId, messageId };
}

/** The named references a message's HTML uses, by name. */
const NAMED: Record<string, string> = {
  nbsp: " ",
  lt: "<",
  gt: ">",
  quot: '"',
  amp: "&",
  apos: "'",
};

/**
 * A character reference's character, read once: a name, or a decimal or hex code point; the
 * reference as written when it names none.
 */
function referenced(written: string, name: string): string {
  const code = /^#x/i.test(name)
    ? Number.parseInt(name.slice(2), 16)
    : name.startsWith("#")
      ? Number(name.slice(1))
      : Number.NaN;
  if (Number.isNaN(code)) return NAMED[name.toLowerCase()] ?? written;
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : written;
}

/**
 * HTML a message's body holds, as plain text: tags gone, breaks kept, and every character reference
 * decoded in one pass, so what one decodes to is never read as another.
 */
export function plainText(html: string): string {
  return html
    .replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|nbsp|lt|gt|quot|amp|apos);/gi, referenced)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A message as the connector reads it, from Graph's `chatMessage` or a message action's payload. */
export interface TeamsMessage {
  id: string;
  createdAt: string;
  subject: string | null;
  text: string;
  author: string;
  /** The author is outside the tenant: another tenant's guest, or not an Entra user at all. */
  outside: boolean;
  url: string | null;
}

const INSIDE_TYPES = new Set(["aadUser", "onPremiseAadUser"]);

/** Graph's `chatMessage` (or Bot Framework's `messagePayload`, the same shape) as a message. */
function teamsMessageOf(m: JsonObject, tenantId: string | null): TeamsMessage | null {
  const id = textOf(m.id);
  if (!id || textOf(m.deletedDateTime)) return null;
  const user = jsonAt(m, "from", "user");
  const app = jsonAt(m, "from", "application");
  const type = textOf(jsonAt(user, "userIdentityType")) ?? (app ? "application" : "unknown");
  const theirs = textOf(jsonAt(user, "tenantId"));
  const body = textOf(jsonAt(m, "body", "content")) ?? "";
  const html = textOf(jsonAt(m, "body", "contentType"))?.toLowerCase() !== "text";
  return {
    id,
    createdAt: textOf(m.createdDateTime) ?? "",
    subject: textOf(m.subject) ?? null,
    text: html ? plainText(body) : body.trim(),
    author: textOf(jsonAt(user, "displayName")) ?? textOf(jsonAt(app, "displayName")) ?? "Someone",
    // An app's or a bot's post is outside: an incoming webhook relays whatever anyone sends it.
    outside:
      user === undefined ||
      !INSIDE_TYPES.has(type) ||
      (theirs !== undefined && tenantId !== null && theirs !== tenantId),
    url: textOf(m.webUrl) ?? textOf(m.linkToMessage) ?? null,
  };
}

const firstWords = (text: string) => {
  const line =
    text
      .split("\n")
      .find((l) => l.trim())
      ?.trim() ?? "";
  return line.length > TITLE_WORDS ? `${line.slice(0, TITLE_WORDS - 1).trimEnd()}…` : line;
};

/** The item for messages at a place, the first being the root or the one message. */
function teamsCandidate(
  place: TeamsPlace,
  thread: boolean,
  messages: TeamsMessage[],
): ContextCandidate | null {
  const [first] = messages;
  const last = messages.at(-1);
  if (!first || !last) return null;
  const title = first.subject ?? firstWords(first.text);
  return {
    kind: "chat_thread",
    externalId: teamsKey(place, thread).slice(0, 500),
    url: first.url,
    title: (title || "Teams message").slice(0, TITLE_MAX),
    text: messages
      .map((m) => `${m.author}, ${m.createdAt}:\n${m.text}`)
      .join("\n\n")
      .slice(0, TEXT_MAX),
    author: { name: first.author, address: null },
    occurredAt: new Date(last.createdAt || first.createdAt),
    outside: messages.some((m) => m.outside),
  };
}

const tenantOf = (access: ContextAccess | undefined) => {
  if (access && "tenantId" in access) return access.tenantId;
  throw new PortError("not_consented", "No Microsoft tenant is set up for Teams.");
};

/** Pages of a member list read at most, 100 members each: a chat holds at most 250. */
const MEMBER_PAGES = 50;

/** The members list of a place: a chat's, or a channel's (a private or shared channel has its own). */
const membersPath = (place: TeamsPlace) =>
  place.in === "chat"
    ? `chats/${esc(place.chatId)}/members`
    : `teams/${esc(place.teamId)}/channels/${esc(place.channelId)}/members`;

/** Whether the Entra object id `member` is among a place's members, page by page. */
async function isMember(
  graph: ReturnType<typeof graphReader>,
  tenantId: string,
  place: TeamsPlace,
  member: string,
): Promise<boolean> {
  let next: string | undefined = membersPath(place);
  for (let page = 0; next && page < MEMBER_PAGES; page++) {
    const answered = await graph.get({ tenantId }, next);
    if (
      listOf(answered.value).some((m) => textOf(m.userId)?.toLowerCase() === member.toLowerCase())
    )
      return true;
    next = textOf(answered["@odata.nextLink"]);
  }
  return false;
}

/**
 * Reads a place's messages with a token: the app's own in a tenant, or a person's delegated one,
 * as a search lead is read again.
 */
export function teamsReader(graph: ReturnType<typeof graphReader>) {
  return async function read(
    token: GraphToken,
    tenantId: string | null,
    place: TeamsPlace,
    thread: boolean,
  ) {
    const of = (m: JsonObject) => teamsMessageOf(m, tenantId);
    if (place.in === "chat") {
      const m = of(
        await graph.get(token, `chats/${esc(place.chatId)}/messages/${esc(place.messageId)}`),
      );
      return teamsCandidate(place, false, m ? [m] : []);
    }
    const post = `teams/${esc(place.teamId)}/channels/${esc(place.channelId)}/messages/${esc(place.rootId)}`;
    if (!thread) {
      const path =
        place.messageId === place.rootId ? post : `${post}/replies/${esc(place.messageId)}`;
      const m = of(await graph.get(token, path));
      return teamsCandidate(place, false, m ? [m] : []);
    }
    const root = of(await graph.get(token, post));
    const listed = await pages(
      (link) => graph.get(token, link),
      graph.root,
      `${post}/replies?$top=${REPLIES_PAGE}`,
      REPLIES_PAGES,
    );
    const replies = listed
      .map(of)
      .filter((m): m is TeamsMessage => m !== null)
      .sort((a, b) => byCodeUnit(a.createdAt, b.createdAt));
    return teamsCandidate(place, true, root ? [root, ...replies] : []);
  };
}

export function graphTeamsMessages(options: GraphTeamsMessagesOptions): ContextSourcePort {
  const graph = graphReader(options);
  const readWith = teamsReader(graph);
  const read = (tenantId: string, place: TeamsPlace, thread: boolean) =>
    readWith({ tenantId }, tenantId, place, thread);

  return {
    source: "teams",
    kinds: ["chat_thread"],
    ...(options.homeTenant ? { homeTenant: options.homeTenant } : {}),
    checksMember: { provider: "microsoft" },

    async resolve({ url, access }) {
      const place = teamsLinkPlace(url, options.cloud.teamsWeb);
      if (!place) return null;
      const tenantId = tenantOf(access);
      const member = access && "tenantId" in access ? access.member : undefined;
      if (!member)
        throw new PortError(
          "not_consented",
          "Who pasted the link has no Microsoft account connected.",
        );
      if (!(await isMember(graph, tenantId, place, member)))
        throw new PortError("forbidden", "Who pasted the link is not in that chat or channel.");
      // A pasted channel link brings its thread, as a pasted Slack thread does in Linear.
      const found = await read(tenantId, place, place.in === "channel");
      if (!found) throw new PortError("not_found", "Teams has no message there.");
      return found;
    },

    async fetch({ externalId, access }) {
      const named = teamsKeyPlace(externalId);
      if (!named) return null;
      try {
        return await read(tenantOf(access), named.place, named.thread);
      } catch (error) {
        if (error instanceof PortError && error.code === "not_found") return null;
        throw error;
      }
    },
  };
}
