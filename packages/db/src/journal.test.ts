import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Wave 6 merge: four slices each added 0095. drizzle applies a migration only when its journal date
 * is later than the last one applied, and drizzle-kit diffs against the last snapshot, so a merge
 * that renumbers must keep the numbers contiguous, the dates rising, and the snapshots chained.
 */
const dir = new URL("../migrations/", import.meta.url);
const journal = JSON.parse(readFileSync(new URL("meta/_journal.json", dir), "utf8")) as {
  entries: { idx: number; when: number; tag: string }[];
};
const snapshot = (idx: number) =>
  JSON.parse(
    readFileSync(new URL(`meta/${String(idx).padStart(4, "0")}_snapshot.json`, dir), "utf8"),
  ) as { id: string; prevId: string };

describe("the migration journal", () => {
  it("numbers each migration after the one before, dated later, with its SQL", () => {
    journal.entries.forEach((entry, at) => {
      expect(entry.idx).toBe(at);
      expect(entry.tag.startsWith(`${String(at).padStart(4, "0")}_`)).toBe(true);
      expect(existsSync(new URL(`${entry.tag}.sql`, dir))).toBe(true);
      if (at > 0) expect(entry.when).toBeGreaterThan(journal.entries[at - 1]?.when as number);
    });
  });

  it("chains each snapshot to the one before", () => {
    const last = journal.entries.at(-1)?.idx as number;
    const held = journal.entries.filter((e) =>
      existsSync(new URL(`meta/${String(e.idx).padStart(4, "0")}_snapshot.json`, dir)),
    );
    expect(held.at(-1)?.idx).toBe(last);
    for (let i = 1; i < held.length; i++) {
      const [prev, next] = [held[i - 1], held[i]] as [{ idx: number }, { idx: number }];
      if (next.idx !== prev.idx + 1) continue;
      expect(snapshot(next.idx).prevId).toBe(snapshot(prev.idx).id);
    }
  });
});
