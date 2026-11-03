import { sql } from "drizzle-orm";
import { type AnyPgColumn, index, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { cases } from "./cases.ts";
import { archivedAt, createdAt, id, searchVector, timestamptz, updatedAt } from "./columns.ts";
import { documents } from "./documents.ts";
import { drafts } from "./drafts.ts";
import { meetings } from "./meetings.ts";
import { records } from "./objects.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** The lists equal `@ofrecord/schemas`' (page.ts); DECISIONS.md, Values the ADRs rely on, ADR 0016. */
export const pageKinds = ["minutes", "determination", "memo", "analysis"] as const;
export const referenceSourceKinds = [
  "page_revision",
  "comment_version",
  "case_history",
  "draft",
] as const;
export const referenceTargetKinds = [
  "policy_version",
  "document_version",
  "decision",
  "case_requirement",
  "transcript_segment",
  "page_block",
  "record",
  "case",
  "evidence",
  "comment",
  "case_history",
  "context_item",
] as const;

/**
 * A page of working text on a Case (ADR 0016, section 4; docs/data-model.md, The workspace and
 * meetings): its kind, title, and head revision, and the one writer's place, which lapses without a
 * save. Soft data, so no Case lock; read as its Case. Its Document is set at its first Freeze.
 */
export const pages = pgTable(
  "pages",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    kind: text("kind", { enum: pageKinds }).notNull(),
    title: text("title").notNull(),
    /** The Outline of the Case's Process version it started from (slice E), by its id there. */
    outlineId: text("outline_id"),
    /** The Meeting it records, its minutes. */
    meetingId: uuid("meeting_id"),
    headRevisionId: uuid("head_revision_id"),
    writerActorId: uuid("writer_actor_id"),
    writerUntil: timestamptz("writer_until"),
    readyToFreezeAt: timestamptz("ready_to_freeze_at"),
    documentId: uuid("document_id"),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("pages", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.headRevisionId, (): Scoped => pageRevisions),
      c.ref(t.documentId, (): Scoped => documents),
      c.ref(t.meetingId, (): Scoped => meetings),
      c.actor(t.writerActorId, "writer_actor_id"),
      c.oneOf(t.kind, pageKinds),
      c.check("title", sql`length(${t.title}) between 1 and 200`),
      c.check("writer", sql`(${t.writerActorId} is null) = (${t.writerUntil} is null)`),
      c.index(t.caseId),
    ];
  },
);

/**
 * Every revision of a page, append-only (ADR 0016, section 4): the editor's document with every
 * block's id, the revision it was based on, who wrote which part, and the hash chain: `hash` is
 * SHA-256 over the previous hash, the rendered text's hash, and the spans. The Case and Project
 * are copied from the page, so a revision is read as its page is.
 */
export const pageRevisions = pgTable(
  "page_revisions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    caseId: uuid("case_id").notNull(),
    pageId: uuid("page_id").notNull(),
    number: integer("number").notNull(),
    baseRevisionId: uuid("base_revision_id"),
    /** The revision a restore brought back, whose content this one repeats. */
    restoredFromRevisionId: uuid("restored_from_revision_id"),
    content: jsonb("content").notNull(),
    textHash: text("text_hash").notNull(),
    previousHash: text("previous_hash").notNull(),
    hash: text("hash").notNull(),
    /** `[{ block_id, start, end, by, actor_id }]` over each block's rendered text. */
    spans: jsonb("spans").notNull(),
    /** The suggestion a sent Draft made it from. */
    draftId: uuid("draft_id"),
    channel: text("channel").notNull(),
    /** The text of its blocks, for OfRecord's own search (wave 6 fix phase, P5). */
    searchVector: searchVector(sql`jsonb_path_query_array(content, 'strict $.**.text')`),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("page_revisions", t);
    const sha = (col: AnyPgColumn) => sql`${col} ~ '^[0-9a-f]{64}$'`;
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.pageId, (): Scoped => pages),
      c.ref(t.baseRevisionId, (): Scoped => pageRevisions, { name: "base_revision_id" }),
      c.ref(t.restoredFromRevisionId, (): Scoped => pageRevisions, {
        name: "restored_from_revision_id",
      }),
      c.ref(t.draftId, (): Scoped => drafts, { name: "draft_id" }),
      c.unique(t.pageId, t.number),
      c.check("number", sql`${t.number} > 0`),
      c.check("text_hash", sha(t.textHash)),
      c.check("hash", sha(t.hash)),
      c.check("previous_hash", sql`${t.previousHash} = '' or ${sha(t.previousHash)}`),
      c.check("first", sql`(${t.number} = 1) = (${t.previousHash} = '')`),
      index("page_revisions_project_search_idx").using("gin", t.projectId, t.searchVector),
    ];
  },
);

/**
 * A typed link from text to what it cites (ADR 0016, section 2): written in the citing text's
 * transaction, never changed. The source is a page revision, a Comment's version, a history entry
 * (a reason), or a Draft; the target an id and version, and the cited span when it has one, with
 * the quote's hash, equal to the target span's when written. Read as its source; Cited by is the
 * index on the target.
 */
export const textReferences = pgTable(
  "text_references",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    caseId: uuid("case_id"),
    recordId: uuid("record_id"),
    sourceKind: text("source_kind", { enum: referenceSourceKinds }).notNull(),
    sourceId: uuid("source_id").notNull(),
    /** The citing block of a page; null in a Comment or a reason. */
    blockId: text("block_id"),
    /** The citing text's span in its block or body, in characters. */
    sourceStart: integer("source_start").notNull(),
    sourceEnd: integer("source_end").notNull(),
    targetKind: text("target_kind", { enum: referenceTargetKinds }).notNull(),
    targetId: uuid("target_id").notNull(),
    targetVersion: integer("target_version"),
    /** The cited block of a frozen page (`page_block`). */
    targetBlockId: text("target_block_id"),
    targetStart: integer("target_start"),
    targetEnd: integer("target_end"),
    quoteHash: text("quote_hash"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("text_references", t);
    return [
      ...c.scoped(),
      c.ref(t.caseId, (): Scoped => cases),
      c.ref(t.recordId, (): Scoped => records),
      c.oneOf(t.sourceKind, referenceSourceKinds),
      c.oneOf(t.targetKind, referenceTargetKinds),
      c.check("subject", sql`(${t.caseId} is not null) <> (${t.recordId} is not null)`),
      c.check("source_span", sql`${t.sourceStart} >= 0 and ${t.sourceEnd} >= ${t.sourceStart}`),
      c.check(
        "target_span",
        sql`(${t.targetStart} is null) = (${t.targetEnd} is null) and (${t.targetStart} is null or (${t.targetStart} >= 0 and ${t.targetEnd} > ${t.targetStart}))`,
      ),
      c.check("quote", sql`${t.quoteHash} is null or ${t.quoteHash} ~ '^[0-9a-f]{64}$'`),
      c.check("block", sql`(${t.targetKind} = 'page_block') = (${t.targetBlockId} is not null)`),
      c.index(t.targetKind, t.targetId),
      c.index(t.sourceKind, t.sourceId),
      c.index(t.caseId),
    ];
  },
);
