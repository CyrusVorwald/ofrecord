import { byCodeUnit } from "@ofrecord/schemas/order";

// Always English, never the reader's locale, so the server's render and the browser's agree.
const names = new Intl.Collator("en", { sensitivity: "base", numeric: true });

/**
 * Names a person reads, in the order they read them: case and accents aside, and a number in a
 * name by its value ("Item 2" before "Item 10"); names that compare equal so fall back to code
 * unit, so the order is total. The one sort by locale the web app makes (DECISIONS.md, order is by
 * code unit): keys, ids and instants sort with `byCodeUnit`, and so does a list that must match a
 * server's paged order.
 */
export const byName = (a: string, b: string): number => names.compare(a, b) || byCodeUnit(a, b);

/** Rows by their `name`, as `byName` orders names. */
export const sortedByName = <T extends { name: string }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => byName(a.name, b.name));
