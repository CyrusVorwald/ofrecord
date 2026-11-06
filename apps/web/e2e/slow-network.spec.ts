import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures.ts";
import { openSidebar } from "./support/page.ts";

/**
 * Chrome DevTools' Fast 3G: 562.5 ms of latency, 1.44 Mbps down, and 675 kbps up, the network the
 * parity audit found the case list failing on.
 */
async function fast3g(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 562.5,
    downloadThroughput: (1.44 * 1024 * 1024) / 8,
    uploadThroughput: (675 * 1024) / 8,
  });
}

test("on a slow network, going from My work to the cases loads them", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(90_000);
  await signedIn("approver");
  const failures: string[] = [];
  page.on("console", (message) => {
    if (/CancelledError|Error in route match/.test(message.text())) failures.push(message.text());
  });
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await fast3g(page);
  // A read the loader waits on, cancelled as a part of the page that watched it unmounted while the
  // route suspended, used to show the page's error (the parity audit, 4 of 4 on Fast 3G).
  await openSidebar(page);
  await page.getByRole("navigation").getByRole("link", { name: "Cases" }).first().click();
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases/);
  await expect(page.getByRole("heading", { name: "Cases", level: 1 })).toBeAttached({
    timeout: 30_000,
  });
  // The header counts the cases once the list is read.
  await expect(page.getByText(/^\d+ cases?$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("The cases could not be loaded")).toHaveCount(0);
  expect(failures).toEqual([]);
});

test("under reduced motion nothing animates while a page loads, the loading bar included", async ({
  page,
  signedIn,
}) => {
  // Every project runs with reduced motion (playwright.config.ts); the bar shows after a second.
  await signedIn("approver");
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  // The cases' read is held until the bar has been looked at.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/projects\/[^/]+\/cases(\?|$)/, async (route) => {
    await held;
    await route.continue();
  });
  let running: number;
  try {
    await openSidebar(page);
    await page.getByRole("navigation").getByRole("link", { name: "Cases" }).first().click();
    await expect(page.getByRole("progressbar", { name: "Loading the page" })).toBeVisible();
    // Two frames, so an animation the bar starts has begun to run.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    running = await page.evaluate(
      () => document.getAnimations().filter((a) => a.playState === "running").length,
    );
  } finally {
    release();
  }
  expect(running).toBe(0);
  await expect(page.getByRole("heading", { name: "Cases", level: 1 })).toBeAttached();
});
