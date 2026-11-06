import type { RouterHistory } from "@tanstack/react-router";

// What the tab remembers of a history entry (the order a list was shown in, its cursor, the list
// a case was opened from), by the entry's key, for the life of the tab: nothing is persisted. A
// replace gives the entry a new key, as Inbox and My work replace theirs on each cursor move, so
// the memory follows it there rather than keeping a value under a key no entry has.

/** Every entry memory made, which a replace moves together. */
const memories: Map<string, unknown>[] = [];

/** A memory of values by history entry, which follows an entry replaced. */
export function entryMemory<T>() {
  const values = new Map<string, T>();
  memories.push(values);
  return {
    get: (key: string) => values.get(key),
    has: (key: string) => values.has(key),
    set: (key: string, value: T) => void values.set(key, value),
  };
}

/** Moves each memory's value to the new key of an entry `history` replaces; undone by its answer. */
export function installEntryMemory(history: RouterHistory): () => void {
  let was = history.location.state.__TSR_key;
  return history.subscribe(({ location, action }) => {
    const key = location.state.__TSR_key;
    if (action.type === "REPLACE" && was && key && was !== key)
      for (const values of memories)
        if (values.has(was)) {
          values.set(key, values.get(was));
          values.delete(was);
        }
    was = key;
  });
}
