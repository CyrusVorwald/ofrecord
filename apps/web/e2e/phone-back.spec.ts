import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures.ts";
import { openPalette } from "./support/page.ts";

/**
 * On a phone, Back closes every layer and leaves the page as it was (interaction standard CT-7,
 * final review S1): each kind of layer opens with a history entry of its own on the same address,
 * so Back closes it, the address and the page stay, and what a form's dialog holds is kept. One
 * module holds every entry (packages/ui/src/lib/layer-history.ts), so a navigation from an open
 * layer takes the layer's entry's place, and Back from where it went returns to the page at once.
 */

/** The browser's Back, as a phone's back gesture sends it. */
const back = (page: Page) => page.evaluate(() => window.history.back());

/** Where the tab is in its history: the router's index of the current entry. */
const position = (page: Page) =>
  page.evaluate(() => (window.history.state as { __TSR_index?: number } | null)?.__TSR_index);

/** How many entries the tab holds. */
const entries = (page: Page) => page.evaluate(() => window.history.length);

/**
 * Presses Back with `layer` open: it closes, and the page is still at `address`, at the same place
 * in the tab's history as before the layer opened (`at`), so the Back was the layer's own.
 */
async function backCloses(page: Page, layer: Locator, address: string, at?: number) {
  await expect(layer).toBeVisible();
  await back(page);
  await expect(layer).toBeHidden();
  expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(address);
  if (at !== undefined) await expect.poll(() => position(page)).toBe(at);
}

const here = (page: Page) => new URL(page.url()).pathname + new URL(page.url()).search;

// Back closes a layer on a phone; the desktop's layers keep their own, so every test here is the
// phone's.
test.describe("Back on a phone", { tag: "@phone" }, () => {
  test("Back closes each kind of layer on a case and its list, and then leaves the page", async ({
    page,
    adminAtReviews: driven,
  }) => {
    test.slow();
    const list = "/projects/purchasing/cases";
    const casePage = `/projects/purchasing/cases/${driven.caseId}`;
    await page.goto(list);
    await page.goto(casePage);
    await expect(page.getByRole("button", { name: "Case actions" })).toBeVisible();
    const atCase = await position(page);
    const held = await entries(page);

    // A menu's sheet.
    const actions = page.getByRole("button", { name: "Case actions" });
    await actions.click();
    await backCloses(page, page.getByRole("menu"), casePage, atCase);

    // A form's dialog, a full-height sheet: Back closes it and keeps what was typed.
    const openAdd = async () => {
      await actions.click();
      await page.getByRole("menuitem", { name: "Add step" }).click();
    };
    await openAdd();
    const add = page.getByRole("dialog", { name: "Add step" });
    // A process that offers steps to add asks which first; a new one is named.
    const which = add.getByRole("combobox", { name: "Step" });
    if (await which.isVisible()) await which.selectOption({ label: "A new step" });
    await add.getByRole("textbox", { name: "Name" }).fill("Kept through Back");
    await backCloses(page, add, casePage);
    await openAdd();
    await expect(add.getByRole("textbox", { name: "Name" })).toHaveValue("Kept through Back");
    await add.getByRole("button", { name: "Cancel" }).click();
    await expect(add).toBeHidden();

    // An act anchored to its control, a bottom sheet on a phone.
    await page.goto(`${casePage}?tab=context`);
    const context = `${casePage}?tab=context`;
    await page.getByRole("button", { name: "Add to the case's context" }).click();
    await page.getByRole("menuitem", { name: "Paste a link" }).click();
    await backCloses(page, page.getByRole("dialog", { name: "Paste a link" }), context);

    // A side panel: the assistant's conversation.
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await backCloses(
      page,
      page.getByRole("dialog", { name: `Ask about Case ${driven.caseNumber}` }),
      context,
    );

    // The palette.
    const atContext = await position(page);
    await openPalette(page);
    await backCloses(
      page,
      page.getByRole("dialog", { name: /Search or go to|Command/ }),
      context,
      atContext,
    );
    // Six layers opened and closed left no entry of their own: the tab holds the context's address
    // and, ahead of it, only the last layer's popped entry, as any Back leaves one to go Forward to.
    expect(await entries(page)).toBeLessThanOrEqual(held + 2);

    // The list: a row's long press opens its menu as a sheet, and the filter's list is a sheet too.
    await page.goto(list);
    const row = page.getByRole("link", { name: new RegExp(`Case ${driven.caseNumber}\\b`) });
    await row.dispatchEvent("contextmenu");
    await backCloses(page, page.getByRole("menu"), list);
    await page.getByRole("combobox", { name: "Filter" }).click();
    await backCloses(page, page.getByRole("listbox", { name: "Filters" }), list);

    // Nothing open, Back leaves the page for the one before it.
    await back(page);
    await expect.poll(() => here(page)).not.toBe(list);
  });

  test("a question asked first closes by Back, and a layer that navigates returns to the page in one Back", async ({
    page,
    signedIn,
  }) => {
    await signedIn("admin");
    await page.goto("/settings/profile");
    const atProfile = await position(page);
    await page.getByRole("button", { name: "Sign out of other sessions" }).click();
    await backCloses(page, page.getByRole("alertdialog"), "/settings/profile", atProfile);

    // The palette goes somewhere: its entry gives way to the place, so one Back returns here.
    const field = await openPalette(page);
    await field.fill("My work");
    await page
      .getByRole("option", { name: /My work/ })
      .first()
      .click();
    await expect.poll(() => here(page)).toBe("/work");
    // Its entry took the palette's place: the place is the very next entry after the page.
    expect(await position(page)).toBe((atProfile ?? 0) + 1);
    await back(page);
    await expect.poll(() => here(page)).toBe("/settings/profile");
    await expect(page.getByRole("dialog")).toBeHidden();
    expect(await position(page)).toBe(atProfile);
  });
});
