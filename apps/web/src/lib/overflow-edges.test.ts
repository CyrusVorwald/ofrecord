import { describe, expect, it } from "vitest";
import { overflowEdges, tabInView } from "./overflow-edges";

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

describe("tabInView", () => {
  /** A strip 300 wide over 800 of tabs, scrolled to `scrollLeft`, and a tab at `left` of it. */
  const strip = (scrollLeft: number, scrollWidth = 800) =>
    ({
      scrollLeft,
      scrollWidth,
      clientWidth: 300,
      getBoundingClientRect: () => ({ left: 100 }),
    }) as unknown as HTMLElement;
  const tab = (strip: HTMLElement, left: number, width = 80) =>
    ({
      getBoundingClientRect: () => ({ left: 100 + left - strip.scrollLeft, width }),
    }) as unknown as HTMLElement;

  it("scrolls the strip alone, the least it takes, clear of the fade, and only when it overflows", () => {
    const end = strip(0);
    tabInView(end, tab(end, 600));
    expect(end.scrollLeft).toBe(600 + 80 + 32 - 300);
    const start = strip(400);
    tabInView(start, tab(start, 100));
    expect(start.scrollLeft).toBe(68);
    const shown = strip(0);
    tabInView(shown, tab(shown, 100));
    expect(shown.scrollLeft).toBe(0);
    const fits = strip(0, 300);
    tabInView(fits, tab(fits, 600));
    expect(fits.scrollLeft).toBe(0);
  });
});
