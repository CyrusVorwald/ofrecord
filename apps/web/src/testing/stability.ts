import { expect, screen, userEvent, waitFor, within } from "storybook/test";

// The story version of e2e/support/stability.ts's `expectStill` (interaction standard ST-1). It
// catches what React's handlers change only: `userEvent` dispatches synthetic events, which never
// set CSS `:hover`, so a row that grows by a `hover:` class passes here and fails the e2e.

const COUNTED =
  'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="option"], [tabindex]';
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"]';

const boxes = (control: Element) =>
  new Map(
    Array.from(document.querySelectorAll(COUNTED))
      .filter((el) => !control.contains(el) && !el.closest(OVERLAYS) && el.getClientRects().length)
      .map((el) => [el, el.getBoundingClientRect()] as const),
  );

const frames = () =>
  new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

/**
 * Asserts that hovering, focusing or pressing `control` moved nothing on the page by more than half
 * a pixel; a press may move what lies wholly below the control. A layer it opens is an overlay and
 * is not counted.
 */
export async function expectStill(control: HTMLElement, act: "hover" | "focus" | "press") {
  const before = boxes(control);
  const bottom = control.getBoundingClientRect().bottom;
  if (act === "hover") await userEvent.hover(control);
  else if (act === "focus") control.focus();
  else await userEvent.click(control);
  await frames();
  const after = boxes(control);
  const moved = [...before]
    .filter(([, box]) => act !== "press" || box.top < bottom)
    .flatMap(([el, box]) => {
      const now = after.get(el);
      if (!now) return [];
      const shift = Math.max(Math.abs(now.top - box.top), Math.abs(now.left - box.left));
      return shift > 0.5 ? [`${el.tagName} ${el.textContent?.slice(0, 40)} moved ${shift} px`] : [];
    });
  await expect(moved).toEqual([]);
}

/**
 * A layer, or anything in one, once its opening has settled: shown, and every animation on the
 * page that ends finished, so a single `toBeVisible()` after it never reads a layer still fading
 * in (a story run under load reads it at opacity 0), and its boxes are measured at their full size.
 */
export async function settled(layer: HTMLElement) {
  await waitFor(() => expect(layer).toBeVisible());
  await Promise.allSettled(
    document
      .getAnimations()
      .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
      .map((a) => a.finished),
  );
  return within(layer);
}

/** The layer of `role` (and `name`) shown over the page, once its opening has settled. */
export async function layerShown(role: "dialog" | "alertdialog", name?: string) {
  const layer = await screen.findByRole(role, name === undefined ? {} : { name });
  await settled(layer);
  return within(layer);
}

/**
 * Presses `opener` and returns the layer it opens, once settled, after asserting it is a bottom
 * sheet: its foot on the screen's foot (interaction standard CT-7). For a story at phone width.
 */
export async function openSheet(
  opener: HTMLElement,
  role: "dialog" | "alertdialog",
  name?: string,
) {
  await userEvent.click(opener);
  const sheet = await screen.findByRole(role, name === undefined ? {} : { name });
  await settled(sheet);
  await waitFor(() =>
    expect(Math.round(sheet.getBoundingClientRect().bottom)).toBe(window.innerHeight),
  );
  return sheet;
}

/**
 * Asserts that a layer's title keeps clear of its Close, however it wraps: neither the words as they
 * fell nor the box they may fill reaches it.
 */
export async function expectTitleClearOf(heading: HTMLElement, control: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(heading);
  const close = control.getBoundingClientRect();
  const clear = (box: DOMRect) =>
    box.right <= close.left ||
    close.right <= box.left ||
    box.bottom <= close.top ||
    close.bottom <= box.top;
  await expect([...range.getClientRects()].every(clear)).toBe(true);
  await expect(clear(heading.getBoundingClientRect())).toBe(true);
}

/**
 * Asserts a story stands where it says: under a coarse pointer (the "stories touch" project) and
 * `width` wide, so a project that lost its touch emulation, or a layout width the emulated device
 * changed, fails here rather than passing for the wrong reason.
 */
export async function expectCoarse(width: number) {
  await expect(window.matchMedia("(pointer: coarse)").matches).toBe(true);
  await expect(window.innerWidth).toBe(width);
}

/** Asserts a layer's Close is the touch size, 44 by 44. */
export async function expectTouchClose(close: HTMLElement) {
  const { width, height } = close.getBoundingClientRect();
  await expect([Math.round(width), Math.round(height)]).toEqual([44, 44]);
}
