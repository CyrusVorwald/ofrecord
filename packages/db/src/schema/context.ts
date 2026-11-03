import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { createdAt, id, searchVector, timestamptz, updatedAt } from "./columns.ts";
import { records } from "./objects.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (context.ts). */
export const contextSources = [
  "teams",
  "outlook",
  "slack",
  "sharepoint",
  "onedrive",
  "google_drive",
  "box",
  "docusign",
  "servicenow",
  "upload",
  "ofrecord",
  "local",
] as const;
export const contextKinds = [
  "meeting",
  "mail_thread",
  "chat_thread",
  "document",
  "request",
] as const;
export const contextLinkModes = ["person", "rule", "suggestion"] as const;
export const contextVisibilities = ["case", "title_only"] as const;

/**
 * Something from an app people already use that bears on a Case and has no OfRecord row of its own:
 * a mail thread, a chat thread, a request (ADR 0014, section 7; docs/data-model.md, Context). One
 * per Project and app's own id; a refresh changes its words, never what it is. Written only by the
 * service's `recordContext`, whose id is derived from that key, so a second person's link finds it
 * without reading it. Read by its linker and by those who read a Case it is linked to (policies.ts);
 * under `title_only`, its excerpt and text are its linker's alone. A Meeting and Evidence are read
 * in the same shape through the view `case_context`.
 */
export const contextItems = pgTable(
  "context_items",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    source: text("source", { enum: contextSources }).notNull(),
    kind: text("kind", { enum: contextKinds }).notNull(),
    externalId: text("external_id").notNull(),
    url: text("url"),
    title: text("title").notNull(),
    excerpt: text("excerpt"),
    body: text("body"),
    /** The SHA-256 of the title and text as last read, so a refresh writes only a change. */
    contentHash: text("content_hash").notNull(),
    authorActorId: uuid("author_actor_id"),
    authorName: text("author_name").notNull(),
    authorAddress: text("author_address"),
    authorPartyId: uuid("author_party_id"),
    occurredAt: timestamptz("occurred_at").notNull(),
    /** Written outside the Organization: the assistant and Agents treat it as outside text. */
    outside: boolean("outside").notNull(),
    visibility: text("visibility", { enum: contextVisibilities }).notNull().default("case"),
    /** The adapter that read it, and the account it read with, opaque. */
    connector: text("connector").notNull(),
    sourceAccount: text("source_account"),
    fetchedAt: timestamptz("fetched_at").notNull(),
    /** When its app answered that it is gone; it stays, as what the Case saw. */
    goneAt: timestamptz("gone_at"),
    /** Its title and words, for OfRecord's own search (wave 6 fix phase, P5). */
    searchVector: searchVector(sql`title || ' ' || coalesce(body, '')`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("context_items", t);
    return [
      ...c.scoped(),
      c.sha256(t.contentHash),
      c.actor(t.authorActorId, "author_actor_id"),
      c.ref(t.authorPartyId, (): Scoped => records, { name: "author_party_id" }),
      c.oneOf(t.source, contextSources),
      c.oneOf(t.kind, contextKinds),
      c.oneOf(t.visibility, contextVisibilities),
      c.check("external_id_length", sql`length(${t.externalId}) between 1 and 500`),
      c.check(
        "url",
        sql`${t.url} is null or (${t.url} like 'https://%' and length(${t.url}) <= 2000)`,
      ),
      c.check("title_length", sql`length(${t.title}) between 1 and 300`),
      c.check("excerpt_length", sql`${t.excerpt} is null or length(${t.excerpt}) <= 280`),
      c.check("body_length", sql`${t.body} is null or length(${t.body}) <= 100000`),
      c.check("author_name_length", sql`length(${t.authorName}) between 1 and 200`),
      c.unique(t.projectId, t.source, t.externalId),
      index("context_items_project_search_idx").using("gin", t.projectId, t.searchVector),
    ];
  },
);

/**
 * One context item's tie to one Case, and how it was made: by a person, by a rule, or suggested.
 * Unlinking or dismissing keeps the row, with who and when; a person linking again revives it.
 * Read Project-wide, as `meeting_cases` is; written only on a Case the session reads.
 */
export const contextLinks = pgTable(
  "context_links",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    contextItemId: uuid("context_item_id").notNull(),
    caseId: uuid("case_id").notNull(),
    linkedBy: text("linked_by", { enum: contextLinkModes }).notNull(),
    /** The rule that linked or suggested it, in words. */
    rule: text("rule"),
    linkedByActorId: uuid("linked_by_actor_id").notNull(),
    linkedAt: timestamptz("linked_at").notNull(),
    /** A suggestion a person linked. */
    confirmedAt: timestamptz("confirmed_at"),
    unlinkedAt: timestamptz("unlinked_at"),
    unlinkedByActorId: uuid("unlinked_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("context_links", t);
    return [
      ...c.scoped(),
      c.ref(t.contextItemId, (): Scoped => contextItems),
      c.ref(t.caseId, (): Scoped => cases),
      c.actor(t.linkedByActorId, "linked_by_actor_id"),
      c.actor(t.unlinkedByActorId, "unlinked_by_actor_id"),
      c.oneOf(t.linkedBy, contextLinkModes),
      c.check("rule", sql`(${t.linkedBy} = 'person') or ${t.rule} is not null`),
      c.check("rule_length", sql`${t.rule} is null or length(${t.rule}) between 1 and 200`),
      c.check("unlinked", sql`(${t.unlinkedAt} is null) = (${t.unlinkedByActorId} is null)`),
      c.unique(t.contextItemId, t.caseId),
      c.index(t.caseId),
    ];
  },
);
