import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Locator, type Page } from "@playwright/test";

declare global {
  interface Window {
    __policyViolations?: string[];
  }
}

/**
 * No accessibility violation on the page once its finite animations end: fails with each one, by
 * rule and element, under `label` when given.
 */
export async function expectNoAxeViolations(page: Page, label?: string) {
  expect(await violations(page), label).toEqual([]);
}

/** Each accessibility violation on the page once its finite animations end, by rule and element. */
async function violations(page: Page) {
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

/**
 * Scans HTML that runs no script, as the emailed pages and notices are, in a phone-wide context of
 * its own with script on, since axe needs it: no violation and no sideways scroll, in light and
 * dark, and `also` run on each copy.
 */
export async function scanStatic(
  browser: Browser,
  html: string,
  also?: (copy: Page, colorScheme: "light" | "dark") => Promise<void>,
) {
  for (const colorScheme of ["light", "dark"] as const) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme,
      javaScriptEnabled: true,
    });
    try {
      const copy = await context.newPage();
      await copy.setContent(html);
      const scan = await new AxeBuilder({ page: copy })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(scan.violations.map((v) => `${colorScheme} ${v.id}`)).toEqual([]);
      await also?.(copy, colorScheme);
      const wide = await copy.evaluate(() => document.documentElement.scrollWidth);
      expect(wide, `the ${colorScheme} page's width`).toBeLessThanOrEqual(390);
    } finally {
      await context.close();
    }
  }
}

/**
 * Waits two animation frames: what an input's handler started has run and drawn. Enough to show
 * a request was never sent only where the handler would send it at once, never where a timer
 * would.
 */
export const nextFrames = (page: Page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );

/** Whether the page is at a phone's width, where the sidebar is a sheet. */
export const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;

/**
 * The modifier the page takes for a key it hears only with the platform's own (⌘K): Meta where its
 * platform reads as Apple's, by the rule `lib/platform.ts` keeps, else Control. Playwright's
 * ControlOrMeta follows the machine running the test, which an emulated device's client hints need
 * not name; a key the browser handles itself (select all, copy) still takes ControlOrMeta.
 */
export const modifier = (page: Page) =>
  page.evaluate(() => {
    const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData;
    const platform = hinted?.platform || navigator.platform || "";
    return /mac|iphone|ipad/i.test(platform) ? "Meta" : "Control";
  });

/** On a phone the sidebar is a sheet, opened from the page header. */
export async function openSidebar(page: Page) {
  if (phone(page)) await page.getByRole("button", { name: "Toggle sidebar" }).click();
}

/** Opens the Organization's menu at the sidebar's head, the sheet first on a phone. */
export async function openOrganizationMenu(page: Page) {
  await openSidebar(page);
  await page.locator('[data-sidebar="header"] button[aria-haspopup="menu"]').click();
}

/** Goes to Settings as a person does, through the Organization's menu. */
export async function openSettings(page: Page) {
  await openOrganizationMenu(page);
  await page.getByRole("menuitem", { name: "Settings" }).click();
  // Arrived, so what follows acts on the settings page, never on the page it leaves.
  await expect(page).toHaveURL(/\/settings(\/|$)/);
}

/**
 * The settings' navigation, in the sidebar's place while Settings is open (wave 7, SA-13): on a
 * phone the sidebar is a sheet, which the page header's toggle opens first.
 */
export async function settingsNav(page: Page): Promise<Locator> {
  const nav = page.getByRole("navigation", { name: "Settings" });
  if (phone(page) && !(await nav.isVisible()))
    await page.locator("#main").getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(nav).toBeVisible();
  return nav;
}

/** The settings' sections the navigation lists, Back to app left out. */
export const settingsSections = (nav: Locator) => nav.getByRole("listitem").getByRole("link");

/**
 * Opens the settings' first page as the Organization's menu does: from 768 px the first section the
 * reader sees, on a phone the list of every section (SET-X2).
 */
export async function openSettingsAt(page: Page, firstOnDesktop: string) {
  await openSettings(page);
  if (phone(page)) await expect(page).toHaveURL(/\/settings$/);
  else await expect(page).toHaveURL(new RegExp(`/settings/${firstOnDesktop}$`));
}

/**
 * Opens the command palette with Ctrl or Cmd with K on a desktop and by the Search or go to control in
 * `scope`, the page's own header unless named, on a phone, and gives its focused field.
 */
export async function openPalette(page: Page, scope: Page | Locator = page.locator("#main")) {
  if (phone(page)) await scope.getByRole("button", { name: "Search or go to" }).click();
  else await page.keyboard.press(`${await modifier(page)}+k`);
  const field = page.getByRole("combobox", { name: "Search or go to" });
  await expect(field).toBeFocused();
  return field;
}

/**
 * Types `text` into a combobox `field` as a person does at the width shown: into the field itself,
 * or on a phone, where a form's combobox is a button that opens a sheet holding its input (CT-7),
 * into the sheet's input once the button is pressed. Answers the field's own control where it is
 * that button, as its id finds it, none where the field is its input.
 */
export async function typeInCombobox(field: Locator, text: string): Promise<Locator | undefined> {
  const typed = await field.evaluate((el) => el instanceof HTMLInputElement);
  if (typed) {
    await field.fill(text);
    return undefined;
  }
  // The field itself, by its id, since the sheet's input takes its name too while it is open.
  const id = await field.getAttribute("id");
  const control = id ? field.page().locator(`[id="${id}"]`) : field;
  await field.click();
  const input = field
    .page()
    .locator('[data-slot="combobox-content"][data-phone-sheet] input')
    .first();
  await expect(input).toBeVisible();
  await input.fill(text);
  return control;
}

/**
 * Chooses the record named `name` in a record field, its combobox `field`, as a person does: the name
 * typed, the search's answer awaited, and the record taken from the list; the field then shows it,
 * as its value or, a phone's sheeted field, as its button's words.
 */
export async function chooseRecord(field: Locator, name: string) {
  const control = await typeInCombobox(field, name);
  await field.page().getByRole("option", { name, exact: true }).click();
  if (control) await expect(control).toHaveText(name);
  else await expect(field).toHaveValue(name);
}

/**
 * Starts the case the new case page's intake holds, in the Project `slug` names, and waits for its
 * page: the case's id, and its path in the API under `projectId`. A form that submits at the start
 * says Submit request; with no files, it starts a case that asks the starter nothing as it is.
 */
export async function startFromIntake(page: Page, slug: string, projectId: string) {
  await page.getByRole("button", { name: /^(Start case|Submit request)$/ }).click();
  // One command starts, binds and submits, its Checks run before it: up to seconds under load.
  await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/[0-9a-f-]{36}$`), {
    timeout: 30_000,
  });
  const caseId = page.url().split("/").pop() as string;
  return { caseId, casePath: `/api/v1/projects/${projectId}/cases/${caseId}` };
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

/** The toast that says `title`, in the one region toasts show in. */
export const toast = (page: Page, title: string | RegExp) =>
  page.getByRole("region", { name: "Notifications" }).getByRole("dialog", { name: title });

/**
 * Closes a toast at once, as its eight seconds would: a held write is sent now. Its Dismiss is read
 * only once the toast has focus or is hovered, so it is found by its slot.
 */
export const dismiss = async (shown: Locator) => {
  await shown.hover();
  await shown.locator("[data-slot=toast-close]").click();
};

/** Whether a response answers a decision, or its dry run when `dryRun` says so. */
export const isDecide = (url: string, dryRun = false) =>
  /\/decide$/.test(new URL(url).pathname) && url.includes("dry_run") === dryRun;

/**
 * Whether a response answers a case's start, or its dry run when `dryRun` says so. The intake form
 * sends the dry run on intent, so its answer can arrive before the answer to the press that sends.
 */
export const isStart = (method: string, url: string, dryRun = false) =>
  method === "POST" && /\/cases$/.test(new URL(url).pathname) && url.includes("dry_run") === dryRun;

/** The emailed page's decide bar, held at the foot of the screen, where its Outcomes' buttons are. */
export const decideBar = (page: Page) => page.getByRole("group", { name: "Decide" });

/** The address the dev profile's pretend connectors recognize as `source`'s item `id`. */
export const contextFixtureUrl = (source: string, id: string) =>
  `https://context.ofrecord.test/${source}/${encodeURIComponent(id)}`;

/** Opens the Context tab's "+" and chooses one of what it adds: "Paste a link", "Add meeting". */
export async function addToContext(page: Page, act: string) {
  await page.getByRole("button", { name: "Add to the case's context" }).click();
  await page.getByRole("menuitem", { name: act }).click();
}

/**
 * Opens one value's history on a record's page, as a reader does: from the value's menu on a phone,
 * where no clock is drawn, else its clock; gives the history.
 */
export async function openValueHistory(page: Page, label: string) {
  if (phone(page)) {
    await page
      .getByRole("term")
      .filter({ hasText: new RegExp(`^${label}$`) })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "View history" }).click();
  } else await page.getByRole("button", { name: `History of ${label}` }).click();
  return page.getByRole("dialog", { name: `History of ${label}` });
}

/** On a phone the Views are a select; on a desktop, tabs. */
export async function openView(page: Page, name: string) {
  if (phone(page)) {
    await page.getByRole("combobox", { name: "View" }).selectOption({ label: name });
  } else {
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name }).click();
  }
}

/** j from the page puts focus on the first of `rows`, and again on the second, no Tab first. */
export async function stepTwoRows(page: Page, rows: Locator) {
  await page.keyboard.press("j");
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toBeFocused();
}

/**
 * An audit package's Download in `row` once the package is ready, named with the instant it is as
 * of in the reader's zone (wave 7), waited for as long as a render behind other tests' takes.
 */
export async function packageDownload(row: Locator, timeout: number): Promise<Locator> {
  const download = row.getByRole("button", {
    name: /^Download the package as of .*, \d{2}:\d{2}:\d{2} \S+$/,
  });
  await expect(download).toBeVisible({ timeout });
  return download;
}

/** Presses Tab until `matches` holds, at most 60 times, for a test of keyboard use alone. */
export async function tabTo(page: Page, matches: () => Promise<boolean>) {
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press("Tab");
    if (await matches()) return;
  }
  throw new Error("Tab never reached the control.");
}

/**
 * The current saved View's acts: its menu beside its tab on a desktop, or the list's own "…" on a
 * phone, a sheet whose first section is the View's (records-lists part 3, review S9).
 */
export async function viewActs(page: Page, view: string) {
  if (phone(page)) {
    await page.getByRole("button", { name: "Case list actions" }).click();
    return page.getByRole("menu", { name: "Case list actions" }).getByRole("group", { name: view });
  }
  await page
    .getByRole("navigation", { name: "Views" })
    .getByRole("button", { name: `Actions for ${view}` })
    .click();
  return page.getByRole("menu");
}

/** One of a View's acts as `viewActs` opened it: an act, a choice of Visible to, or a check. */
export const viewItem = (
  _page: Page,
  scope: Locator,
  kind: "act" | "choice" | "check",
  name: string,
) =>
  scope.getByRole(
    kind === "act" ? "menuitem" : kind === "choice" ? "menuitemradio" : "menuitemcheckbox",
    { name, exact: true },
  );

/**
 * A long form's error summary has focus, "There is a problem", and its link `problem` focuses
 * `field` (interaction standard IN-5, FM-1).
 */
export async function followSummary(page: Page, problem: string, field: Locator) {
  const summary = page.locator(":focus").getByRole("alert");
  await expect(summary.getByRole("heading", { name: "There is a problem" })).toBeVisible();
  await summary.getByRole("link", { name: problem }).click();
  await expect(field).toBeFocused();
}
