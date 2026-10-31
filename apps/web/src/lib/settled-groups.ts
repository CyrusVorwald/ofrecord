import { useRef } from "react";

/** A menu's group of options, as a grouped combobox lists them. */
export interface OptionGroup<T> {
  key: string;
  name: string;
  items: T[];
}

/** What an open menu has shown: each option's section and place, and the sections in order. */
export interface Shown {
  places: Map<string, { section: string; at: number }>;
  /** The late sections, by key and their group's name, in the order first shown, after the groups. */
  late: { key: string; name: string }[];
}

export const nothingShown = (): Shown => ({ places: new Map(), late: [] });

/**
 * The groups as an open menu shows them, `shown` what it has shown so far (updated here): once
 * shown, an option keeps its place, and an option read after the menu opened is appended below
 * everything shown, in a section of its own under its group's name, never inserted above, so the
 * row the reader saw highlighted is the row Enter acts on (as Linear's filter menu holds still).
 * An option no longer offered leaves its place.
 */
export function settledGroups<T>(
  groups: readonly OptionGroup<T>[],
  shown: Shown,
  idOf: (item: T) => string,
): OptionGroup<T>[] {
  const current = offered(groups, shown, idOf);
  const sections = new Map<string, { at: number; item: T }[]>();
  for (const [id, item] of current) {
    const place = shown.places.get(id) as { section: string; at: number };
    sections.set(place.section, [...(sections.get(place.section) ?? []), { at: place.at, item }]);
  }
  const order = [...groups.map((g) => ({ key: g.key, name: g.name })), ...shown.late];
  return order.flatMap(({ key, name }) => {
    const items = (sections.get(key) ?? []).sort((a, b) => a.at - b.at).map((s) => s.item);
    return items.length ? [{ key, name, items }] : [];
  });
}

/**
 * Every option offered now, by id, once each; one not shown before is placed: in its own group
 * when nothing was shown yet, else in this read's late section for its group, after all shown.
 */
function offered<T>(groups: readonly OptionGroup<T>[], shown: Shown, idOf: (item: T) => string) {
  const first = shown.places.size === 0;
  const batch = `late ${shown.late.length}`;
  const current = new Map<string, T>();
  for (const group of groups)
    for (const item of group.items) {
      const id = idOf(item);
      if (current.has(id)) continue;
      current.set(id, item);
      if (!shown.places.has(id))
        place(shown, id, first ? group : { ...group, key: `${batch} ${group.key}` }, first);
    }
  return current;
}

/** Records where an option newly offered sits, opening its late section the first time. */
function place(shown: Shown, id: string, section: { key: string; name: string }, first: boolean) {
  if (!first && !shown.late.some((l) => l.key === section.key))
    shown.late.push({ key: section.key, name: section.name });
  shown.places.set(id, { section: section.key, at: shown.places.size });
}

/** `settledGroups` while `open`, starting afresh each time the menu opens. */
export function useSettledGroups<T>(
  groups: readonly OptionGroup<T>[],
  open: boolean,
  idOf: (item: T) => string,
): OptionGroup<T>[] {
  const shown = useRef<Shown | null>(null);
  if (!open) {
    shown.current = null;
    return [...groups];
  }
  shown.current ??= nothingShown();
  return settledGroups(groups, shown.current, idOf);
}
