import type { Page } from "@playwright/test";

// The phone layout's checks (wave 7, CMP-12; interaction standard PH-1, PH-2, ZM-1), shared by the
// phone layout spec and by any spec that makes a page's data of its own: no page scrolls sideways,
// the page's name is in view, every control focused is clear of a bar held at the screen's foot or
// top, and the page's sections read in the order they stand.

/** Whether the page scrolls sideways, and by how much. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth > window.innerWidth + 1
      ? [`scrolls sideways: ${root.scrollWidth} over ${window.innerWidth}`]
      : [];
  });

/** Whether the page's name, the breadcrumb's page or a heading, is in view and not cut away. */
const named = (page: Page) =>
  page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('#main header [aria-current="page"], #main h1'),
    ].some((el) => {
      const box = el.getBoundingClientRect();
      return el.checkVisibility() && box.width >= 24 && box.right <= window.innerWidth + 1;
    })
      ? []
      : ["the page's name is not in view"],
  );

/**
 * Every control of the page, focused, is clear of every bar held at the screen's foot or top (the
 * tab bar, a page's own bar, the Inbox's bar on a case), as WCAG 2.4.11 asks: each one, not the
 * last few, since a bar at the top covers the first controls as one at the foot covers the last.
 */
const underBars = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const bars = [
      ...document.querySelectorAll<HTMLElement>(
        "[data-sticky-bar], [data-tab-bar], [data-sticky-top]",
      ),
    ].filter((bar) => bar.checkVisibility());
    if (!bars.length) return found;
    const controls = [
      ...document.querySelectorAll<HTMLElement>(
        '#main a[href], #main button:not([disabled]), #main input:not([type="hidden"]), #main select, #main textarea',
      ),
    ].filter((el) => el.checkVisibility() && !bars.some((bar) => bar.contains(el)));
    for (const control of controls) {
      control.focus();
      const box = control.getBoundingClientRect();
      const covered = bars.some((bar) => {
        const edge = bar.getBoundingClientRect();
        return box.bottom > edge.top + 1 && box.top < edge.bottom - 1;
      });
      if (covered)
        found.push(`a focused control is under a bar: ${control.outerHTML.slice(0, 80)}`);
      control.blur();
    }
    window.scrollTo(0, 0);
    return found;
  });

/**
 * The page's sections in the order they stand (WCAG 1.3.2): each heading shown in `#main` begins
 * at or below the one before it in the reading order, so nothing a phone stacks reads out of turn.
 * Side by side, as on a desktop, a heading may sit level with the one before it.
 */
const sectionsInOrder = (page: Page) =>
  page.evaluate(() => {
    const headings = [...document.querySelectorAll<HTMLElement>("#main h1, #main h2, #main h3")]
      .filter((h) => h.checkVisibility() && !h.closest('[role="dialog"], [inert]'))
      .map((h) => ({
        text: (h.textContent ?? "").trim().slice(0, 40),
        top: h.getBoundingClientRect().top,
      }));
    const found: string[] = [];
    // The page's own heading leads what the page reads (WCAG 2.4.6): no section above its name.
    const first = headings[0];
    const named = [...document.querySelectorAll<HTMLElement>("#main h1")].find((h) =>
      h.checkVisibility(),
    );
    if (named && first && first.text !== (named.textContent ?? "").trim().slice(0, 40))
      found.push(`"${first.text}" stands before the page's heading`);
    for (let i = 1; i < headings.length; i++) {
      const [was, now] = [headings[i - 1], headings[i]] as [
        (typeof headings)[0],
        (typeof headings)[0],
      ];
      if (now.top < was.top - 1)
        found.push(`"${now.text}" stands above "${was.text}", read after it`);
    }
    return found;
  });

/** What a page breaks at the width shown, as sentences, none when it holds. */
export const layoutProblems = async (page: Page) => [
  ...(await sideways(page)),
  ...(await named(page)),
  ...(await sectionsInOrder(page)),
  ...(await underBars(page)),
];
