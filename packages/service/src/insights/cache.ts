import type { Computed } from "./compute.ts";

/**
 * The server's cache of readings (docs/api-surface.md, Insights), as Linear keys its results by a
 * hash of the query and of who may see them (`generateInsightHash`): the key names the canonical
 * query, its instant, the reader's access (every Case of the Project, or one person's own), the
 * build, and for a reading at now the newest event the reader sees and the minute, so any change
 * reads afresh. In the process, bounded, the oldest entry dropped first.
 */
const LIMIT = 200;
const entries = new Map<string, Computed>();

export function cached(key: string): Computed | undefined {
  const found = entries.get(key);
  if (found) {
    entries.delete(key);
    entries.set(key, found);
  }
  return found;
}

export function remember(key: string, computed: Computed): void {
  entries.set(key, computed);
  while (entries.size > LIMIT) entries.delete(entries.keys().next().value as string);
}
