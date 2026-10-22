/**
 * A context connector (ADR 0014, section 7): one app people already use, such as Outlook,
 * Microsoft Teams, or Slack, whose items bear on a Case. The port recognizes a link a person
 * pasted and reads the item behind it, and reads it again to refresh it or find it gone. It only
 * reads. What it answers is written by the service's one writer, never by the adapter.
 */

import type { DelegatedSignIn } from "./calendar.ts";

/** The kinds an item may be; equal to `@ofrecord/schemas` context.ts `contextKinds`. */
export const contextCandidateKinds = [
  "meeting",
  "mail_thread",
  "chat_thread",
  "document",
  "request",
] as const;
export type ContextCandidateKind = (typeof contextCandidateKinds)[number];

export interface ContextCandidate {
  kind: ContextCandidateKind;
  /** The app's own id, stable for the item's life: 1 to 500 characters. */
  externalId: string;
  /** The link back to the item in its app, https only; null when it has none. */
  url: string | null;
  title: string;
  /** What the assistant reads: the thread's messages, the mail's body, at most 100,000 characters. */
  text: string | null;
  author: { name: string; address: string | null };
  occurredAt: Date;
  /** The app says the author is outside the tenant: a guest, a sender from another domain. */
  outside: boolean;
  /** A Party record the connector matched the author to, when it did. */
  partyId?: string | null;
  /**
   * For mail: whether the receiving server authenticated the author's address (`mailSender`
   * below). False credits the item to no Member or External Participant and makes it outside
   * text, since a From address alone is anyone's to write (static review SB-3).
   */
  senderAuthenticated?: boolean;
  /** Files the item carries that a person may keep as Documents (a mail's attachments). */
  attachments?: ContextAttachment[];
  /** Every address the item was sent to, lowercase: how an inbox routes it to a Case. */
  addressedTo?: string[];
  /**
   * A thread's messages, each by its own id, when `text` is `threadText` of them: the writer then
   * merges them with the messages it holds, so a read that sees fewer never shortens the item.
   */
  parts?: ContextPart[];
}

export interface ContextAttachment {
  /** The app's id for the file, which `attachment` reads; stable for the item's life. */
  id: string;
  name: string;
  contentType: string;
  sizeBytes: number;
}

/**
 * A person's own grant at the app (their mailbox), sealed by the caller. `rotated` is told the
 * refresh token the provider answered in its place, so the caller keeps the newest.
 */
export interface ContextGrant {
  refreshToken: string;
  rotated?(refreshToken: string): void;
}

/**
 * Whose access a read uses: a person's own grant (a port with `signIn`), or the app's own in a
 * tenant whose administrator consented, scoped there to named mailboxes, teams, or chats. A read
 * by link with the app's own access names `member`, the reader's own account id at the app's
 * provider, which a port that `checksMember` finds among the chat's or team's members first.
 */
export type ContextAccess =
  | { grant: ContextGrant }
  | { tenantId: string; mailbox?: string; member?: string };

/** One file's bytes. */
export interface ContextFile {
  body: ReadableStream<Uint8Array>;
  name: string;
  contentType: string;
}

/** What an inbox read gave since the last cursor, and where to go on from. */
export interface ContextInboxRead {
  items: ContextCandidate[];
  cursor: string;
}

export interface ContextSourcePort {
  /** One of `@ofrecord/schemas` context.ts `contextSources`; the item's `source`. */
  readonly source: string;
  readonly kinds: readonly ContextCandidateKind[];
  /**
   * For an app read with the app's own access: the tenant the deployment is registered in, when it
   * serves one; an Organization's own recorded tenant is used before it.
   */
  readonly homeTenant?: string;
  /**
   * The item a pasted link names, or null when the link is not this app's. Refuses `not_found`
   * when the app has no such item, `forbidden` when the account may not read it, and
   * `provider_error` when the app fails.
   */
  resolve(input: {
    account: string | null;
    url: string;
    access?: ContextAccess;
  }): Promise<ContextCandidate | null>;
  /** The item as it is now, or null when it is gone. */
  fetch(input: {
    account: string | null;
    externalId: string;
    access?: ContextAccess;
  }): Promise<ContextCandidate | null>;
  /**
   * Present when the app reads only with a person's own grant: how they connect it. Without a
   * grant such a port refuses its own links with `not_consented`, and answers null for another's.
   */
  readonly signIn?: DelegatedSignIn;
  /**
   * Present when the app reads a pasted link with its own access only after finding the person who
   * pasted it among the members of its chat or team (static review SB-2: no confused deputy): the
   * provider whose connection recorded their account id. Without `member` such a port refuses its
   * own links with `not_consented`, and a person who is not a member with `forbidden`.
   */
  readonly checksMember?: { provider: string };
  /** One attachment's bytes, by the ids `attachments` gave. Refuses `not_found` once it is gone. */
  attachment?(input: {
    access: ContextAccess;
    externalId: string;
    attachmentId: string;
  }): Promise<ContextFile>;
  /**
   * A shared mailbox's messages since `cursor` (or since `since` with none), each one item with its
   * `addressedTo`, read with the app's own access in the tenant. Outbound only: nothing is pushed.
   */
  inbox?(input: {
    access: { tenantId: string; mailbox: string };
    cursor: string | null;
    since: Date;
  }): Promise<ContextInboxRead>;
}

/**
 * One message of a thread, as a connector reads it: the app's stable id for it (a mail's RFC
 * Message-ID), when it was sent, and its words as shown (sender, time, and its own part).
 */
export interface ContextPart {
  id: string;
  at: string;
  text: string;
}

/** Between two messages of a thread's text. */
const PART_BREAK = "\n\n--- next message ---\n\n";
const PART_ID = "Message-ID: ";

/** A thread's text from its messages, oldest first, each headed by its id so it can be merged. */
export function threadText(parts: readonly ContextPart[]): string {
  return [...parts]
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .map((p) => `${PART_ID}${p.id}\nAt: ${p.at}\n${p.text}`)
    .join(PART_BREAK);
}

/** The messages a thread's text holds, as `threadText` wrote them; none for other text. */
export function threadParts(text: string | null): ContextPart[] {
  if (!text?.startsWith(PART_ID)) return [];
  return text.split(PART_BREAK).flatMap((block) => {
    const [head = "", at = "", ...rest] = block.split("\n");
    if (!head.startsWith(PART_ID) || !at.startsWith("At: ")) return [];
    return [{ id: head.slice(PART_ID.length), at: at.slice(4), text: rest.join("\n") }];
  });
}

/**
 * The messages of two reads of one thread, each once by its id, the newer read's words for a
 * message both hold. A thread never loses a message one mailbox has and another lacks.
 */
export function mergeParts(
  stored: readonly ContextPart[],
  incoming: readonly ContextPart[],
): ContextPart[] {
  const by = new Map(stored.map((p) => [p.id, p]));
  for (const p of incoming) by.set(p.id, p);
  return [...by.values()];
}
