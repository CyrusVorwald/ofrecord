import type { Page } from "@playwright/test";

declare global {
  interface Window {
    __layoutShift?: number;
  }
}

/**
 * The cumulative layout shift of a route's load (interaction standard ST-4): `go` navigates, then
 * the measure waits until the page is ready, loaded and nothing marked busy, and 2 s more,
 * summing every shift that no input caused. It never waits for the network to go quiet: the event
 * stream stays open as long as the page lives.
 */
export async function measureCls(page: Page, go: () => Promise<void>) {
  await page.addInitScript(() => {
    window.__layoutShift = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
      })[])
        if (!entry.hadRecentInput) window.__layoutShift = (window.__layoutShift ?? 0) + entry.value;
    }).observe({ type: "layout-shift", buffered: true });
  });
  await go();
  await page.waitForLoadState("load");
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'));
  await page.waitForTimeout(2000);
  return page.evaluate(() => window.__layoutShift ?? 0);
}
