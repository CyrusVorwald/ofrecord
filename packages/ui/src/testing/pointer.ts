import { expect } from "vitest";
import { page } from "vitest/browser";

/**
 * Sizes the page to `width` by 768 and asserts what the test stands on: the pointer the project
 * emulates and the width the stylesheet reads, so a project that lost its touch emulation, or a
 * viewport that did not take, fails here rather than passing for the wrong reason.
 */
export async function pointerAt(pointer: "coarse" | "fine", width: number) {
  await page.viewport(width, 768);
  expect(window.matchMedia(`(pointer: ${pointer})`).matches).toBe(true);
  expect(window.innerWidth).toBe(width);
  expect(window.matchMedia("(width >= 48rem)").matches).toBe(width >= 768);
}

/** A tablet's width, an iPad's in landscape to the nearest test size. */
export const TABLET = 1024;

/** A phone's width, the touch project's own. */
export const PHONE = 390;

/** Once every animation on the page that ends has ended: a layer measured at its full size. */
export async function settled() {
  await Promise.allSettled(
    document
      .getAnimations()
      .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
      .map((a) => a.finished),
  );
}
