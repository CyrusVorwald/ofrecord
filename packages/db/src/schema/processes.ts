import { sql } from "drizzle-orm";
import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt, versionedHeader } from "./columns.ts";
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
    ...versionedHeader(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("processes", t);
    return [
      ...c.scoped(),
      c.ref(t.objectId, (): Scoped => objects),
      c.ref(t.currentVersionId, (): Scoped => processVersions),
      c.actor(t.archivedByActorId, "archived_by"),
      c.unique(t.projectId, t.slug),
      // What uses an Object's Attributes reads its Processes in every Project (wave 7, OR-10).
      index("processes_object_id_idx").on(t.objectId),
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
    /** The earlier version this one was restored from, which it copies (wave 7, AU-3); null otherwise. */
    restoredFromVersionId: uuid("restored_from_version_id"),
    /** Why its author made it, as they wrote it at publish (wave 7, AU-13); null when they said nothing. */
    reason: text("reason"),
    createdAt: createdAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("process_versions", t);
    return [
      ...c.scoped(),
      c.check("reason", sql`${t.reason} is null or length(${t.reason}) between 1 and 500`),
      c.ref(t.processId, (): Scoped => processes),
      // A version is restored only from another of the same processe (wave 7, AU-3).
      c.unique(t.processId, t.id),
      foreignKey({
        name: "process_versions_restored_from_fk",
        columns: [t.processId, t.restoredFromVersionId],
        foreignColumns: [t.processId, t.id],
      }),
      c.unique(t.processId, t.versionNumber),
    ];
  },
);

/**
 * A Project's single audit watch (docs/public-records-plan.md, The setting and the watch): at most
 * one per Project, naming the Audit year Process whose Records the System keeps from the FAC and
 * whether it starts each subrecipient's next Audit year. Deleting the row turns the watch off.
 */
export const projectAuditWatches = pgTable(
  "project_audit_watches",
  {
    id: id(),
    organizationId: organizationId(),
    projectId: uuid("project_id").notNull(),
    processId: uuid("process_id").notNull(),
    startsCases: boolean("starts_cases").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("project_audit_watches", t);
    return [...c.scoped(), c.ref(t.processId, (): Scoped => processes), c.unique(t.projectId)];
  },
);
