import { sql } from "drizzle-orm";
import { integer, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, emptyObject, id, timestamptz, updatedAt } from "./columns.ts";
import { objects } from "./objects.ts";
import { constraints, createdByActorId, organizationId, type Scoped } from "./tenancy.ts";

/** What an import fills (wave 7, OR-7): an Object's Records now; Cases when `import-tracker` comes. */
export const importTargets = ["records"] as const;
/** Mapped and planned; applied, and open to an Undo until `undo_until`; or undone within it. */
export const importStatuses = ["draft", "applied", "undone"] as const;
/** What a row whose name matches a record already there does (records-lists RL-5c). */
export const importOnMatch = ["skip", "update", "create"] as const;

/**
 * One import of a spreadsheet (wave 7, OR-7; docs/data-model.md, Imports): the file's columns and
 * rows as read, the mapping of each column to an Attribute, and, once applied, what became of each
 * row and who applied it. Records are soft data, so an applied import may be undone as one batch
 * until `undo_until`; its events and its cases' re-evaluation wait for that instant
 * (`settled_at`), so nothing leaves the Organization while an Undo may still come.
 */
export const importJobs = pgTable(
  "import_jobs",
  {
    id: id(),
    organizationId: organizationId(),
    /** Null for an Organization-level Object. */
    projectId: uuid("project_id"),
    target: text("target", { enum: importTargets }).notNull(),
    objectId: uuid("object_id").notNull(),
    fileName: text("file_name").notNull(),
    /** The header row's names, in the file's order. */
    columns: jsonb("columns").notNull(),
    /**
     * Every row after the header, each an array of its cells as text; emptied once a draft is
     * abandoned or an applied import can no longer be undone, as the records keep the values.
     */
    rows: jsonb("rows").notNull(),
    /** Each row's number in the spreadsheet, the header being 1, blank rows counted (N1). */
    lineNumbers: jsonb("line_numbers").notNull().default(sql`'[]'::jsonb`),
    rowCount: integer("row_count").notNull(),
    /** Each column's Attribute key, or null for a column not imported, in the file's order. */
    mapping: jsonb("mapping").notNull(),
    /**
     * What a person chose for a column's value in the review: `{ [column]: { [raw cell]: { value }
     * | { skip: true } } }`, which every row holding that cell takes.
     */
    overrides: jsonb("overrides").notNull().default(emptyObject),
    /**
     * While no unique Attribute is mapped, what a row does whose name matches a Record already
     * there: skipped (the default), made to update that Record, or created anyway.
     */
    onMatch: text("on_match", { enum: importOnMatch }).notNull().default("skip"),
    /**
     * Counts every change to the mapping, `on_match` and the review, so an apply proves it applies
     * the plan its importer saw (records-lists review B2).
     */
    planVersion: integer("plan_version").notNull().default(0),
    /** Each column's Attribute as its header named it when the file was read (review N4). */
    autoMapping: jsonb("auto_mapping").notNull().default(sql`'[]'::jsonb`),
    /** Once applied, each row's outcome and its Record, and what each updated Record held before. */
    outcome: jsonb("outcome").notNull().default(emptyObject),
    status: text("status", { enum: importStatuses }).notNull().default("draft"),
    appliedByActorId: uuid("applied_by_actor_id"),
    appliedAt: timestamptz("applied_at"),
    undoUntil: timestamptz("undo_until"),
    undoneByActorId: uuid("undone_by_actor_id"),
    undoneAt: timestamptz("undone_at"),
    /**
     * An import larger than applies at once, its importer having pressed Import: applied in the
     * background as one transaction, and refused other changes meanwhile (records-lists R2-S4).
     */
    applyingAt: timestamptz("applying_at"),
    /** Why its background apply did not happen, in plain words, for its importer. */
    applyError: text("apply_error"),
    /**
     * An applied import too large to undo while the person waits, being undone in the background as
     * one transaction (wave 7, eow-c C10), as `applying_at` holds an apply.
     */
    undoingAt: timestamptz("undoing_at"),
    /** Why its background Undo did not happen, in plain words. */
    undoError: text("undo_error"),
    /** A draft set aside by its importer, restorable, deleted by the worker a day after (owner). */
    discardedAt: timestamptz("discarded_at"),
    discardedByActorId: uuid("discarded_by_actor_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdByActorId: createdByActorId(),
  },
  (t) => {
    const c = constraints("import_jobs", t);
    return [
      ...c.scoped(),
      c.ref(t.objectId, (): Scoped => objects),
      c.actor(t.appliedByActorId, "applied_by_actor_id"),
      c.actor(t.undoneByActorId, "undone_by_actor_id"),
      c.actor(t.discardedByActorId, "discarded_by_actor_id"),
      c.oneOf(t.target, importTargets),
      c.oneOf(t.status, importStatuses),
      c.oneOf(t.onMatch, importOnMatch),
      c.check(
        "applied",
        sql`(${t.status} = 'draft') = (${t.appliedAt} IS NULL AND ${t.appliedByActorId} IS NULL AND ${t.undoUntil} IS NULL)`,
      ),
      c.check(
        "undone",
        sql`(${t.status} = 'undone') = (${t.undoneAt} IS NOT NULL AND ${t.undoneByActorId} IS NOT NULL)`,
      ),
      c.check(
        "discarded",
        sql`(${t.discardedAt} IS NULL) = (${t.discardedByActorId} IS NULL) AND (${t.discardedAt} IS NULL OR ${t.status} = 'draft')`,
      ),
      c.check("applying", sql`${t.applyingAt} IS NULL OR ${t.status} = 'draft'`),
      c.check("undoing", sql`${t.undoingAt} IS NULL OR ${t.status} = 'applied'`),
      c.index(t.objectId, t.createdAt),
    ];
  },
);
