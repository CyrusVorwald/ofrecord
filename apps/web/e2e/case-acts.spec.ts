import type { Page, Route } from "@playwright/test";
import { expect, marker, test } from "./support/fixtures.ts";
import { openPalette, phone } from "./support/page.ts";
import { driveToReviews } from "./support/purchase.ts";

/**
 * A case's own act forms (Add step, Close case, Reassign) are layers whose open state is the
 * address's `act` (docs/client-architecture.md, Changing a case's route). Two promises they keep
 * (eow-d review M1, M4): what was typed on one case never opens on another the page moves to,
 * and Back while the command is out leaves the form open, its act back in the address.
 */

const casePage = (caseId: string) => `/projects/purchasing/cases/${caseId}`;

/** Opens a case's Add step from its menu. */
async function addStep(page: Page) {
  await page.getByRole("button", { name: "Case actions" }).click();
  await page.getByRole("menuitem", { name: "Add step" }).click();
  return page.getByRole("dialog", { name: "Add step" });
}

/**
 * Presses `act` once it may be pressed, waits until its command is out (held by `held`), then
 * presses Back as a phone's gesture does.
 */
async function sendThenBack(page: Page, act: ReturnType<Page["getByRole"]>, held: Route[]) {
  await act.hover();
  await expect(act).not.toHaveAttribute("aria-disabled", "true");
  await act.click();
  await expect.poll(() => held.length).toBeGreaterThan(0);
  await page.evaluate(() => window.history.back());
}

/** Holds every request to `pattern` unanswered, as a slow server would, until the test ends. */
async function hold(page: Page, pattern: RegExp) {
  const held: Route[] = [];
  await page.route(pattern, (route) => {
    if (route.request().method() === "POST" && !route.request().url().includes("dry_run"))
      held.push(route);
    else void route.continue();
  });
  return held;
}

test("what was typed in a case's Add step never opens on the next case the page moves to (M1)", async ({
  page,
  person,
  origin,
  adminAtReviews: first,
}) => {
  test.skip(phone(page), "Moved between cases by the palette on the desktop.");
  const run = marker();
  const second = await driveToReviews({
    requester: (await person("requester")).ctx,
    marker: run,
    baseURL: origin,
  });
  await page.goto(casePage(first.caseId));
  const add = await addStep(page);
  const which = add.getByRole("combobox", { name: "Step" });
  if (await which.isVisible()) await which.selectOption({ label: "A new step" });
  await add.getByRole("textbox", { name: "Name" }).fill(`Typed on Case ${first.caseNumber}`);
  await page.keyboard.press("Escape");
  await expect(add).toBeHidden();
  // The palette moves the page to the next case, the case page staying mounted.
  const field = await openPalette(page);
  await field.fill(run);
  await page.getByRole("option", { name: new RegExp(`^Case ${second.caseNumber}\\D`) }).click();
  await expect(page).toHaveURL(casePage(second.caseId));
  const again = await addStep(page);
  await expect(again.getByRole("textbox", { name: "Name" })).toHaveValue("");
});

test("Back while Close case is sending leaves its form open and its act in the address (M4)", async ({
  page,
  adminAtReviews: driven,
}) => {
  const held = await hold(page, /\/close-case(\?|$)/);
  await page.goto(casePage(driven.caseId));
  await page.getByRole("button", { name: "Case actions" }).click();
  await page.getByRole("menuitem", { name: "Close case" }).click();
  const dialog = page.getByRole("dialog", { name: "Close case" });
  await dialog.getByRole("textbox", { name: "Reason" }).fill("Ordered twice by mistake");
  const act = dialog.getByRole("button", { name: "Close case" });
  await sendThenBack(page, act, held);
  await expect(page).toHaveURL(/act=close/);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Reason" })).toHaveValue(
    "Ordered twice by mistake",
  );
});

test("Back while Reassign is sending leaves it open and its act in the address (M4)", async ({
  page,
  adminAtReviews: driven,
}) => {
  const held = await hold(page, /\/reassign(\?|$)/);
  await page.goto(`${casePage(driven.caseId)}?requirement=budget`);
  await page.getByRole("button", { name: "Actions for Budget review" }).click();
  await page.getByRole("menuitem", { name: "Reassign" }).click();
  const reassign = page.getByRole("dialog", { name: "Reassign" });
  await reassign.getByRole("radio", { name: "These people" }).check();
  const act = reassign.getByRole("button", { name: "Reassign" });
  await sendThenBack(page, act, held);
  await expect(page).toHaveURL(/act=reassign/);
  await expect(reassign).toBeVisible();
});

test("Back while Add step is sending leaves it open and its act in the address (M4)", async ({
  page,
  adminAtReviews: driven,
}) => {
  const held = await hold(page, /\/add-requirement(\?|$)/);
  await page.goto(casePage(driven.caseId));
  const add = await addStep(page);
  const which = add.getByRole("combobox", { name: "Step" });
  if (await which.isVisible()) await which.selectOption({ label: "A new step" });
  await add.getByRole("textbox", { name: "Name" }).fill("Insurance check");
  const role = add.getByRole("combobox", { name: "Who is asked" });
  await role.selectOption({ index: 1 });
  await add.getByRole("textbox", { name: "Reason" }).fill("The insurer asks");
  const act = add.getByRole("button", { name: "Add step" });
  await sendThenBack(page, act, held);
  await expect(page).toHaveURL(/act=add/);
  await expect(add).toBeVisible();
  await expect(add.getByRole("textbox", { name: "Name" })).toHaveValue("Insurance check");
});
