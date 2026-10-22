import { describe, expect, it } from "vitest";
import { overflowEdges } from "./overflow-edges";

describe("overflowEdges", () => {
  it("says which edges hide content, a pixel's rounding aside", () => {
    expect(overflowEdges({ scrollLeft: 0, scrollWidth: 300, clientWidth: 300 })).toEqual({
      start: false,
      end: false,
    });
    expect(overflowEdges({ scrollLeft: 0, scrollWidth: 500, clientWidth: 300 })).toEqual({
      start: false,
      end: true,
    });
    expect(overflowEdges({ scrollLeft: 100, scrollWidth: 500, clientWidth: 300 })).toEqual({
      start: true,
      end: true,
    });
    expect(overflowEdges({ scrollLeft: 199.5, scrollWidth: 500, clientWidth: 300 })).toEqual({
      start: true,
      end: false,
    });
  });
});
