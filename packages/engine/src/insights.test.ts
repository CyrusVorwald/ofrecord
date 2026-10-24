import { OTHER_GROUP } from "@ofrecord/schemas/insights";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  bucketLabel,
  emptyGroupName,
  foldItems,
  groupItems,
  markDrill,
  nextBucket,
  overall,
  percentile,
  replaySentence,
  rowNoun,
} from "./insights.ts";

describe("insights", () => {
  it("reads the nearest rank, ⌈p × n⌉, and nothing of an empty list", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(percentile([1, 2, 3, 4], 0.9)).toBe(4);
    expect(percentile([7], 0.25)).toBe(7);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([1, 2], 0)).toBe(1);
  });

  it("groups rows in the order given, a row of several groups in each, with segments and counts", () => {
    const groups = groupItems(
      [
        { id: "a", groups: ["quote", "budget"], segment: "late", value: 2 },
        { id: "b", groups: ["quote"], segment: "on_time", value: 10 },
        { id: "c", groups: ["quote", "quote"], segment: "late", value: 4 },
        { id: "d", groups: ["legal"], segment: null, value: null },
      ],
      [50, 90],
      { groups: ["legal", "quote"], segments: ["on_time", "late"] },
    );
    expect(groups.map((g) => [g.key, g.count])).toEqual([
      ["legal", 1],
      ["quote", 3],
      ["budget", 1],
    ]);
    const quote = groups[1];
    expect(quote?.segments).toEqual([
      { key: "on_time", count: 1 },
      { key: "late", count: 2 },
    ]);
    expect(quote?.percentiles).toEqual([
      { p: 50, value: 4 },
      { p: 90, value: 10 },
    ]);
    expect(quote?.under).toEqual([
      { p: 50, count: 2 },
      { p: 90, count: 3 },
    ]);
    expect(quote?.over).toBe(0);
    expect(groups[0]?.percentiles).toEqual([
      { p: 50, value: null },
      { p: 90, value: null },
    ]);
    expect(groups[0]?.under).toEqual([
      { p: 50, count: 0 },
      { p: 90, count: 0 },
    ]);
  });

  it("counts the rows over the highest percentile asked", () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => ({
      id: String(v),
      groups: ["g"],
      segment: null,
      value: v,
    }));
    const [g] = groupItems(items, [50, 75]);
    expect(g?.over).toBe(2);
    expect(overall(items, [50])).toEqual([{ p: 50, value: 5 }]);
  });

  it("steps and names buckets by the calendar", () => {
    expect(nextBucket("2026-10-12", "week")).toBe("2026-10-19");
    expect(nextBucket("2026-01-31", "day")).toBe("2026-02-01");
    expect(nextBucket("2026-12-01", "month")).toBe("2027-01-01");
    // A month from the 31st is the next month's last day, never a day of the month after.
    expect(nextBucket("2026-01-31", "month")).toBe("2026-02-28");
    expect(nextBucket("2026-10-01", "quarter")).toBe("2027-01-01");
    expect(nextBucket("2026-01-01", "year")).toBe("2027-01-01");
    expect(bucketLabel("2026-10-12", "day")).toBe("12 Oct");
    expect(bucketLabel("2026-10-12", "week")).toBe("Week of 12 Oct");
    expect(bucketLabel("2026-09-01", "month")).toBe("Sept 2026");
    expect(bucketLabel("2026-10-01", "quarter")).toBe("Q4 2026");
    expect(bucketLabel("2026-01-01", "year")).toBe("2026");
  });

  it("names every month as the axis writes it", () => {
    const names = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sept",
      "Oct",
      "Nov",
      "Dec",
    ];
    names.forEach((name, i) => {
      expect(bucketLabel(`2026-${String(i + 1).padStart(2, "0")}-01`, "month")).toBe(
        `${name} 2026`,
      );
    });
  });

  it("counts a count's groups with no percentiles, and over the highest of three", () => {
    const items = [5, 1, 9, 3].map((v, i) => ({
      id: String(i),
      groups: ["g"],
      segment: null,
      value: v,
    }));
    const [bars] = groupItems(items, []);
    expect(bars).toMatchObject({ count: 4, percentiles: [], under: [], over: 0 });
    const [three] = groupItems(items, [25, 50, 75]);
    expect(three?.percentiles).toEqual([
      { p: 25, value: 1 },
      { p: 50, value: 3 },
      { p: 75, value: 5 },
    ]);
    expect(three?.over).toBe(1);
  });

  it("takes the overall lines from every timed row, in order, leaving out the untimed", () => {
    const items = [9, null, 1, 5].map((v, i) => ({
      id: String(i),
      groups: ["g"],
      segment: null,
      value: v,
    }));
    expect(overall(items, [50, 90])).toEqual([
      { p: 50, value: 5 },
      { p: 90, value: 9 },
    ]);
  });

  it("holds each row in each of its groups once, and every timed row at or under the top line or over it", async () => {
    const item = fc.record({
      id: fc.uuid(),
      groups: fc.array(fc.constantFrom<string>("a", "b", "c"), { minLength: 1, maxLength: 3 }),
      segment: fc.option(fc.constantFrom("x", "y"), { nil: null }),
      value: fc.option(fc.double({ min: 0, max: 1000, noNaN: true }), { nil: null }),
    });
    await fc.assert(
      fc.property(fc.array(item, { maxLength: 60 }), (items) => {
        const groups = groupItems(items, [50, 90]);
        for (const g of groups) {
          const rows = items.filter((i) => i.groups.includes(g.key));
          expect(g.count).toBe(rows.length);
          expect(g.segments.reduce((n, s) => n + s.count, 0)).toBe(
            rows.filter((r) => r.segment !== null).length,
          );
          const timed = rows.filter((r) => r.value !== null).length;
          const top = g.under.at(-1)?.count ?? 0;
          if (timed) expect(top + g.over).toBe(timed);
          expect((g.under[0]?.count ?? 0) <= top).toBe(true);
        }
      }),
    );
  });

  it("folds a slice by size to its largest keys, a row with none of them into Other, never the empty key", () => {
    const items = [
      { id: "1", groups: ["a", "b"], segment: "x", value: null },
      { id: "2", groups: ["a"], segment: "y", value: null },
      { id: "3", groups: ["c"], segment: "z", value: null },
      { id: "4", groups: ["b", "c"], segment: null, value: null },
      { id: "5", groups: [""], segment: "z", value: null },
      { id: "6", groups: ["d"], segment: "z", value: null },
    ];
    // a, b and c hold two rows each, d one: a tie at the cap breaks by key, so a and b are kept.
    const folded = foldItems(items, { groups: true, segments: true, cap: 2 });
    expect(folded.map((i) => i.groups)).toEqual([
      ["a", "b"],
      ["a"],
      [OTHER_GROUP],
      ["b"],
      [""],
      [OTHER_GROUP],
    ]);
    // z holds three rows, then x and y one each, tied, so x is kept and y is Other.
    expect(folded.map((i) => i.segment)).toEqual(["x", OTHER_GROUP, "z", null, "z", "z"]);
    const groups = groupItems(folded, []);
    expect(groups.find((g) => g.key === OTHER_GROUP)?.count).toBe(2);
    expect(foldItems(items, { groups: false, segments: false, cap: 2 })).toEqual(items);
  });

  it('breaks a tie at the cap in code-point order, as Postgres\' COLLATE "C" does', () => {
    // U+1F600 is above U+FFFF: by UTF-16 code units it would sort before U+E000.
    const items = ["\u{1F600}", "\uE000"].map((k, i) => ({
      id: String(i),
      groups: [k],
      segment: null,
      value: null,
    }));
    const folded = foldItems(items, { groups: true, segments: false, cap: 1 });
    expect(folded.map((i) => i.groups)).toEqual([[OTHER_GROUP], ["\uE000"]]);
  });

  it("names a slice's empty group with a built-in's noun lowercased and an Attribute's name as written", () => {
    expect(emptyGroupName({ name: "Assignee", attribute: false })).toBe("No assignee");
    expect(emptyGroupName({ name: "Cost Center", attribute: true })).toBe("No Cost Center");
  });

  it("says a replay in the rows' own noun, its counts' digits grouped", () => {
    const none = { added: [], unreadable: [], no_longer_match: [], same_numbers: true };
    expect(replaySentence(none, 47, rowNoun("cases"))).toBe(
      "Replayed: same 47 cases, same numbers.",
    );
    expect(replaySentence(none, 1200, rowNoun("cases"))).toBe(
      "Replayed: same 1,200 cases, same numbers.",
    );
    expect(replaySentence({ ...none, same_numbers: false }, 2, rowNoun("time_to_decide"))).toBe(
      "Replayed: the same decisions, but the numbers differ, so how they are counted has changed.",
    );
    expect(
      replaySentence(
        { added: ["c"], unreadable: ["a", "b"], no_longer_match: ["d"], same_numbers: false },
        3,
        rowNoun("cases"),
      ),
    ).toBe(
      "Replayed: 2 cases counted then are not readable now, 1 case no longer matches, and 1 case matches now that did not then.",
    );
    expect(replaySentence({ ...none, unreadable: ["a"] }, 0, rowNoun("draft_outcomes"))).toBe(
      "Replayed: 1 draft counted then is not readable now.",
    );
  });

  it("drills into a value, the empty value, Other, a date bucket, and a fixed segment by a filter", () => {
    const reading = {
      slice: { key: "decided", kind: "instant" as const },
      segment: { key: "returned" },
      bucket: "month" as const,
      timeZone: "America/New_York",
      groups: [{ key: "2026-10-01" }],
      segments: [{ key: "returned" }, { key: "not_returned" }],
    };
    expect(markDrill(reading, { group: "2026-10-01", segment: "returned" })).toEqual({
      and: [
        { not: { field: "decided", op: "before", value: "2026-10-01T04:00:00.000Z" } },
        { field: "decided", op: "before", value: "2026-11-01T04:00:00.000Z" },
        { field: "returned", op: "any_of", value: ["returned"] },
      ],
    });
    const byDate = { ...reading, slice: { key: "attribute:due", kind: "date" as const } };
    expect(markDrill(byDate, { group: "2026-02-01" })).toEqual({
      field: "attribute:due",
      op: "between",
      value: ["2026-02-01", "2026-02-28"],
    });
    const byPerson = {
      ...reading,
      slice: { key: "decided_by", kind: "person" as const },
      bucket: null,
      groups: [{ key: "p1" }, { key: "" }, { key: OTHER_GROUP }],
    };
    expect(markDrill(byPerson, { group: "p1" })).toEqual({
      field: "decided_by",
      op: "any_of",
      value: ["p1"],
    });
    expect(markDrill(byPerson, { group: "" })).toEqual({ field: "decided_by", op: "is_empty" });
    expect(markDrill(byPerson, { group: OTHER_GROUP })).toEqual({
      and: [
        { field: "decided_by", op: "none_of", value: ["p1"] },
        { field: "decided_by", op: "is_not_empty" },
      ],
    });
  });
});
