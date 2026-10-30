import { z } from "zod";
import { enumSince, since } from "./api-versions.ts";
import { attributeKey, caseOrderAndGroups, QueryFilter } from "./case-query.ts";
import {
  insightBuckets,
  insightDisplays,
  insightMeasures,
  insightPercentiles,
} from "./insights.ts";
import { IDS_MAX } from "./limits.ts";
import { caseColumns, finishedWindows } from "./lists.ts";
import { conditionsOf } from "./query.ts";

/**
 * A View's `definition` (docs/data-model.md, views): the case query it saves, and how its list is
 * shown by default for everyone. Stored with its schema version, 2, the filter tree alone; version
 * 1's flat filters were moved into the tree by migration 0119 and are read no more.
 */
export const VIEW_DEFINITION_SCHEMA_VERSION = 2;

/** What a View may target: Cases, or the Records of one Object (`object_id`). */
export const viewTargets = ["cases", "records"] as const;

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
  columns: z.array(z.string()).max(IDS_MAX).optional(),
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
    measure: enumSince(z.enum(insightMeasures), { time_in_stage: "2026-10-21" }),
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
    /** The stages time in stage reads, by id, at least one; no other measure takes any (CMP-9). */
    stages: since(z.array(z.string().min(1).max(100)).max(50).optional(), "2026-10-21"),
  })
  .meta({ id: "InsightSetting" });
export type InsightSetting = z.infer<typeof InsightSetting>;

export const CaseViewDefinition = z
  .strictObject({
    /** The case query's filter tree over Cases (docs/api-surface.md, The case query). */
    filter: QueryFilter.optional(),
    ...caseDisplay,
    /** The Insights reading everyone sees first on the View (wave 6). */
    insight: InsightSetting.optional(),
  })
  .meta({ id: "CaseViewDefinition" });
export type CaseViewDefinition = z.infer<typeof CaseViewDefinition>;

/**
 * A View's definition as stored, read back with no request maximum on its columns (runtime R5-1),
 * so a View saved under a larger limit still reads.
 */
const StoredCaseViewDefinition = CaseViewDefinition.extend({
  columns: z.array(z.string()).optional(),
});

/** A definition as one is stored: only the columns a list shows. */
export function storedDefinition(definition: CaseViewDefinition): CaseViewDefinition {
  const columns = definition.columns?.filter(shownColumn);
  return columns && columns.length !== definition.columns?.length
    ? { ...definition, columns }
    : definition;
}

/** Whether a column is one a list shows: a named column, or an Attribute by id. */
const shownColumn = (column: string) =>
  (caseColumns as readonly string[]).includes(column) || attributeKey.safeParse(column).success;

/** A stored definition, read by the one version Views are stored under. */
export function readViewDefinition(version: number, stored: unknown): CaseViewDefinition {
  if (version !== VIEW_DEFINITION_SCHEMA_VERSION)
    throw new Error("A view is stored under a definition version this build does not know.");
  return storedDefinition(StoredCaseViewDefinition.parse(stored));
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
     * The query and display it saves. A Records View keeps only `filter`, over the Object's
     * Records; the record list reads none of the case display fields.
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
