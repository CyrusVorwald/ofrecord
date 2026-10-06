import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

declare global {
  interface Window {
    __policyViolations?: string[];
  }
}

/** Each accessibility violation on the page once its finite animations end, by rule and element. */
export async function axe(page: Page) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished),
    ),
  );
  // Base UI's focus guards, tabbable and hidden from assistive technology, and an open popup it
  // portals to the body, outside every landmark, are its design, not the page's (DECISIONS.md).
  const scan = await new AxeBuilder({ page }).exclude("[data-base-ui-focus-guard]").analyze();
  const portalled = await page.evaluate(
    (targets) =>
      targets.map((target) => !!document.querySelector(target)?.closest("[data-base-ui-portal]")),
    scan.violations.flatMap((v) => v.nodes.map((n) => String(n.target[0]))),
  );
  let at = 0;
  return scan.violations.flatMap((v) => {
    const nodes = v.nodes.filter(() => !(portalled[at++] && v.id === "region"));
    return nodes.length ? [`${v.id}: ${nodes.map((n) => n.target).join(", ")}`] : [];
  });
}

/** Whether the page is at a phone's width, where the sidebar is a sheet. */
export const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;

/** On a phone the sidebar is a sheet, opened from the page header. */
export async function openSidebar(page: Page) {
  if (phone(page)) await page.getByRole("button", { name: "Toggle sidebar" }).click();
}

/**
 * Opens the command palette with Ctrl or Cmd with K on a desktop and by the Go to control in
 * `scope` on a phone, and gives its focused field.
 */
export async function openPalette(page: Page, scope: Page | Locator = page) {
  if (phone(page)) await scope.getByRole("button", { name: "Go to" }).click();
  else await page.keyboard.press("ControlOrMeta+k");
  const field = page.getByRole("combobox", { name: "Go to" });
  await expect(field).toBeFocused();
  return field;
}

/** Records what the page's Content Security Policy refuses, from before any of its scripts run. */
export function watchPolicy(page: Page) {
  return page.addInitScript(() => {
    window.__policyViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policyViolations?.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

export const policyViolations = (page: Page) =>
  page.evaluate(() => window.__policyViolations ?? []);
