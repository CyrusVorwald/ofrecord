import { sql } from "drizzle-orm";
import { boolean, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, emptyObject, id, updatedAt } from "./columns.ts";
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
    ];
  },
);
