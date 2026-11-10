import { sql } from "drizzle-orm";
import { boolean, date, integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, emptyUuidArray, id, timestamptz, updatedAt } from "./columns.ts";
import { files } from "./documents.ts";
import { meetings } from "./meetings.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/**
 * Retention and legal holds (wave 6, slice F; ADR 0018, section 8). The lists equal
 * `@ofrecord/schemas`' (records.ts).
 */
export const legalHoldKinds = ["litigation", "records_request"] as const;
export const retentionClasses = [
  "case_file",
  "intermediary_transcript",
  "personal_notes",
  "brief",
  "page_revision",
  "context_item",
  "lead",
] as const;
export const disposalKinds = ["transcript_segments", "personal_notes"] as const;
export const heldMaterialKinds = [
  "transcript_segment",
  "personal_notes",
  "unsent_text",
  "context_item",
  "page_revision",
  "held_copy",
] as const;

/**
 * A legal hold: placed by a records officer (`org.records.manage`), the creator, over Cases,
 * Meetings, custodians (the people whose material it covers), or the whole Organization, and the
 * dates of the material, either open. Released by whom and when together; it protects for 30 days
 * more unless a records officer ends that protection early, and a released hold may be reactivated.
 * The scope is fixed once placed: a wider hold is another hold.
 */
export const legalHolds = pgTable(
  "legal_holds",
  {
    id: id(),
    organizationId: organizationId(),
    name: text("name").notNull(),
    kind: text("kind", { enum: legalHoldKinds }).notNull(),
    reason: text("reason").notNull(),
    caseIds: uuid("case_ids").array().notNull().default(emptyUuidArray),
    meetingIds: uuid("meeting_ids").array().notNull().default(emptyUuidArray),
    custodianActorIds: uuid("custodian_actor_ids").array().notNull().default(emptyUuidArray),
    /** Every Case, Meeting, and person of the Organization, private notes included. */
    wholeOrganization: boolean("whole_organization").notNull().default(false),
    /**
     * Words the material must hold, a standing query as Purview's and Vault's query holds: judged
     * against each item when it would be deleted or changed (`hold_ids_covering`), so what is
     * written later is covered too; within the named scope, or the whole Organization with none.
     */
    searchTerms: text("search_terms"),
    startsOn: date("starts_on", { mode: "string" }),
    endsOn: date("ends_on", { mode: "string" }),
    releasedAt: timestamptz("released_at"),
    releasedByActorId: uuid("released_by_actor_id"),
    /** When a records officer ended the 30 days of protection after release, and who. */
    protectionEndedAt: timestamptz("protection_ended_at"),
    protectionEndedByActorId: uuid("protection_ended_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("legal_holds", t);
    return [
      ...c.scoped(),
      c.actor(t.releasedByActorId, "released_by_actor_id"),
      c.actor(t.protectionEndedByActorId, "protection_ended_by_actor_id"),
      c.oneOf(t.kind, legalHoldKinds),
      c.check("name_length", sql`length(${t.name}) between 1 and 200`),
      c.check("reason_length", sql`length(${t.reason}) between 1 and 10000`),
      c.check(
        "search_terms_length",
        sql`${t.searchTerms} is null or length(${t.searchTerms}) between 1 and 500`,
      ),
      c.check(
        "scope",
        sql`case when ${t.wholeOrganization} then cardinality(${t.caseIds}) + cardinality(${t.meetingIds}) + cardinality(${t.custodianActorIds}) = 0 when ${t.searchTerms} is not null then cardinality(${t.caseIds}) + cardinality(${t.meetingIds}) + cardinality(${t.custodianActorIds}) between 0 and 300 else cardinality(${t.caseIds}) + cardinality(${t.meetingIds}) + cardinality(${t.custodianActorIds}) between 1 and 300 end`,
      ),
      c.check(
        "dates",
        sql`${t.startsOn} is null or ${t.endsOn} is null or ${t.endsOn} >= ${t.startsOn}`,
      ),
      c.check("released", sql`(${t.releasedAt} is null) = (${t.releasedByActorId} is null)`),
      c.check(
        "protection_ended",
        sql`(${t.protectionEndedAt} is null) = (${t.protectionEndedByActorId} is null) and (${t.protectionEndedAt} is null or ${t.releasedAt} is not null)`,
      ),
    ];
  },
);

const legalHoldsTable = (): Scoped => legalHolds;

/**
 * One export of what a hold covers, written by the owner's function before any of it is read:
 * every item's kind, id, and SHA-256 (`items`), and how many of each kind. `file_id`, the ZIP, is
 * set once after. Append-only but for that.
 */
export const holdExports = pgTable(
  "hold_exports",
  {
    id: id(),
    organizationId: organizationId(),
    legalHoldId: uuid("legal_hold_id").notNull(),
    items: jsonb("items").notNull(),
    counts: jsonb("counts").notNull(),
    fileId: uuid("file_id"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("hold_exports", t);
    return [
      ...c.scoped(),
      c.ref(t.legalHoldId, legalHoldsTable),
      c.ref(t.fileId, (): Scoped => files),
      c.check("items", sql`jsonb_typeof(${t.items}) = 'array'`),
      c.index(t.legalHoldId),
    ];
  },
);

/**
 * What the disposal job removed and why: the kind, the Meeting, the retention class and the
 * schedule it cites, and each removed item's id and SHA-256, never its words. Append-only; written
 * by the owner's disposal function alone.
 */
export const disposals = pgTable(
  "disposals",
  {
    id: id(),
    organizationId: organizationId(),
    subjectKind: text("subject_kind", { enum: disposalKinds }).notNull(),
    meetingId: uuid("meeting_id").notNull(),
    retentionClass: text("retention_class", { enum: retentionClasses }).notNull(),
    citation: text("citation").notNull(),
    count: integer("count").notNull(),
    subjectIds: uuid("subject_ids").array().notNull(),
    hashes: text("hashes").array().notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("disposals", t);
    return [
      ...c.scoped(),
      c.ref(t.meetingId, (): Scoped => meetings),
      c.oneOf(t.subjectKind, disposalKinds),
      c.oneOf(t.retentionClass, retentionClasses),
      c.check("citation_length", sql`length(${t.citation}) between 1 and 200`),
      c.check(
        "count",
        sql`${t.count} = cardinality(${t.subjectIds}) and ${t.count} = cardinality(${t.hashes}) and ${t.count} > 0`,
      ),
      c.index(t.meetingId),
    ];
  },
);

/**
 * Earlier words a hold kept when their writer or their app changed them: Your notes, unsent words,
 * and a context item's body, with the holds that covered them. Read by no one but the owner's
 * export function, so private words stay unread. Append-only.
 */
export const heldCopies = pgTable(
  "held_copies",
  {
    id: id(),
    organizationId: organizationId(),
    subjectKind: text("subject_kind", { enum: heldMaterialKinds }).notNull(),
    subjectId: uuid("subject_id").notNull(),
    legalHoldIds: uuid("legal_hold_ids").array().notNull(),
    content: jsonb("content").notNull(),
    contentHash: text("content_hash").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("held_copies", t);
    return [
      ...c.scoped(),
      c.sha256(t.contentHash),
      c.oneOf(t.subjectKind, heldMaterialKinds),
      c.check("holds", sql`cardinality(${t.legalHoldIds}) > 0`),
      c.index(t.subjectKind, t.subjectId),
    ];
  },
);
