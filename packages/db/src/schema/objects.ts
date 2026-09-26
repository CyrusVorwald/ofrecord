import { boolean, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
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
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("records", t);
    return [...c.scoped(), c.ref(t.objectId, (): Scoped => objects), c.index(t.objectId)];
  },
);
