import { isCondition, type QueryFilter } from "@ofrecord/schemas/query";
import { useQueries } from "@tanstack/react-query";
import { apiFetch, type Input } from "./api";
import { type CasesSearch, type ListDisplay, listFilter, treeOf, withTree } from "./case-list";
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

/** `count-case-values`'s input for one field: the list's filter but the field's, and its values. */
const countInput = (
  projectId: string,
  search: CasesSearch,
  display: ListDisplay,
  counted: CountedField,
): Input<"count-case-values"> => ({
  ...listFilter(projectId, withoutField(search, counted.field), display),
  field: counted.field,
  values: counted.values.slice(0, MOST),
});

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
  read: (f: CountedField) => {
    queryKey: readonly unknown[];
    queryFn: (context: { signal: AbortSignal }) => Promise<Counted>;
  },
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
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          apiFetch("count-case-values", input, { signal }),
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
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          apiFetch("count-record-values", input, { signal }),
      };
    },
    enabled,
  );
}
