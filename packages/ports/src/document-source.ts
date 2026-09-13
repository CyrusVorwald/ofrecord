/**
 * Where a Version's bytes come from outside an upload (docs/documents.md, Sources). The port lists
 * items an account may see, reports an item's current version, and fetches one exact version.
 * Subscriptions and write-back arrive with the Graph adapter in Phase 2.
 */
export interface SourceItem {
  id: string;
  name: string;
  kind: "file" | "folder";
  /** The provider's version or etag; present for files. */
  version?: string;
  contentType?: string;
  sizeBytes?: number;
  modifiedAt?: Date;
}

export interface SourceListing {
  items: SourceItem[];
  nextCursor?: string;
}

export interface SourceFetch {
  body: ReadableStream<Uint8Array>;
  name: string;
  contentType: string;
  sizeBytes: number;
  version: string;
  /** The account that fetched it, stored in `document_versions.source_account`. */
  account: string;
}

export interface DocumentSourcePort {
  /** Stored in `document_versions.source`. */
  readonly provider: string;
  list(input: {
    account: string;
    parentId?: string;
    cursor?: string;
    limit?: number;
  }): Promise<SourceListing>;
  /** The item's current version, or null when it is gone. Polled where a provider sends no notifications. */
  head(input: { account: string; itemId: string }): Promise<{ version: string } | null>;
  /** Refuses with `not_found`, `version_changed` when the item no longer has that version, or `invalid_item`. */
  fetch(input: { account: string; itemId: string; version: string }): Promise<SourceFetch>;
}
