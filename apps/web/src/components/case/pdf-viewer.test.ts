import { describe, expect, it } from "vitest";
import { baseLayerScale, mergeLineRects } from "./pdf-viewer";

describe("the layer under the tiles", () => {
  it("is drawn at the zoom, up to 1, for a page of ordinary size", () => {
    const letter = { width: 612, height: 792 };
    expect(baseLayerScale(letter, 0.5)).toBe(0.5);
    expect(baseLayerScale(letter, 4)).toBe(1);
  });

  it("stays within four megapixels for a huge page", () => {
    const huge = { width: 14_400, height: 14_400 };
    const scale = baseLayerScale(huge, 1);
    expect(huge.width * scale * (huge.height * scale)).toBeLessThanOrEqual(4_000_000);
    expect(scale).toBeGreaterThan(0.13);
  });
});

const rect = (x: number, y: number, width: number, height = 10) => ({
  origin: { x, y },
  size: { width, height },
});

describe("the active match's outline", () => {
  it("joins the runs of glyphs beside each other on one line", () => {
    expect(mergeLineRects([rect(10, 100, 20), rect(30, 100.5, 15), rect(47, 99.5, 30)])).toEqual([
      { origin: { x: 10, y: 99.5 }, size: { width: 67, height: 11 } },
    ]);
  });

  it("keeps each line of a match that wraps apart", () => {
    const merged = mergeLineRects([rect(400, 100, 60), rect(10, 112, 40)]);
    expect(merged).toEqual([rect(400, 100, 60), rect(10, 112, 40)]);
  });

  it("keeps apart runs side by side but on lines closer than a line's height", () => {
    expect(mergeLineRects([rect(10, 100, 20), rect(30, 107, 20)])).toEqual([
      rect(10, 100, 20),
      rect(30, 107, 20),
    ]);
  });

  it("keeps apart runs on one line with a gap between them wider than a letter", () => {
    expect(mergeLineRects([rect(10, 100, 20), rect(80, 100, 20)])).toHaveLength(2);
  });

  it("joins runs given out of order", () => {
    expect(mergeLineRects([rect(30, 100, 15), rect(10, 100, 20)])).toEqual([rect(10, 100, 35)]);
  });
});
