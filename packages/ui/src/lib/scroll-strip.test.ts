import { describe, expect, it } from "vitest";
import { itemInView, overflowEdges, wholeIn } from "./scroll-strip.ts";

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

describe("itemInView", () => {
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
    itemInView(end, tab(end, 600));
    expect(end.scrollLeft).toBe(600 + 80 + 32 - 300);
    const start = strip(400);
    itemInView(start, tab(start, 100));
    expect(start.scrollLeft).toBe(68);
    const shown = strip(0);
    itemInView(shown, tab(shown, 100));
    expect(shown.scrollLeft).toBe(0);
    // Right to left, `scrollLeft` counts down from 0: a tab past the start's edge is brought in.
    const rtl = strip(-400);
    itemInView(rtl, tab(rtl, -500));
    expect(rtl.scrollLeft).toBe(-532);
    expect(overflowEdges({ scrollLeft: -100, scrollWidth: 500, clientWidth: 300 })).toEqual({
      start: true,
      end: true,
    });
    const fits = strip(0, 300);
    itemInView(fits, tab(fits, 600));
    expect(fits.scrollLeft).toBe(0);
  });

  it("brings a pressed tab just inside, with no room for the fade, as GitHub's tabs move (review m6)", () => {
    const end = strip(0);
    itemInView(end, tab(end, 260), true);
    expect(end.scrollLeft).toBe(260 + 80 - 300);
  });
});

describe("wholeIn", () => {
  const room = {
    getBoundingClientRect: () => ({ left: 100, right: 400 }),
  } as unknown as HTMLElement;
  const at = (left: number, right: number) =>
    ({ getBoundingClientRect: () => ({ left, right }) }) as unknown as HTMLElement;
  it("says whether a tab shows whole inside the strip, a pixel's rounding aside", () => {
    expect(wholeIn(room, at(100, 400))).toBe(true);
    expect(wholeIn(room, at(99.6, 300))).toBe(true);
    expect(wholeIn(room, at(350, 420))).toBe(false);
  });
});
