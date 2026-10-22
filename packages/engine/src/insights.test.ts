import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { bucketLabel, burnUp, groupItems, nextBucket, overall, percentile } from "./insights.ts";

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

  it("draws a burn-up from the first bucket to the last, every bucket between, counted from the start", () => {
    const points = burnUp(
      [
        { opened: "2026-09-28", closed: "2026-10-12" },
        { opened: "2026-09-28", closed: null },
        { opened: "2026-10-12", closed: "2026-10-12" },
        { opened: "2026-10-26", closed: null },
      ],
      "week",
      "2026-10-19",
    );
    expect(points).toEqual([
      { key: "2026-09-28", opened: 2, closed: 0 },
      { key: "2026-10-05", opened: 2, closed: 0 },
      { key: "2026-10-12", opened: 3, closed: 2 },
      { key: "2026-10-19", opened: 3, closed: 2 },
    ]);
    expect(burnUp([], "week", "2026-10-19")).toEqual([]);
    expect(burnUp([{ opened: "2000-01-01", closed: null }], "day", "2026-10-19")).toHaveLength(400);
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

  it("draws no burn-up for rows that never opened or closed, and skips a row's missing end", () => {
    expect(burnUp([{ opened: null, closed: null }], "week", "2026-10-19")).toEqual([]);
    expect(
      burnUp(
        [
          { opened: null, closed: "2026-10-12" },
          { opened: "2026-10-05", closed: null },
        ],
        "week",
        "2026-10-12",
      ),
    ).toEqual([
      { key: "2026-10-05", opened: 1, closed: 0 },
      { key: "2026-10-12", opened: 1, closed: 1 },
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
});
