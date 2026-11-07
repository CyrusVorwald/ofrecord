import { isCondition, type QueryFilter } from "@ofrecord/schemas/query";
import { useQueries } from "@tanstack/react-query";
import { apiFetch, type Input } from "./api";
import { type CasesSearch, type ListDisplay, listInput, treeOf, withTree } from "./case-list";
import { partsOf, treeOfParts } from "./filter-groups";
import { keys, tableFreshness } from "./keys";

// Per-value counts in a Filter menu (docs/client/lists.md, The case list, Views, and My work, the filter bar), as Linear's filter
// search says "Status › Backlog · 1 issue": each field's values counted by the server over the
// list's other filters, at its instant, among the rows the reader can read (`count-case-values`,
// `count-record-values`).

/** A field whose values a menu lists, and those values, as a condition names them. */
export interface CountedField {
  field: string;
  values: string[];
}

/** The most values one count asks about; a longer list counts its first ones. */
const MOST = 100;

/** A tree without the field's own top-level conditions, so each value counts what choosing it shows. */
const treeWithout = (tree: QueryFilter | undefined, field: string) =>
  treeOfParts(partsOf(tree).filter((p) => !(isCondition(p) && p.field === field)));

/** The case list without the field's own conditions. */
const withoutField = (search: CasesSearch, field: string): CasesSearch =>
  withTree(search, treeWithout(treeOf(search), field));

/** `count-case-values`'s input for one field: the list's filters but the field's, and its values. */
function countInput(
  projectId: string,
  search: CasesSearch,
  display: ListDisplay,
  counted: CountedField,
): Input<"count-case-values"> {
  const listed = listInput(projectId, withoutField(search, counted.field), display) as Record<
    string,
    unknown
  >;
  // The list's order, groups, columns, and page are not filters.
  const shown = ["limit", "columns", "sort", "direction", "group", "sub_group"];
  const filters = Object.fromEntries(
    Object.entries(listed).filter(([k]) => !shown.includes(k) && !k.endsWith("_attribute")),
  );
  return {
    ...filters,
    project_id: projectId,
    field: counted.field,
    values: counted.values.slice(0, MOST),
  } as Input<"count-case-values">;
}

/** `count-record-values`'s input for one field of a records list. */
const recordCountInput = (
  objectId: string,
  filter: QueryFilter | undefined,
  counted: CountedField,
): Input<"count-record-values"> => {
  const rest = treeWithout(filter, counted.field);
  return {
    object_id: objectId,
    ...(rest ? { filter: rest } : {}),
    field: counted.field,
    values: counted.values.slice(0, MOST),
  };
};

type Counted = { items: { value: string; count: number }[] };

/** The counts read for each field asked about, as `countOf(field, value)`. */
function useCounts(
  asked: CountedField[],
  read: (f: CountedField) => { queryKey: readonly unknown[]; queryFn: () => Promise<Counted> },
  enabled: boolean,
) {
  const counts = useQueries({
    queries: asked.map((f) => ({ ...read(f), enabled })),
  });
  const byField = new Map<string, Map<string, number>>();
  counts.forEach((result, i) => {
    const field = asked[i]?.field;
    if (field && result.data)
      byField.set(field, new Map(result.data.items.map((item) => [item.value, item.count])));
  });
  return (field: string, value: string) => byField.get(field)?.get(value);
}

/**
 * The count of each value of `fields` over a case list, read while `enabled` (the Filter menu
 * open): `countOf(field, value)`, undefined until read or for a value not asked about.
 */
export function useValueCounts(
  projectId: string,
  search: CasesSearch,
  display: ListDisplay,
  fields: CountedField[],
  enabled: boolean,
) {
  return useCounts(
    fields.filter((f) => f.values.length > 0),
    (f) => {
      const input = countInput(projectId, search, display, f);
      return {
        queryKey: keys.list("case-values", input, "all"),
        staleTime: tableFreshness["case-values"].ms,
        queryFn: () => apiFetch("count-case-values", input),
      };
    },
    enabled,
  );
}

/** The count of each value of `fields` over an Object's records list, read while `enabled`. */
export function useRecordValueCounts(
  objectId: string,
  filter: QueryFilter | undefined,
  fields: CountedField[],
  enabled: boolean,
) {
  return useCounts(
    fields.filter((f) => f.values.length > 0),
    (f) => {
      const input = recordCountInput(objectId, filter, f);
      return {
        queryKey: keys.list("record-values", input, "all"),
        staleTime: tableFreshness["record-values"].ms,
        queryFn: () => apiFetch("count-record-values", input),
      };
    },
    enabled,
  );
}
