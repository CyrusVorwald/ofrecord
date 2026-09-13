import { index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, updatedAt } from "./columns.ts";
import { objects } from "./objects.ts";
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

export const processes = pgTable(
  "processes",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    /** The Object whose Records the Process's Cases are about; its Attributes are the Case's facts. */
    objectId: uuid("object_id").notNull(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    currentVersionId: uuid("current_version_id"),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("processes", t),
    createdBy("processes", t),
    projectScope("processes", t),
    orgRef("processes", t, t.objectId, (): Scoped => objects, "object_id"),
    orgRef("processes", t, t.currentVersionId, (): Scoped => processVersions, "current_version_id"),
    unique("processes_project_id_slug_unique").on(t.projectId, t.slug),
  ],
);

export const processVersions = pgTable(
  "process_versions",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    processId: uuid("process_id").notNull(),
    versionNumber: integer("version_number").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    definitionSchemaVersion: integer("definition_schema_version").notNull(),
    verificationReport: jsonb("verification_report").$type<Record<string, unknown>>().notNull(),
    /** `{ kind, text?, file_id? }`: how the definition was authored; null from the editor. */
    source: jsonb("source").$type<Record<string, unknown>>(),
    savedByActorId: uuid("saved_by_actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => [
    orgKey("process_versions", t),
    createdBy("process_versions", t),
    projectScope("process_versions", t),
    orgRef("process_versions", t, t.processId, (): Scoped => processes, "process_id"),
    actorRef("process_versions", t, t.savedByActorId, "saved_by_actor_id"),
    unique("process_versions_process_id_version_number_unique").on(t.processId, t.versionNumber),
    index("process_versions_process_id_idx").on(t.processId),
  ],
);
