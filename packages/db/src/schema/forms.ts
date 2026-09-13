import { index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, timestamptz, updatedAt } from "./columns.ts";
import {
  actorRef,
  createdBy,
  createdByActorId,
  organizationId,
  orgKey,
  orgRef,
  projectScope,
  type Scoped,
} from "./tenancy.ts";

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
  (t) => [
    orgKey("forms", t),
    createdBy("forms", t),
    projectScope("forms", t),
    orgRef("forms", t, t.currentVersionId, (): Scoped => formVersions, "current_version_id"),
    unique("forms_scope_slug_unique").on(t.organizationId, t.projectId, t.slug).nullsNotDistinct(),
  ],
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
    savedByActorId: uuid("saved_by_actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("form_versions", t),
    createdBy("form_versions", t),
    projectScope("form_versions", t),
    orgRef("form_versions", t, t.formId, (): Scoped => forms, "form_id"),
    actorRef("form_versions", t, t.savedByActorId, "saved_by_actor_id"),
    unique("form_versions_form_id_version_number_unique").on(t.formId, t.versionNumber),
  ],
);

export const formResponses = pgTable(
  "form_responses",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    formVersionId: uuid("form_version_id").notNull(),
    values: jsonb("values").$type<Record<string, unknown>>().notNull(),
    submittedByActorId: uuid("submitted_by_actor_id").notNull(),
    channel: text("channel").notNull(),
    submittedAt: timestamptz("submitted_at").notNull().defaultNow(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("form_responses", t),
    createdBy("form_responses", t),
    projectScope("form_responses", t),
    orgRef("form_responses", t, t.formVersionId, (): Scoped => formVersions, "form_version_id"),
    actorRef("form_responses", t, t.submittedByActorId, "submitted_by_actor_id"),
    index("form_responses_form_version_id_idx").on(t.formVersionId),
  ],
);
