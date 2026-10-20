import {
  type Clock,
  type ContextAccess,
  type ContextAttachment,
  type ContextCandidate,
  type ContextGrant,
  type ContextSourcePort,
  type JsonObject,
  jsonAt,
  PortError,
  textOf,
} from "@ofrecord/ports";
import type { TeamsCloud } from "./cloud.ts";
import { type GraphToken, graphReader, listOf } from "./graph.ts";
import { microsoftSignIn } from "./signin.ts";

/**
 * Outlook mail threads as context (ADR 0014, section 7), read only, on the Teams app's registration:
 *
 * - **A person's own mail.** They connect their mailbox once with delegated `Mail.Read` (nothing
 *   that writes), then paste a message's Outlook link; the link names an item in their own mailbox
 *   only, so it is read with their grant and no one else's.
 * - **The Case mailbox.** A shared mailbox people forward or copy mail to, read with the app's own
 *   `Mail.Read`, which the tenant's administrator scopes to that one mailbox (Exchange RBAC for
 *   Applications), asked outbound for what arrived since the last read (`inbox`).
 *
 * A thread is one item, keyed by its root RFC 5322 Message-ID (the first of `References`, else
 * `In-Reply-To`, else its own), which every mailbox shares, so the thread a person linked and the
 * copy the Case mailbox received are the same item. Its text is each message's own part
 * (`uniqueBody`), as text, oldest first. It is outside text when any message came from or went to
 * an address outside the mailbox's domain, or forwards one, whose writer is then unknown.
 */
export interface GraphOutlookOptions {
  cloud: TeamsCloud;
  appId: string;
  appSecret: string;
  clock: Clock;
}

/** Delegated scopes: the ID token names the account, and `Mail.Read` reads its mail. */
export const OUTLOOK_SCOPES = ["openid", "email", "offline_access", "Mail.Read"] as const;

const SELECT =
  "id,subject,from,toRecipients,ccRecipients,receivedDateTime,internetMessageId,internetMessageHeaders,conversationId,webLink,uniqueBody,hasAttachments";
/** Text bodies, and ids that survive a move between folders. */
const PREFER = ['outlook.body-content-type="text"', 'IdType="ImmutableId"'];
const THREAD_MAX = 50;
const TEXT_MAX = 100_000;
const TITLE_MAX = 300;
/** The largest attachment kept: Outlook's own send limit for most tenants. */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** The pages one inbox read follows before it hands back where to go on from. */
const INBOX_PAGES = 10;

const quoted = (v: string) => `'${v.replace(/'/g, "''")}'`;

/**
 * The item id an Outlook on the web link names, in Graph's form, or null when the link is not
 * Outlook's in this cloud. Graph's own `webLink` carries `?ItemID=`; Outlook's address bar and its
 * "Copy link" carry the id as the path's last part after `id/` or `read/`. Outlook writes the id in
 * Exchange's web form, which Graph's differs from only in `-` and `_` for `/` and `+`.
 */
export function outlookItemId(url: string, hosts: readonly string[]): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = hosts.find((h) => {
    const base = new URL(h);
    return u.origin === base.origin && u.pathname.startsWith(base.pathname.replace(/\/$/, ""));
  });
  if (!host) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  const after = parts.findIndex((p) => p === "id" || p === "read");
  const raw =
    u.searchParams.get("ItemID") ?? u.searchParams.get("itemid") ?? parts[after + 1] ?? null;
  if (after < 0 && !u.searchParams.has("ItemID") && !u.searchParams.has("itemid")) return null;
  if (!raw) return null;
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return /^[A-Za-z0-9+/=_-]{8,1000}$/.test(id) ? id.replace(/\//g, "-").replace(/\+/g, "_") : null;
}

const headerOf = (m: JsonObject, name: string) =>
  listOf(m.internetMessageHeaders).find(
    (h) => String(h.name ?? "").toLowerCase() === name.toLowerCase(),
  )?.value;

/** The Message-ID a thread is known by in every mailbox: its root's. */
export function threadKey(m: JsonObject): string | null {
  const first = (v: unknown) => (typeof v === "string" ? /<[^<>\s]+>/.exec(v)?.[0] : undefined);
  return (
    first(headerOf(m, "References")) ??
    first(headerOf(m, "In-Reply-To")) ??
    textOf(m.internetMessageId) ??
    null
  );
}

/** A subject without its replies' and forwards' prefixes. */
export const subjectOf = (subject: string) =>
  subject.replace(/^(\s*(re|fw|fwd|aw|sv|wg)\s*:\s*)+/i, "").trim();

const forwards = (subject: string) => /^\s*(fw|fwd|wg)\s*:/i.test(subject);

type Address = { name: string; address: string | null };
const addressOf = (v: unknown): Address => ({
  name:
    textOf(jsonAt(v, "emailAddress", "name")) ??
    textOf(jsonAt(v, "emailAddress", "address")) ??
    "Unknown sender",
  address: textOf(jsonAt(v, "emailAddress", "address"))?.toLowerCase() ?? null,
});
const recipientsOf = (m: JsonObject) =>
  [...listOf(m.toRecipients), ...listOf(m.ccRecipients)].map(addressOf);

const domainOf = (address: string | null) => address?.split("@")[1]?.toLowerCase() ?? null;

/** Whether an address is outside the domain: neither it nor one of its subdomains. */
export const outsideOf = (address: string | null, inside: string | null) => {
  const domain = domainOf(address);
  if (!domain || !inside) return true;
  return domain !== inside && !domain.endsWith(`.${inside}`);
};

const received = (m: JsonObject) => textOf(m.receivedDateTime) ?? "";

/** One thread from its messages as one mailbox has them. */
export function threadOf(
  messages: JsonObject[],
  inside: string | null,
  attachments: ContextAttachment[] = [],
  addressedTo: string[] = [],
): ContextCandidate | null {
  const sorted = [...messages].sort((a, b) => received(a).localeCompare(received(b)));
  const root = sorted[0];
  const last = sorted.at(-1);
  if (!root || !last) return null;
  const key = sorted.map(threadKey).find((k) => k !== null);
  if (!key) return null;
  const subject = textOf(root.subject) ?? "";
  const text = sorted
    .map((m) => {
      const from = addressOf(m.from);
      const body = (textOf(jsonAt(m, "uniqueBody", "content")) ?? "").trim();
      return `From: ${from.name}${from.address ? ` <${from.address}>` : ""}\nSent: ${received(m)}\n\n${body}`;
    })
    .join("\n\n---\n\n");
  const outside = sorted.some(
    (m) =>
      forwards(textOf(m.subject) ?? "") ||
      [addressOf(m.from), ...recipientsOf(m)].some((a) => outsideOf(a.address, inside)),
  );
  return {
    kind: "mail_thread",
    externalId: key.slice(0, 500),
    url: textOf(last.webLink) ?? null,
    title: (subjectOf(subject) || "(no subject)").slice(0, TITLE_MAX),
    text: text.slice(0, TEXT_MAX),
    author: addressOf(root.from),
    occurredAt: new Date(received(last)),
    outside,
    ...(attachments.length ? { attachments } : {}),
    ...(addressedTo.length ? { addressedTo } : {}),
  };
}

/** An attachment id as the port gives it: its message's and its own. */
const attachmentKey = (messageId: string, attachmentId: string) => `${messageId}|${attachmentId}`;

/** A file someone sent, as one item: not an inline image, an item, or a link, and not too large. */
function fileOf(messageId: string, a: JsonObject): ContextAttachment[] {
  const size = typeof a.size === "number" ? a.size : 0;
  if (a["@odata.type"] !== "#microsoft.graph.fileAttachment" || a.isInline === true) return [];
  if (size > ATTACHMENT_MAX_BYTES) return [];
  return [
    {
      id: attachmentKey(messageId, String(a.id)),
      name: textOf(a.name) ?? "attachment",
      contentType: textOf(a.contentType) ?? "application/octet-stream",
      sizeBytes: size,
    },
  ];
}

/** The addresses each conversation's new messages went to, by conversation. */
function addressedByConversation(arrived: JsonObject[]): Map<string, Set<string>> {
  const by = new Map<string, Set<string>>();
  for (const m of arrived) {
    const id = String(m.conversationId);
    const to = by.get(id) ?? new Set<string>();
    for (const r of recipientsOf(m)) if (r.address) to.add(r.address);
    by.set(id, to);
  }
  return by;
}

export function graphOutlook(options: GraphOutlookOptions): ContextSourcePort {
  const { cloud, clock } = options;
  const graph = graphReader(options);
  const signIn = microsoftSignIn(options, OUTLOOK_SCOPES);
  const { refresh, ...shownSignIn } = signIn;
  /** Access tokens by the refresh token that got them, used until a minute before they end. */
  const held = new Map<string, { bearer: string; account: string | null; until: number }>();

  /** A person's access: a token for their grant, and the domain of their mailbox. */
  async function delegated(grant: ContextGrant) {
    const now = clock.now().getTime();
    const found = held.get(grant.refreshToken);
    if (found && now < found.until) return found;
    const got = await refresh(grant.refreshToken);
    if (got.refreshToken !== grant.refreshToken) grant.rotated?.(got.refreshToken);
    const access = {
      bearer: got.accessToken,
      account: got.account,
      until: now + got.expiresInMs - 60_000,
    };
    if (held.size > 500) held.clear();
    held.set(got.refreshToken, access);
    return access;
  }

  /** The token, the mailbox's path, and the domain inside it, for an access. */
  async function mailboxOf(access: ContextAccess | undefined) {
    if (!access) throw new PortError("not_consented", "Connect Outlook to read mail from it.");
    if ("grant" in access) {
      const a = await delegated(access.grant);
      return { token: { bearer: a.bearer } as GraphToken, box: "me", inside: domainOf(a.account) };
    }
    if (!access.mailbox) throw new PortError("not_consented", "No mailbox was named.");
    return {
      token: { tenantId: access.tenantId } as GraphToken,
      box: `users/${encodeURIComponent(access.mailbox)}`,
      inside: domainOf(access.mailbox),
    };
  }
  type Box = Awaited<ReturnType<typeof mailboxOf>>;

  async function attachmentsOf(b: Box, messages: JsonObject[]): Promise<ContextAttachment[]> {
    const out: ContextAttachment[] = [];
    for (const m of messages.filter((x) => x.hasAttachments === true)) {
      const id = String(m.id);
      const listed = await graph.get(
        b.token,
        `${b.box}/messages/${encodeURIComponent(id)}/attachments?$select=id,name,contentType,size,isInline`,
        PREFER,
      );
      out.push(...listOf(listed.value).flatMap((a) => fileOf(id, a)));
    }
    return out;
  }

  async function conversation(b: Box, conversationId: string, addressedTo: string[] = []) {
    const listed = await graph.get(
      b.token,
      `${b.box}/messages?$filter=${encodeURIComponent(`conversationId eq ${quoted(conversationId)}`)}&$select=${SELECT}&$top=${THREAD_MAX}`,
      PREFER,
    );
    const messages = listOf(listed.value);
    return threadOf(messages, b.inside, await attachmentsOf(b, messages), addressedTo);
  }

  /**
   * The inbox's new messages since `cursor` (a link Graph gave), or since `since` at first,
   * following at most `INBOX_PAGES` pages; the link to go on from, next or delta.
   */
  async function changes(b: Box, cursor: string | null, since: Date) {
    const select = "id,conversationId,toRecipients,ccRecipients,receivedDateTime";
    let next: string | null =
      cursor ??
      `${b.box}/mailFolders/inbox/messages/delta?$select=${select}&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}`;
    let last = cursor ?? "";
    const arrived: JsonObject[] = [];
    for (let page = 0; next && page < INBOX_PAGES; page += 1) {
      const read = await graph.get(b.token, next, [...PREFER, "odata.maxpagesize=50"]);
      arrived.push(...listOf(read.value).filter((m) => !("@removed" in m)));
      const delta = textOf(read["@odata.deltaLink"]);
      next = textOf(read["@odata.nextLink"]) ?? null;
      last = next ?? delta ?? last;
      if (delta) break;
    }
    return { arrived, last };
  }

  return {
    source: "outlook",
    kinds: ["mail_thread"],
    signIn: shownSignIn,

    async resolve({ url, access }) {
      const itemId = outlookItemId(url, cloud.outlookWeb);
      if (!itemId) return null;
      const b = await mailboxOf(access);
      const message = await graph.get(
        b.token,
        `${b.box}/messages/${encodeURIComponent(itemId)}?$select=id,conversationId`,
        PREFER,
      );
      const found = await conversation(b, String(message.conversationId));
      if (!found) throw new PortError("not_found", "Outlook has no thread there.");
      return found;
    },

    async fetch({ externalId, access }) {
      const b = await mailboxOf(access);
      const listed = await graph.get(
        b.token,
        `${b.box}/messages?$filter=${encodeURIComponent(`internetMessageId eq ${quoted(externalId)}`)}&$select=id,conversationId&$top=1`,
        PREFER,
      );
      const root = listOf(listed.value)[0];
      return root ? conversation(b, String(root.conversationId)) : null;
    },

    async attachment({ access, attachmentId }) {
      const [messageId, id] = attachmentId.split("|");
      if (!messageId || !id) throw new PortError("not_found", "That attachment is not there.");
      const b = await mailboxOf(access);
      const a = await graph.get(
        b.token,
        `${b.box}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(id)}`,
        PREFER,
      );
      const bytes = Buffer.from(textOf(a.contentBytes) ?? "", "base64");
      if (!bytes.length || bytes.length > ATTACHMENT_MAX_BYTES)
        throw new PortError("not_found", "That attachment is not there.");
      return {
        name: textOf(a.name) ?? "attachment",
        contentType: textOf(a.contentType) ?? "application/octet-stream",
        body: new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(bytes));
            c.close();
          },
        }),
      };
    },

    async inbox({ access, cursor, since }) {
      const b = await mailboxOf(access);
      const { arrived, last } = await changes(b, cursor, since);
      const items: ContextCandidate[] = [];
      for (const [id, to] of addressedByConversation(arrived)) {
        const thread = await conversation(b, id, [...to]);
        if (thread) items.push(thread);
      }
      return { items, cursor: last };
    },
  };
}
