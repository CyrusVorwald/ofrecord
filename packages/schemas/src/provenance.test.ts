import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { respan, type Span } from "./provenance.ts";

const model = (end: number): Span[] => [{ start: 0, end, by: "model" }];

/** The rule one code unit at a time: the shared ends keep their writer, the rest is the person's. */
function byCodeUnit(before: string, after: string, spans: readonly Span[]): Span[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  )
    end++;
  const writerAt = (i: number) => spans.find((s) => i >= s.start && i < s.end)?.by ?? "person";
  const out: Span[] = [];
  for (let i = 0; i < after.length; i++) {
    const who =
      i < start
        ? writerAt(i)
        : i >= after.length - end
          ? writerAt(i - after.length + before.length)
          : "person";
    const last = out.at(-1);
    if (last && last.by === who) last.end = i + 1;
    else out.push({ start: i, end: i + 1, by: who });
  }
  return out;
}

/** Spans that tile a text of `length`, the writer changing at each true cut. */
function tiling(length: number, cuts: readonly boolean[]): Span[] {
  const spans: Span[] = [];
  for (let i = 0; i < length; i++) {
    const last = spans.at(-1);
    const by = cuts[i] ? (last?.by === "model" ? "person" : "model") : (last?.by ?? "model");
    if (last && last.by === by) last.end = i + 1;
    else spans.push({ start: i, end: i + 1, by });
  }
  return spans;
}

describe("respan", () => {
  it("keeps the writer of the shared start and end, and gives the person the middle", () => {
    expect(respan("Fine.", "Fine by me.", model(5))).toEqual([
      { start: 0, end: 4, by: "model" },
      { start: 4, end: 10, by: "person" },
      { start: 10, end: 11, by: "model" },
    ]);
  });

  it("gives the person text no span covered", () => {
    expect(respan("Fine", "Fine.", [])).toEqual([{ start: 0, end: 5, by: "person" }]);
  });

  it("keeps a passage that is part each, and shifts what follows an edit", () => {
    const before = [
      { start: 0, end: 4, by: "model" as const },
      { start: 4, end: 7, by: "person" as const },
    ];
    expect(respan("Fine me", "Fine, me", before)).toEqual([
      { start: 0, end: 4, by: "model" },
      { start: 4, end: 8, by: "person" },
    ]);
  });

  it("answers no spans for an emptied text", () => {
    expect(respan("Fine.", "", model(5))).toEqual([]);
  });

  // Offsets are UTF-16 code units, as String.length and an editor's selection count them, so a
  // character outside the Basic Multilingual Plane counts two.
  it("counts a surrogate pair as two code units, at the start, in the middle and at the end", () => {
    expect(respan("😀 model text", "😀 model text!", model(13))).toEqual([
      { start: 0, end: 13, by: "model" },
      { start: 13, end: 14, by: "person" },
    ]);
    expect(respan("model text", "😀model text", model(10))).toEqual([
      { start: 0, end: 2, by: "person" },
      { start: 2, end: 12, by: "model" },
    ]);
    expect(respan("model text", "model 😀text", model(10))).toEqual([
      { start: 0, end: 6, by: "model" },
      { start: 6, end: 8, by: "person" },
      { start: 8, end: 12, by: "model" },
    ]);
    expect(respan("model text", "model text😀", model(10))).toEqual([
      { start: 0, end: 10, by: "model" },
      { start: 10, end: 12, by: "person" },
    ]);
  });

  it("tiles the text after any edit, with no gap or overlap, one code unit at a time", async () => {
    const text = fc.string({ unit: "binary", maxLength: 12 });
    await fc.assert(
      fc.property(text, text, fc.array(fc.boolean(), { maxLength: 12 }), (before, after, cuts) => {
        const spans = tiling(before.length, cuts);
        const out = respan(before, after, spans);
        // The one-unit-at-a-time rule tiles the text by construction, so matching it is tiling it.
        expect(out).toEqual(byCodeUnit(before, after, spans));
        expect(out.at(-1)?.end ?? 0).toBe(after.length);
      }),
    );
  });
});
