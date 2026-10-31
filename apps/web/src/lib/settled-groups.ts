import { useLayoutEffect, useMemo, useRef } from "react";

/** A menu's group of options, as a grouped combobox lists them. */
export interface OptionGroup<T> {
  key: string;
  name: string;
  items: T[];
}

/** What an open menu has shown: the groups in the order first shown, and each option's place. */
export interface Shown {
  /** The groups' keys, in the order the menu first showed each. */
  groups: readonly string[];
  /** Each option shown, by id: its place in the order shown, so a later one goes after it. */
  places: ReadonlyMap<string, number>;
}

export const nothingShown = (): Shown => ({ groups: [], places: new Map() });

/**
 * The groups as an open menu shows them, after `shown`, and what it has shown with them. Once
 * shown, a group keeps its place and an option keeps its place in its group; a group read after
 * the menu opened goes below every group shown, and an option read later goes to its group's end,
 * so one group is one heading however its options arrive (as Linear's filter menu holds still). An
 * option or a group no longer offered leaves its place, and takes a new one if it comes back.
 */
export function settledGroups<T>(
  groups: readonly OptionGroup<T>[],
  shown: Shown,
  idOf: (item: T) => string,
): { groups: OptionGroup<T>[]; shown: Shown } {
  const offered = new Set(groups.map((g) => g.key));
  const order = [
    ...shown.groups.filter((key) => offered.has(key)),
    ...groups.map((g) => g.key).filter((key) => !shown.groups.includes(key)),
  ];
  const places = new Map<string, number>();
  let next = Math.max(-1, ...shown.places.values()) + 1;
  const placed = groups.map((g) => ({
    ...g,
    items: g.items.flatMap((item) => {
      const id = idOf(item);
      if (places.has(id)) return [];
      const at = shown.places.get(id) ?? next++;
      places.set(id, at);
      return [{ item, at }];
    }),
  }));
  const byKey = new Map(placed.map((g) => [g.key, g]));
  const ordered = order.flatMap((key) => {
    const group = byKey.get(key);
    if (!group || group.items.length === 0) return [];
    const items = [...group.items].sort((a, b) => a.at - b.at).map((p) => p.item);
    return [{ key: group.key, name: group.name, items }];
  });
  return { groups: ordered, shown: { groups: order, places } };
}

/**
 * `settledGroups` while `open`, starting afresh each time the menu opens; closed, the groups pass
 * through as they are. The same groups answer the same array, so a combobox that reads its items'
 * identity keeps its highlighted row across a render that changed nothing, and what was shown is
 * recorded once the render commits, never by a render React discards.
 */
export function useSettledGroups<T>(
  groups: readonly OptionGroup<T>[],
  open: boolean,
  idOf: (item: T) => string,
): readonly OptionGroup<T>[] {
  const shown = useRef<Shown>(nothingShown());
  const settled = useMemo(
    () => (open ? settledGroups(groups, shown.current, idOf) : undefined),
    [groups, open, idOf],
  );
  useLayoutEffect(() => {
    shown.current = settled?.shown ?? nothingShown();
  }, [settled]);
  return settled?.groups ?? groups;
}
