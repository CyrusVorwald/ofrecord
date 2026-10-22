import type { ContextCandidate, ContextCandidateKind, ContextFile } from "./context-source.ts";
import type { DelegatedSignIn, RefreshGrant } from "./delegated.ts";

/**
 * Federated search over the apps people already use (ADR 0014, section 7): a query runs as the
 * person, with their own delegated grant, so each app's own permissions decide what they find, and
 * OfRecord indexes nothing outside itself. What it answers are leads, never Evidence: kept only for
 * the request, until a person attaches one, when `read` reads it again as them and the service's one
 * writer records it. Microsoft Graph's search is the first adapter; Google Drive, Box, Slack, and an
 * enterprise search such as Glean slot in as more providers, each covering its own apps.
 */
export interface ContextLead {
  /** The app it is in, one of `@ofrecord/schemas` context.ts `contextSources`. */
  source: string;
  kind: ContextCandidateKind;
  /** The provider's own reference, which `read` takes again to attach it: 1 to 1,000 characters. */
  ref: string;
  /** The link back to it in its app, https only; null when it has none. */
  url: string | null;
  title: string;
  /** The words around the match, as the app gives them, plain text; at most 500 characters. */
  excerpt: string | null;
  author: { name: string; address: string | null };
  occurredAt: Date;
}

/** An app the provider could not search for the person this time, and why: not allowed, or it failed. */
export interface ContextSearchGap {
  source: string;
  reason: "not_allowed" | "failed";
}

interface ContextSearchResult {
  leads: ContextLead[];
  /** The apps it searched. */
  searched: string[];
  /** The apps it covers but could not search this time. */
  gaps: ContextSearchGap[];
}

export interface ContextSearchPort {
  /** The provider, such as `microsoft`; its sign-in's provider. */
  readonly provider: string;
  /** The apps it searches, in `contextSources` words: `outlook`, `teams`, `sharepoint`, `onedrive`. */
  readonly covers: readonly string[];
  /** How the person connects: every search and read is theirs. */
  readonly signIn: DelegatedSignIn;
  /**
   * Leads for a query, newest first within each app, at most `limit` in all. `sources` narrows the
   * apps, as covered. Refuses `access_revoked` when the grant ended, `rate_limited`, `timeout`, and
   * `provider_error`; an app the grant may not search is a gap, not a refusal.
   */
  search(input: {
    grant: RefreshGrant;
    query: string;
    sources?: readonly string[];
    limit: number;
  }): Promise<ContextSearchResult>;
  /**
   * A lead read again, as the person, to attach it: the item as it is now, keyed as a pasted link
   * of it is, so attaching both is one item; null when it is gone or no longer theirs to read.
   */
  read(input: {
    grant: RefreshGrant;
    ref: string;
  }): Promise<(ContextCandidate & { source: string }) | null>;
  /** A document lead's bytes, to keep as a Document. Refuses `not_found` once it is gone. */
  file?(input: { grant: RefreshGrant; ref: string }): Promise<ContextFile>;
}

/** The most leads one search answers. */
export const CONTEXT_SEARCH_LIMIT = 25;
