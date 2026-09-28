import { z } from "zod";
import { caseFilters } from "./contracts/cases.ts";
import { instant } from "./inputs.ts";
import { caseGroups, caseSorts, sortDirections } from "./lists.ts";

/**
 * A View's `definition` (docs/data-model.md, views: a saved `list-cases` query): the filters, the
 * sort, the grouping, and the columns a Case list shows. Stored with its schema version, and read
 * by the version it was stored under.
 */
export const VIEW_DEFINITION_SCHEMA_VERSION = 1;

/** The Case list's columns, a closed list. */
export const caseViewColumns = [
  "number",
  "title",
  "process",
  "stage",
  "open",
  "waiting",
  "due",
  "started",
  "updated",
  "state",
] as const;
export type CaseViewColumn = (typeof caseViewColumns)[number];

/** What a View may target; Phase 1 saves Views of Cases only, and Views of Records arrive with package 11. */
export const viewTargets = ["cases"] as const;

/**
 * Filters a View may keep: `list-cases`'s own, less the Process (the View's `process_id` names it)
 * and the Record (a View is a standing query, not one Record's list). A View stores JSON, so the
 * two kinds a query string carries as text are swapped here for JSON's own: a boolean and an
 * instant as ISO text.
 */
const { process_id: _process, record_id: _record, ...listFilters } = caseFilters;
export const CaseViewFilters = z
  .strictObject({
    ...listFilters,
    overdue: z.boolean().optional(),
    started_from: instant.optional(),
    started_until: instant.optional(),
  })
  .meta({ id: "CaseViewFilters" });

/** The filters that name a Stage, Requirement, or Milestone of the View's Process. */
export const processFilters = ["stage_id", "requirement_id", "milestone_id"] as const;

export const CaseViewDefinition = z
  .strictObject({
    filters: CaseViewFilters,
    sort: z.enum(caseSorts),
    direction: z.enum(sortDirections),
    group: z.enum(caseGroups),
    columns: z
      .array(z.enum(caseViewColumns))
      .min(1)
      .refine((columns) => new Set(columns).size === columns.length, "Name each column once."),
  })
  .meta({ id: "CaseViewDefinition" });
export type CaseViewDefinition = z.infer<typeof CaseViewDefinition>;

/** The definition schema for each stored version; a stored definition is read by its own. */
export const viewDefinitionSchemas: Record<number, typeof CaseViewDefinition> = {
  1: CaseViewDefinition,
};

/** A `views` row in wire casing (packages/db, collaboration.ts). */
export const ViewRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    name: z.string(),
    target: z.enum(viewTargets),
    process_id: z.string().nullable(),
    object_id: z.string().nullable(),
    definition: CaseViewDefinition,
    definition_schema_version: z.number().int(),
    owner_actor_id: z.string(),
    is_shared: z.boolean(),
    created_at: z.string(),
    updated_at: z.string(),
    created_by_actor_id: z.string(),
    /** Whether the caller may change or delete it, as `update-view` and `delete-view` judge. */
    may_change: z.boolean(),
    /** Whether the caller may share it with the Project, or make it private again. */
    may_share: z.boolean(),
  })
  .meta({ id: "ViewRow" });
export type ViewRow = z.infer<typeof ViewRow>;
