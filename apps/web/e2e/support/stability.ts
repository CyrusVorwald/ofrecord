import { expect, type Locator, type Page } from "@playwright/test";

// Nothing moves under the pointer or the focus (interaction standard ST-1): the measure is taken
// across the page before and after an act, two animation frames apart. Every spec runs with
// reduced motion, so an overlay needs no wait of its own.

/** What ST-1 counts: every control in the page, outside an overlay and outside the control acted on. */
const COUNTED =
  'button, a[href], input, select, textarea, [role="button"], [role="tab"], [role="option"], [tabindex]';
const OVERLAYS =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="popover-content"], [data-slot="tooltip-content"], [data-sonner-toaster], [data-slot="toast"]';

/** A control's box, by a path that finds the same element again. */
interface Box {
  path: string;
  top: number;
  left: number;
  width: number;
  height: number;
}

/** Every counted control's box, the acted-on control's own inside it left out. */
function measure(acted: Locator): Promise<{ boxes: Box[]; actedBottom: number }> {
  return acted.evaluate(
    (target, [counted, overlays]) => {
      const pathOf = (el: Element): string => {
        const parts: string[] = [];
        for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) {
          const parent: Element | null = at.parentElement;
          const index = parent ? Array.prototype.indexOf.call(parent.children, at) : 0;
          parts.unshift(`${at.tagName}:${index}${at.id ? `#${at.id}` : ""}`);
        }
        return parts.join(">");
      };
      const boxes = Array.from(document.querySelectorAll(counted))
        .filter((el) => !target.contains(el) && !el.closest(overlays))
        .filter((el) => el.getClientRects().length > 0)
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { path: pathOf(el), top: r.top, left: r.left, width: r.width, height: r.height };
        });
      return { boxes, actedBottom: target.getBoundingClientRect().bottom };
    },
    [COUNTED, OVERLAYS] as const,
  );
}

const frames = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

/** How an act is made on the control: hover, focus, or a press held down, released after the measure. */
export type StillAct = "hover" | "focus" | "press";

/**
 * Asserts nothing moved more than `tolerance` px when `act` was made on `control`: for hover and
 * focus nothing anywhere, for a press nothing but what lies wholly below the control (ST-1). Returns
 * what moved, for a message.
 */
export async function expectStill(
  page: Page,
  control: Locator,
  act: StillAct,
  { tolerance = 0.5 }: { tolerance?: number } = {},
) {
  // In view first, so the act itself scrolls nothing, and settled: a strip still scrolling its
  // current tab into view is the page arriving, not the act.
  await control.scrollIntoViewIfNeeded();
  let before = await measure(control);
  for (let i = 0; i < 20; i++) {
    await frames(control.page());
    const again = await measure(control);
    if (JSON.stringify(again) === JSON.stringify(before)) break;
    before = again;
  }
  if (act === "hover") await control.hover();
  else if (act === "focus") await control.focus();
  else {
    const box = await control.boundingBox();
    if (!box) throw new Error("The control is not on screen.");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
  }
  await frames(page);
  const after = new Map((await measure(control)).boxes.map((b) => [b.path, b]));
  if (act === "press") await page.mouse.up();
  const moved = before.boxes
    .filter((b) => act !== "press" || b.top < before.actedBottom)
    .flatMap((b) => {
      const a = after.get(b.path);
      if (!a) return [];
      const shift = Math.max(Math.abs(a.top - b.top), Math.abs(a.left - b.left));
      return shift > tolerance ? [`${b.path} moved ${shift.toFixed(1)} px`] : [];
    });
  expect(moved, `what moved when the control was ${act === "press" ? "pressed" : act}ed`).toEqual(
    [],
  );
}

/** `expectStill` for hover, focus and a press on each control in `region`. */
export async function expectStillOnEach(page: Page, region: Locator) {
  const controls = await region.locator(COUNTED).all();
  for (const control of controls) {
    if (!(await control.isVisible())) continue;
    for (const act of ["hover", "focus", "press"] as const) await expectStill(page, control, act);
    await page.keyboard.press("Escape");
  }
}

/** A box's top and height, to compare one element before and after an act within `tolerance` px. */
export async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("The element is not on screen.");
  return box;
}

/** Asserts `locator` is where `was` says, within 1 px, as the inline-reveal check holds a trigger and the row below it. */
export async function expectInPlace(locator: Locator, was: { x: number; y: number }, what: string) {
  const now = await boxOf(locator);
  expect(Math.abs(now.y - was.y), `${what} moved down`).toBeLessThanOrEqual(1);
  expect(Math.abs(now.x - was.x), `${what} moved sideways`).toBeLessThanOrEqual(1);
}
