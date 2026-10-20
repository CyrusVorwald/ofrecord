import { z } from "zod";
import { attributeKey, caseOrderAndGroups, QueryFilter } from "./case-query.ts";
import { caseFilters } from "./contracts/cases.ts";
import { instant } from "./inputs.ts";
import {
  insightBuckets,
  insightDisplays,
  insightMeasures,
  insightPercentiles,
} from "./insights.ts";
import { caseColumns, finishedWindows, sortDirections } from "./lists.ts";
import { allOf, conditionsOf, legacyCaseFilter } from "./query.ts";

/**
 * A View's `definition` (docs/data-model.md, views): the case query it saves, and how its list is
 * shown by default for everyone. Stored with its schema version, and read by the version it was
 * stored under: version 1 kept flat filters, which version 2 reads as conditions of the filter tree.
 */
export const VIEW_DEFINITION_SCHEMA_VERSION = 2;

/** What a View may target: Cases, or the Records of one Object (`object_id`). */
export const viewTargets = ["cases", "records"] as const;

/**
 * Filters a View may keep: `list-cases`'s own, less the Process (the View's `process_id` names it)
 * and the Record. A View stores JSON, so the two kinds a query string carries as text are swapped
 * here for JSON's own: a boolean and an instant as ISO text. Version 2 still takes them, and
 * stores them as conditions of `filter`.
 */
const { process_id: _process, record_id: _record, ...listFilters } = caseFilters;
export const CaseViewFilters = z
  .strictObject({
    ...listFilters,
    overdue: z.boolean().optional(),
    delivery_failed: z.boolean().optional(),
    started_from: instant.optional(),
    started_until: instant.optional(),
  })
  .meta({ id: "CaseViewFilters" });

/** The Case fields that name a Stage, Requirement, or Milestone of the View's Process. */
const processFields = ["stage", "open_requirement", "milestone"] as const;

/**
 * How a case list is shown (docs/client-architecture.md, Display): its order, grouping and
 * sub-grouping, the columns beside the title, and which finished Cases it keeps. A View's
 * definition holds everyone's default; a reader's own preference overrides it for them.
 */
const caseDisplay = {
  ...caseOrderAndGroups,
  /**
   * The columns beside the title: those `caseColumns` names, and Attributes as `attribute:<id>`.
   * One a list no longer shows is dropped when read.
   */
  columns: z.array(z.string()).optional(),
  finished: z.enum(finishedWindows).optional(),
};

/**
 * A reader's own display of a list, each part they changed; the rest is the View's, or the list's
 * default (docs/client-architecture.md, Display).
 */
export const CaseDisplay = z.strictObject(caseDisplay).partial().meta({ id: "CaseDisplay" });
export type CaseDisplay = z.infer<typeof CaseDisplay>;

/**
 * A list's Insights reading (docs/api-surface.md, Insights): the measure, slice, segment, bucket,
 * percentiles, and whether it shows as a graph, a table, or a number. A reader's own is theirs; a
 * View's definition holds everyone's default, as Linear's "Save current insight" does.
 */
export const InsightSetting = z
  .strictObject({
    measure: z.enum(insightMeasures),
    /** A field of the measure's subject to slice by (`attribute:<id>` too), or `none`; the measure's own when absent. */
    slice: z.string().min(1).max(60).optional(),
    /** A field to split each bar by, never a date; the measure's own when absent. */
    segment: z.string().min(1).max(60).optional(),
    /** A date slice's bucket; a month unless named, a week for a burn-up. */
    bucket: z.enum(insightBuckets).optional(),
    percentiles: z
      .array(z.literal(insightPercentiles))
      .min(1)
      .max(insightPercentiles.length)
      .optional(),
    display: z.enum(insightDisplays).optional(),
    /** Whether a duration's hours are drawn on a log scale, as Linear's "Use log scale". */
    log: z.boolean().optional(),
  })
  .meta({ id: "InsightSetting" });
export type InsightSetting = z.infer<typeof InsightSetting>;

const CaseViewDefinitionV1 = z.strictObject({
  filters: CaseViewFilters,
  sort: z.enum(["created", "updated"]),
  direction: z.enum(sortDirections),
  group: z.enum(["none", "process", "final_state"]),
  columns: z.array(z.string()).optional(),
});

export const CaseViewDefinition = z
  .strictObject({
    /** Flat filters as version 1 kept them; a View stores them as conditions of `filter`. */
    filters: CaseViewFilters,
    /** The case query's filter tree over Cases (docs/api-surface.md, The case query). */
    filter: QueryFilter.optional(),
    ...caseDisplay,
    /** The Insights reading everyone sees first on the View (wave 6). */
    insight: InsightSetting.optional(),
  })
  .meta({ id: "CaseViewDefinition" });
export type CaseViewDefinition = z.infer<typeof CaseViewDefinition>;

/**
 * A definition with its flat filters moved into the tree, as one is stored: the one form a View
 * keeps, so no reader judges a View by two filter mechanisms.
 */
export function storedDefinition(definition: CaseViewDefinition): CaseViewDefinition {
  const columns = definition.columns?.filter(shownColumn);
  if (columns && columns.length !== definition.columns?.length)
    return storedDefinition({ ...definition, columns });
  const legacy = legacyCaseFilter(definition.filters);
  if (legacy.length === 0) return definition;
  const { filter, ...rest } = definition;
  return { ...rest, filters: {}, filter: allOf(...legacy, filter) };
}

/** The definition schema for each stored version; a stored definition is read by its own. */
export const viewDefinitionSchemas: Record<number, z.ZodType<unknown>> = {
  1: CaseViewDefinitionV1,
  2: CaseViewDefinition,
};

/** Whether a column is one a list shows: a named column, or an Attribute by id. */
const shownColumn = (column: string) =>
  (caseColumns as readonly string[]).includes(column) || attributeKey.safeParse(column).success;

/**
 * A stored definition as the current version reads it: version 1's filters become the tree, and
 * the columns it named that no list shows, which it stored unread, are dropped.
 */
export function readViewDefinition(version: number, stored: unknown): CaseViewDefinition {
  const schema = viewDefinitionSchemas[version];
  if (!schema)
    throw new Error("A view is stored under a definition version this build does not know.");
  const read = schema.parse(stored) as CaseViewDefinition;
  const columns = read.columns?.filter(shownColumn);
  return storedDefinition(CaseViewDefinition.parse({ ...read, ...(columns ? { columns } : {}) }));
}

/** Whether a definition names a Stage, Requirement, or Milestone, which needs the View's Process. */
export const namesProcessParts = (definition: CaseViewDefinition) =>
  definition.filter !== undefined &&
  conditionsOf(definition.filter).some((c) =>
    (processFields as readonly string[]).includes(c.field),
  );

/** A `views` row in wire casing (packages/db, collaboration.ts). */
export const ViewRow = z
  .object({
    id: z.string(),
    project_id: z.string(),
    name: z.string(),
    target: z.enum(viewTargets),
    process_id: z.string().nullable(),
    object_id: z.string().nullable(),
    /**
     * The query and display it saves: for a Records View, `filter` is over the Object's Records,
     * `filters` is empty, and the order and grouping are the record list's.
     */
    definition: CaseViewDefinition,
    definition_schema_version: z.int(),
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
