import { integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, timestamptz, updatedAt } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const forms = pgTable(
  "forms",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    currentVersionId: uuid("current_version_id"),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("forms", t);
    return [
      ...c.scoped(),
      c.ref(t.currentVersionId, (): Scoped => formVersions),
      unique("forms_scope_slug_unique")
        .on(t.organizationId, t.projectId, t.slug)
        .nullsNotDistinct(),
    ];
  },
);

export const formVersions = pgTable(
  "form_versions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    formId: uuid("form_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    schema: jsonb("schema").$type<Record<string, unknown>>().notNull(),
    schemaVersion: integer("schema_version").notNull(),
    /** The earlier version this one was restored from, which it copies (wave 7, AU-3); null otherwise. */
    restoredFromVersionId: uuid("restored_from_version_id"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("form_versions", t);
    return [
      ...c.scoped(),
      c.ref(t.formId, (): Scoped => forms),
      c.ref(t.restoredFromVersionId, (): Scoped => formVersions),
      c.unique(t.formId, t.versionNumber),
    ];
  },
);

export const formResponses = pgTable(
  "form_responses",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    formVersionId: uuid("form_version_id").notNull(),
    values: jsonb("values").$type<Record<string, unknown>>().notNull(),
    channel: text("channel").notNull(),
    submittedAt: timestamptz("submitted_at").notNull().defaultNow(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("form_responses", t);
    return [
      ...c.scoped(),
      c.ref(t.formVersionId, (): Scoped => formVersions),
      c.index(t.formVersionId),
    ];
  },
);
