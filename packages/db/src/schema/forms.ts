import { sql } from "drizzle-orm";
import { foreignKey, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamptz, versionedHeader } from "./columns.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

export const forms = pgTable(
  "forms",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id"),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    ...versionedHeader(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("forms", t);
    return [
      ...c.scoped(),
      c.ref(t.currentVersionId, (): Scoped => formVersions),
      c.actor(t.archivedByActorId, "archived_by"),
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
    /** What it changed from the version it replaced, a sentence each, rendered as it was saved (wave 7, AU-10). */
    changes: jsonb("changes").$type<string[]>().notNull().default([]),
    /** Why its author made it, as they wrote it at publish (wave 7, AU-13); null when they said nothing. */
    reason: text("reason"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("form_versions", t);
    return [
      ...c.scoped(),
      c.check("reason", sql`${t.reason} is null or length(${t.reason}) between 1 and 500`),
      c.ref(t.formId, (): Scoped => forms),
      // A version is restored only from another of the same form (wave 7, AU-3).
      c.unique(t.formId, t.id),
      foreignKey({
        name: "form_versions_restored_from_fk",
        columns: [t.formId, t.restoredFromVersionId],
        foreignColumns: [t.formId, t.id],
      }),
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
    /**
     * Where a value came from when not typed (wave 7): by field slug, the Check run whose reading of
     * a document the person accepted ("The quote says 1,050.00 USD · Use").
     */
    valueSources:
      jsonb("value_sources").$type<
        Record<
          string,
          { check_run_id: string; check_id: string; sha256: string | null; document: string }
        >
      >(),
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
