import { sql } from "drizzle-orm";
import { boolean, foreignKey, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, emptyObject, id, timestamptz, updatedAt } from "./columns.ts";
import { objects } from "./objects.ts";
import { processes } from "./processes.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const attributeOwnerKinds = ["object", "process"] as const;
export const attributeTypes = [
  "text",
  "number",
  "currency",
  "date",
  "timestamp",
  "checkbox",
  "select",
  "multi_select",
  "rating",
  "email",
  "phone",
  "location",
  "record_reference",
  "actor_reference",
] as const;

export const attributes = pgTable(
  "attributes",
  {
    id: id(),
    organizationId: organizationId(),
    /** Copied from the owner: null for Organization-level Objects. */
    projectId: uuid("project_id"),
    ownerKind: text("owner_kind", { enum: attributeOwnerKinds }).notNull(),
    objectId: uuid("object_id"),
    processId: uuid("process_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    type: text("type", { enum: attributeTypes }).notNull(),
    isRequired: boolean("is_required").notNull().default(false),
    isUnique: boolean("is_unique").notNull().default(false),
    isMultiValue: boolean("is_multi_value").notNull().default(false),
    isBuiltin: boolean("is_builtin").notNull().default(false),
    defaultValue: jsonb("default_value"),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default(emptyObject),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("attributes", t);
    return [
      ...c.scoped(),
      c.ref(t.objectId, (): Scoped => objects),
      c.ref(t.processId, (): Scoped => processes),
      c.oneOf(t.ownerKind, attributeOwnerKinds),
      c.oneOf(t.type, attributeTypes),
      c.check(
        "owner",
        sql`(${t.ownerKind} = 'object' and ${t.objectId} is not null and ${t.processId} is null) or (${t.ownerKind} = 'process' and ${t.processId} is not null and ${t.objectId} is null)`,
      ),
      c.uniqueIndex(t.objectId, t.slug).where(sql`${t.objectId} is not null`),
      c.uniqueIndex(t.processId, t.slug).where(sql`${t.processId} is not null`),
      // The key an Object's naming names one of its own Attributes by (db D-4).
      c.unique(t.objectId, t.id),
    ];
  },
);

/**
 * Which Attribute named an Object's Records, and when (wave 7): one row per choice, from when it
 * held until the next, so a read as of an instant and an Audit package regenerated for it name a
 * Record as it was named then. `attribute_id` null is the rule (the first text or record Attribute
 * holding a value). The one row in force, `active_until` null, is the choice now; `active_until` is
 * set once, when the next choice opens (db D-4).
 */
export const objectNamings = pgTable(
  "object_namings",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null for an Organization-level Object, as its own `project_id`. */
    projectId: uuid("project_id"),
    objectId: uuid("object_id").notNull(),
    attributeId: uuid("attribute_id"),
    activeFrom: timestamptz("active_from").notNull(),
    activeUntil: timestamptz("active_until"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("object_namings", t);
    return [
      ...c.scoped(),
      c.ref(t.objectId, (): Scoped => objects),
      // One of the Object's own Attributes (db D-4), and so of its Organization.
      foreignKey({
        name: "object_namings_object_attribute_fk",
        columns: [t.objectId, t.attributeId],
        foreignColumns: [attributes.objectId, attributes.id],
      }),
      c.check("interval", sql`${t.activeUntil} is null or ${t.activeUntil} >= ${t.activeFrom}`),
      c.index(t.objectId, t.activeFrom),
      uniqueIndex("object_namings_open_unique").on(t.objectId).where(sql`${t.activeUntil} is null`),
    ];
  },
);

/**
 * Each time an Attribute was archived, from when until it was restored (null while it stays
 * archived; final review M1): a read as of an instant asks whether the Attribute was archived then,
 * so a restore never rewrites what an earlier instant reads. `attributes.archived_at` is the period
 * in force, for reads of now.
 */
export const attributeArchivePeriods = pgTable(
  "attribute_archive_periods",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null for an Organization-level Object's Attribute, as its own `project_id`. */
    projectId: uuid("project_id"),
    attributeId: uuid("attribute_id").notNull(),
    archivedFrom: timestamptz("archived_from").notNull(),
    archivedUntil: timestamptz("archived_until"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("attribute_archive_periods", t);
    return [
      ...c.scoped(),
      c.ref(t.attributeId, (): Scoped => attributes),
      c.check(
        "interval",
        sql`${t.archivedUntil} is null or ${t.archivedUntil} >= ${t.archivedFrom}`,
      ),
      c.index(t.attributeId, t.archivedFrom),
      // One open period an Attribute at most: a backstop under archive's own guard (re-check).
      c.uniqueIndex(t.attributeId).where(sql`${t.archivedUntil} is null`),
    ];
  },
);
