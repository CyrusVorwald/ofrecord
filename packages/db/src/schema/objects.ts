import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const objects = pgTable(
  "objects",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null means Organization-level. */
    projectId: uuid("project_id"),
    name: text("name").notNull(),
    pluralName: text("plural_name").notNull(),
    slug: text("slug").notNull(),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    /**
     * The Attribute whose value names each Record (wave 7, Attio's record label), a text or record
     * Attribute of this Object; null keeps the rule, its first such Attribute that holds a value.
     * No foreign key: attributes reference objects, and the service checks it on write.
     */
    titleAttributeId: uuid("title_attribute_id"),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("objects", t);
    return [
      ...c.scoped(),
      unique("objects_scope_slug_unique")
        .on(t.organizationId, t.projectId, t.slug)
        .nullsNotDistinct(),
    ];
  },
);

export const records = pgTable(
  "records",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null for Records of Organization-level Objects. */
    projectId: uuid("project_id"),
    objectId: uuid("object_id").notNull(),
    /**
     * The import that made the Record, if one did (wave 7, eow-c C10): the only Records an import's
     * Undo may archive, which the archive guard reads by key. Written once, at insert.
     */
    importId: uuid("import_id"),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("records", t);
    return [
      ...c.scoped(),
      c.ref(t.objectId, (): Scoped => objects),
      // An object's records in id order, as `list-records` pages them.
      c.index(t.objectId, t.id),
      // An object's records last changed first, as the records list opens (wave 7, records-lists 5.5).
      c.index(t.objectId, t.updatedAt, t.id),
      // The Records an import made, which its Undo archives (wave 7, eow-c C10).
      index("records_import_id_idx").on(t.importId).where(sql`${t.importId} is not null`),
    ];
  },
);

/**
 * An External Participant (2): a person at a Party, invited by email, whose Actor of kind
 * `external_participant` carries the display name, as a Member's does. Inserted once and never
 * changed; inviting the address again enables the Actor and disabling sets `actors.disabled_at`. A
 * trigger (`external_participants_guard_insert`) refuses any other kind of Actor and any Record but one of the Organization's
 * built-in Party Object.
 */
export const externalParticipants = pgTable(
  "external_participants",
  {
    id: id(),
    organizationId: organizationId(),
    actorId: uuid("actor_id").notNull(),
    email: text("email").notNull(),
    partyRecordId: uuid("party_record_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("external_participants", t);
    return [
      ...c.scoped(),
      c.actor(t.actorId),
      c.ref(t.partyRecordId, (): Scoped => records, { name: "party_record_id" }),
      c.unique(t.actorId),
      uniqueIndex("external_participants_organization_id_email_unique").on(
        t.organizationId,
        sql`lower(${t.email})`,
      ),
      c.index(t.partyRecordId),
    ];
  },
);
