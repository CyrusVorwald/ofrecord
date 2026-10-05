import { integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { archivedAt, createdAt, id, updatedAt } from "./columns.ts";
import { objects } from "./objects.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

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
  (t) => {
    const c = constraints("processes", t);
    return [
      ...c.scoped(),
      c.ref(t.objectId, (): Scoped => objects),
      c.ref(t.currentVersionId, (): Scoped => processVersions),
      c.unique(t.projectId, t.slug),
    ];
  },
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
    /** Each part of the definition in the engine's sentence, by id, rendered as it was saved. */
    sentences: jsonb("sentences").$type<Record<string, unknown>>().notNull(),
    /** What it changed from the version it replaced, a sentence each, rendered as it was saved. */
    changes: jsonb("changes").$type<string[]>().notNull(),
    /** `{ kind, text?, file_id? }`: how the definition was authored; null from the editor. */
    source: jsonb("source").$type<Record<string, unknown>>(),
    savedByActorId: uuid("saved_by_actor_id").notNull(),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("process_versions", t);
    return [
      ...c.scoped(),
      c.ref(t.processId, (): Scoped => processes),
      c.actor(t.savedByActorId),
      c.unique(t.processId, t.versionNumber),
      c.index(t.processId),
    ];
  },
);
