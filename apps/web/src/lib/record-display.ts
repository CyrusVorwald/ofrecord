import type { ViewRow } from "@ofrecord/schemas";
import type { recordSorts, sortDirections } from "@ofrecord/schemas/lists";
import { viewKeyOf } from "@ofrecord/schemas/view-keys";
import type { Attribute, DataObject } from "./tables";

// How an Object's Records are shown (docs/client/objects-and-records.md, Objects and records; wave 7):
// the order and the columns, as Attio's table view keeps them, each reader's own over the View's
// default for everyone (`useKeyedDisplay` in display.ts), never a shared change at once.

export interface RecordDisplay {
  sort: (typeof recordSorts)[number];
  sort_attribute?: string | undefined;
  direction: (typeof sortDirections)[number];
  /** The Attributes shown beside the name, `attribute:<id>`, in the order shown. */
  columns: string[];
}

/** An Attribute as a column's key. */
export const columnKey = (a: Pick<Attribute, "id">) => `attribute:${a.id}`;

/** Attribute types a records list orders by (the service's `recordValueOrder`). */
const orderable = new Set([
  "text",
  "email",
  "phone",
  "number",
  "rating",
  "currency",
  "date",
  "timestamp",
  "checkbox",
  "select",
  "record_reference",
]);

/** Whether the list can order by an Attribute: one value of a type it orders by. */
export const ordersBy = (a: Attribute) =>
  orderable.has(a.type) && !a.is_multi_value && a.type !== "multi_select";

/**
 * The Attribute whose value names each Record, shown as the Name column rather than its own: the
 * one the Object chose, else the rule's first text or record Attribute, in the order they were made.
 */
export function namingAttribute(
  object: Pick<DataObject, "title_attribute_id">,
  attributes: readonly Attribute[],
): Attribute | undefined {
  const active = attributes.filter((a) => !a.archived_at);
  return object.title_attribute_id
    ? active.find((a) => a.id === object.title_attribute_id)
    : active.find((a) => a.type === "text" || a.type === "record_reference");
}

/** The columns a list shows when no one chose: every Attribute but the one that names the Record. */
export function defaultColumns(
  object: Pick<DataObject, "title_attribute_id">,
  attributes: readonly Attribute[],
): string[] {
  const naming = namingAttribute(object, attributes);
  return attributes.filter((a) => !a.archived_at && a.id !== naming?.id).map(columnKey);
}

const ATTRIBUTE = /^attribute:[0-9a-f-]{36}$/i;

/**
 * Everyone's display of a list: a saved View's, its order and columns kept and anything a records
 * list has no place for left out, else the list's own, as made with every column.
 */
export function recordViewDisplay(
  row: Pick<ViewRow, "definition"> | null | undefined,
  object: Pick<DataObject, "title_attribute_id">,
  attributes: readonly Attribute[],
): RecordDisplay {
  const d = row?.definition;
  // Last changed first unless the View says otherwise, as the case list opens (records-lists 5.5).
  const sort =
    d?.sort === "attribute" && d.sort_attribute ? "attribute" : (sortOf(d?.sort) ?? "updated");
  const direction = d?.direction ?? (sort === "updated" ? "desc" : "asc");
  return {
    sort,
    ...(sort === "attribute" ? { sort_attribute: d?.sort_attribute } : {}),
    direction: direction === "desc" ? "desc" : "asc",
    columns: d?.columns
      ? d.columns.filter((c) => ATTRIBUTE.test(c))
      : defaultColumns(object, attributes),
  };
}

/** A Records View's definition as it is saved: its filter, order, and columns, no case list's. */
export const recordDefinition = (display: RecordDisplay) => ({
  sort: display.sort,
  ...(display.sort === "attribute" ? { sort_attribute: display.sort_attribute } : {}),
  direction: display.direction,
  group: "none" as const,
  columns: display.columns,
});

/** The key a reader's own display of the list is kept under: a View's, or all of the Object's. */
export const recordListKey = (objectId: string, viewId: string | null) =>
  viewId ? viewKeyOf("view", viewId) : viewKeyOf("records", objectId);

/** The columns shown, in the display's order, each an Attribute still there and not archived. */
export function shownColumns(display: RecordDisplay, attributes: readonly Attribute[]) {
  const byKey = new Map(attributes.filter((a) => !a.archived_at).map((a) => [columnKey(a), a]));
  return display.columns.flatMap((key) => byKey.get(key.toLowerCase()) ?? []);
}

/** A View's own order, where a records list has it: as made, or last changed. */
const sortOf = (sort: string | undefined) =>
  sort === "created" || sort === "updated" ? sort : undefined;

/** The order as the Display button names it: when made or changed, or the Attribute and which way. */
export function orderName(display: RecordDisplay, attributes: readonly Attribute[]) {
  if (display.sort === "created")
    return display.direction === "asc" ? "Oldest first" : "Newest first";
  if (display.sort === "updated")
    return display.direction === "desc" ? "Last changed first" : "Last changed last";
  const a = attributes.find((x) => columnKey(x) === display.sort_attribute?.toLowerCase());
  return `${a?.name ?? "Attribute"} ${display.direction === "asc" ? "ascending" : "descending"}`;
}
