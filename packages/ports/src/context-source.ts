/**
 * A context connector (ADR 0014, section 7): one app people already use, such as Outlook,
 * Microsoft Teams, or Slack, whose items bear on a Case. The port recognizes a link a person
 * pasted and reads the item behind it, and reads it again to refresh it or find it gone. It only
 * reads. What it answers is written by the service's one writer, never by the adapter.
 */

import type { DelegatedSignIn } from "./calendar.ts";

/** The kinds an item may be; equal to `@ofrecord/schemas` context.ts `contextKinds`. */
export type ContextCandidateKind =
  | "meeting"
  | "mail_thread"
  | "chat_thread"
  | "document"
  | "request";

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
  /** Files the item carries that a person may keep as Documents (a mail's attachments). */
  attachments?: ContextAttachment[];
  /** Every address the item was sent to, lowercase: how an inbox routes it to a Case. */
  addressedTo?: string[];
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
 * tenant whose administrator consented, scoped there to named mailboxes, teams, or chats.
 */
export type ContextAccess = { grant: ContextGrant } | { tenantId: string; mailbox?: string };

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
