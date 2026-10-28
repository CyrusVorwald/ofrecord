import { z } from "zod";
import { enumSince } from "./api-versions.ts";
import { boundedDepth } from "./bounded.ts";
import { instant } from "./inputs.ts";
import { caseGroups, caseSorts, sortDirections } from "./lists.ts";
import {
  attributeRef,
  builtInField,
  QUERY_LIMITS,
  type QueryCondition as QueryConditionTree,
  type QueryFilter as QueryFilterTree,
  type QuerySubject,
  queryOperators,
  querySubjects,
} from "./query.ts";
import { filterRefusal } from "./query-check.ts";

/**
 * The case query's zod form (docs/api-surface.md, The case query): the filter tree an operation
 * takes, checked as far as the schema can see. A built-in field's operators and values are checked
 * here; an Attribute's, whose type only the Project knows, by the service with the same check
 * (`filterRefusal`), so either way the caller reads one sentence.
 */

/** A field key: a built-in field's name, or `attribute:` and an Attribute's id or slug. */
const fieldKey = z
  .string()
  .regex(/^(?:[a-z][a-z_]{0,39}|attribute:[A-Za-z0-9][A-Za-z0-9_-]{0,99})$/, "Name a field.");

const scalar = z.union([z.string().max(QUERY_LIMITS.text), z.number(), z.boolean()]);

/**
 * One condition of the tree, a component of its own in the API's document.
 * @public
 */
export const QueryCondition = z
  .strictObject({
    field: fieldKey,
    op: z.enum(queryOperators),
    /** One value; two for `between`; a list for `is any of`; a Case filter for `matches`; none for `is empty`. */
    get value() {
      return z
        .union([
          scalar,
          z
            .array(z.union([z.string().max(QUERY_LIMITS.text), z.number()]))
            .max(QUERY_LIMITS.values),
          z.lazy(() => QueryFilter),
        ])
        .optional();
    },
  })
  .meta({ id: "QueryCondition" });

export type QueryFilter = QueryFilterTree;
// Bounded in depth at every level, so a body nested thousands deep is refused, not a stack
// overflow; QUERY_LIMITS.depth then words the tree's own limit.
export const QueryFilter: z.ZodType<QueryFilterTree, QueryFilterTree> = boundedDepth(
  z.union([
    z.strictObject({
      get and() {
        return z.array(QueryFilter).max(QUERY_LIMITS.conditions);
      },
    }),
    z.strictObject({
      get or() {
        return z.array(QueryFilter).max(QUERY_LIMITS.conditions);
      },
    }),
    z.strictObject({
      get not() {
        return QueryFilter;
      },
    }),
    // The condition names the tree inside its getter, which zod types as unknown; this is the tree it is.
    QueryCondition as unknown as z.ZodType<QueryConditionTree, QueryConditionTree>,
  ]),
).meta({ id: "QueryFilter" });

/**
 * A subject's filter, its built-in conditions checked: an Attribute's are left to the service,
 * which knows its type. As a query string carries it, a filter is its JSON text.
 */
export const filterFor = (subject: QuerySubject) => {
  const checked = QueryFilter.superRefine((filter, ctx) => {
    const refusal = filterRefusal(filter, {
      subject,
      asOf: false,
      fieldOf: (s, key) => (attributeRef(key) === null ? builtInField(s, key) : "defer"),
    });
    if (refusal) ctx.addIssue({ code: "custom", message: refusal.message, path: refusal.path });
  });
  return z.union(
    [
      checked,
      z
        .string()
        .max(8000)
        .transform((text, ctx) => {
          try {
            return JSON.parse(text) as unknown;
          } catch {
            ctx.addIssue({ code: "custom", message: "Send the filter as JSON.", continue: false });
            return z.NEVER;
          }
        })
        .pipe(checked),
    ],
    // A string that is not JSON fails both forms; say what the query string's form is.
    {
      error: (issue) => (typeof issue.input === "string" ? "Send the filter as JSON." : undefined),
    },
  );
};

/** An Attribute as a key a list orders, groups, or shows a column by: `attribute:<id>`. */
export const attributeKey = z
  .string()
  .regex(
    /^attribute:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Name an attribute by its id.",
  );

/**
 * How a case list is ordered and grouped (docs/api-surface.md, `list-cases`): an order and its
 * direction, a grouping and a sub-grouping, each by name, an Attribute's named beside it when the
 * name is `attribute`; and which finished Cases it keeps.
 */
export const caseOrderAndGroups = {
  sort: z.enum(caseSorts),
  /** The number, amount, date, or time Attribute an `attribute` order sorts by. */
  sort_attribute: attributeKey.optional(),
  direction: z.enum(sortDirections),
  group: enumSince(z.enum(caseGroups), { waiting_on: "2026-10-21" }),
  /** The Attribute of a closed set an `attribute` grouping groups by. */
  group_attribute: attributeKey.optional(),
  /** A second grouping within each group; only with a grouping. */
  sub_group: enumSince(z.enum(caseGroups), { waiting_on: "2026-10-21" }).optional(),
  sub_group_attribute: attributeKey.optional(),
};

/** What a query's answer says it covers: how many rows, as of when, and what the reader may read. */
export const QueryCoverage = z
  .object({
    /** Rows the query counted, of those the reader may read now. */
    counted: z.int(),
    /** The instant the answer is about; null for now. */
    as_of: z.string().nullable(),
    /**
     * The zone a relative date's day was counted in: the Organization calendar's, else UTC
     * (`-P30D` is 30 days before the day the query's instant falls on there).
     */
    time_zone: z.string(),
    /** The coverage as one sentence: "Counted over 47 cases you can read now." */
    note: z.string(),
  })
  .meta({ id: "QueryCoverage" });
export type QueryCoverage = z.infer<typeof QueryCoverage>;

/** A count's coverage, always present: the same shape, named apart from a list's, which may be null. */
export const CountCoverage = QueryCoverage.meta({ id: "CountCoverage" });

/**
 * A whole query: what it chooses, the filter, and the instant; the shape an Insight, a Portfolio
 * tile, and an Agent's read pass on (docs/api-surface.md, The case query).
 * @public
 */
export const CaseQuery = z
  .strictObject({
    subject: z.enum(querySubjects),
    filter: QueryFilter.optional(),
    as_of: instant.optional(),
  })
  .meta({ id: "CaseQuery" });
export type CaseQuery = z.infer<typeof CaseQuery>;
