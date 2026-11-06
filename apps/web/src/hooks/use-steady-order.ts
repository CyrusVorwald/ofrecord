import { useLayoutEffect, useRef } from "react";
import { entryMemory } from "@/lib/entry-memory";

/** The order each list was last shown in, by where it was shown, for the life of the tab. */
const orders = entryMemory<{ list: string; ids: string[] }>();

/**
 * Rows in the order they were shown, so a list that is read again under the reader does not move:
 * a row the server now puts elsewhere keeps its place, a new row goes before the next row already
 * shown that follows it in the server's order, and a row gone is gone. A row read twice, as one
 * that moved between two pages is, shows once. Grouped rows stay in their group, the groups in the
 * server's order. `list` names the list; another list (other filters, another order) takes the
 * server's order afresh, once its rows arrive: while `pending`, the rows are still the list shown
 * before, and keep its order. `memory` names the place the list is shown, a history entry: a list
 * shown again there, as Back shows it, opens in the order it was left in.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: baseline 2026-10-05 (tools/quality-baseline.json)
export function useSteadyOrder<T extends { id: string }>(
  rows: T[],
  list: string,
  {
    groupOf,
    pending = false,
    memory,
  }: {
    groupOf?: ((row: T) => string) | undefined;
    pending?: boolean;
    memory?: string | undefined;
  } = {},
): T[] {
  const shown = useRef((memory && orders.get(memory)) || { list, ids: [] as string[] });
  const current = pending ? shown.current.list : list;
  const byId = new Map<string, T>();
  for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
  const kept = (shown.current.list === current ? shown.current.ids : []).filter((id) =>
    byId.has(id),
  );
  const keptIds = new Set(kept);
  const before = new Map<string, string[]>();
  let fresh: string[] = [];
  for (const id of byId.keys()) {
    if (!keptIds.has(id)) fresh.push(id);
    else if (fresh.length) {
      before.set(id, fresh);
      fresh = [];
    }
  }
  const ordered = [...kept.flatMap((id) => [...(before.get(id) ?? []), id]), ...fresh].map(
    (id) => byId.get(id) as T,
  );
  if (groupOf) {
    const rank = new Map<string, number>();
    for (const row of byId.values()) if (!rank.has(groupOf(row))) rank.set(groupOf(row), rank.size);
    ordered.sort((a, b) => (rank.get(groupOf(a)) ?? 0) - (rank.get(groupOf(b)) ?? 0));
  }
  useLayoutEffect(() => {
    shown.current = { list: current, ids: ordered.map((row) => row.id) };
    if (memory) orders.set(memory, shown.current);
  });
  return ordered;
}
