// The rows a reader selects to act on together, beside the list's cursor (docs/client-architecture.md,
// Selection and bulk actions), as Linear's and Gmail's lists select: X toggles a row, Shift with
// J or K extends from the row the selection started on, and the rows that leave the list leave the
// selection. Pure, so the list's hook and its tests share it.

/**
 * The rows selected: `ids`; `anchor`, the row a range extends from; and `base`, the rows selected
 * before the range began, which a range adds to and never takes from.
 */
export interface Picked {
  ids: ReadonlySet<string>;
  anchor: string | undefined;
  base: ReadonlySet<string>;
}

export const nonePicked: Picked = { ids: new Set(), anchor: undefined, base: new Set() };

/** Selects `id`, or lets it go; the next range extends from it. */
export function toggle(picked: Picked, id: string): Picked {
  const ids = new Set(picked.ids);
  if (ids.has(id)) ids.delete(id);
  else ids.add(id);
  return { ids, anchor: id, base: ids };
}

/** The rows of `order` from `a` to `b`, both included, whichever comes first. */
export function rangeOf(order: readonly string[], a: string, b: string): string[] {
  const from = order.indexOf(a);
  const to = order.indexOf(b);
  if (from === -1 || to === -1) return [];
  return order.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/**
 * Extends the selection to `to`: the rows from the anchor to it join the rows selected before the
 * range began, so moving back shrinks the range again. With no anchor, the range starts at `from`,
 * the row the cursor was on.
 */
export function extend(picked: Picked, order: readonly string[], from: string, to: string): Picked {
  const started = picked.anchor !== undefined && order.includes(picked.anchor);
  const anchor = started ? (picked.anchor as string) : from;
  const base = started ? picked.base : picked.ids;
  return { ids: new Set([...base, ...rangeOf(order, anchor, to)]), anchor, base };
}

/** Every row of `order` selected, as Cmd with A selects every row loaded. */
export const pickAll = (order: readonly string[]): Picked => ({
  ids: new Set(order),
  anchor: order[0],
  base: new Set(),
});

/** Only `ids` selected, as a bulk action leaves the rows it could not change. */
export const pickOnly = (ids: Iterable<string>): Picked => {
  const kept = new Set(ids);
  return { ids: kept, anchor: undefined, base: kept };
};

/**
 * The selection less the rows no longer in `order`, as the cursor follows its row out of the list;
 * the same object while nothing left, so a caller can tell nothing changed.
 */
export function prune(picked: Picked, order: readonly string[]): Picked {
  const present = new Set(order);
  const gone = [...picked.ids].some((id) => !present.has(id));
  const anchorGone = picked.anchor !== undefined && !present.has(picked.anchor);
  if (!gone && !anchorGone) return picked;
  const keep = (set: ReadonlySet<string>) => new Set([...set].filter((id) => present.has(id)));
  return {
    ids: keep(picked.ids),
    anchor: anchorGone ? undefined : picked.anchor,
    base: keep(picked.base),
  };
}
