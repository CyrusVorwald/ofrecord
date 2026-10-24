import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { axe, openPalette, phone } from "./support/page.ts";
import { inboxRow } from "./support/work.ts";

// One action registry behind the keys, the row menus, and the palette: G then W and G then C go,
// ? lists the keys, a row's menu takes and copies its link, and the palette leads with what the
// reader chose last.

test("G then W goes to My work, G then C to the cases, and ? lists the keys", async ({
  page,
  atApproval,
}) => {
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  await page.keyboard.press("g");
  await page.keyboard.press("w");
  await expect(page).toHaveURL(/\/work$/);
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await page.keyboard.press("g");
  await page.keyboard.press("c");
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\?/);
  await expect(page.getByRole("heading", { name: "Cases" })).toBeAttached();
  // The list's own keys are offered once it has loaded, not while its frame shows the loader.
  await expect(page.getByRole("progressbar", { name: "Loading the page" })).toHaveCount(0);

  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toBeVisible();
  for (const heading of ["Anywhere", "On this page"])
    await expect(help.getByRole("heading", { name: heading })).toBeVisible();
  await expect(help.getByRole("listitem").filter({ hasText: "Search cases" })).toContainText("/");
  await expect(help.getByRole("listitem").filter({ hasText: "Go to My work" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(help).toHaveCount(0);
});

test("a row's menu takes the row and copies its link", async ({ page, context, atPool }) => {
  const atApproval = atPool;
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const link = inboxRow(page, atApproval.caseNumber);
  const row = page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`) });
  await expect(link).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(0);

  await link.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveText([
    "Open",
    ...(phone(page) ? [] : ["Open in the case page"]),
    /^Decide on Approval/,
    /^Remind me…/,
    /^Select/,
    /^Assign to me/,
    "Copy link",
  ]);
  expect(await axe(page)).toEqual([]);
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    menu.getByRole("menuitem", { name: /^Assign/ }).click(),
  ]);
  expect(answer.status()).toBe(200);
  await expect(row.getByRole("img", { name: "Assigned to you" })).toBeVisible();

  // From the keyboard: the menu key on the row in focus.
  await link.focus();
  await page.keyboard.press("Shift+F10");
  await expect(menu.getByRole("menuitem", { name: /^Unassign/ })).toBeVisible();
  await menu.getByRole("menuitem", { name: "Copy link" }).click();
  await expect(menu).toHaveCount(0);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(
    new RegExp(`/projects/[^/]+/cases/${atApproval.caseId}\\?requirement=approval$`),
  );
});

test("the palette leads with what was chosen last, under Recent", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await openPalette(page);
  await page.getByRole("option", { name: "Cases in Purchasing" }).click();
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\?/);
  await expect(page.getByRole("heading", { name: "Cases" })).toBeAttached();
  await openPalette(page);
  await page.getByRole("option", { name: "My work" }).click();
  await expect(page).toHaveURL(/\/work$/);
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();

  await openPalette(page);
  const recent = page.getByRole("group", { name: "Recent" });
  await expect(recent.getByRole("option")).toHaveText([/^Cases in Purchasing/]);
  await expect(page.getByRole("option").first()).toHaveText(/^Cases in Purchasing/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\?/);
});

test("Escape on a case goes back to the list it was opened from, its row focused, as Linear's", async ({
  page,
  atApproval,
}) => {
  const list = `/projects/purchasing/cases?q=${atApproval.run}`;
  await page.goto(list);
  const row = page.getByRole("link", { name: new RegExp(atApproval.run) });
  await expect(row).toBeVisible();
  await page.keyboard.press("j");
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  // A requirement open closes first, then the case goes back to the list.
  const field = await openPalette(page);
  await field.fill("open approval");
  await field.press("Enter");
  await expect(page).toHaveURL(
    `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`,
  );
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(`/projects/purchasing/cases/${atApproval.caseId}`);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(new RegExp(`/projects/purchasing/cases\\?q=${atApproval.run}`));
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute("data-active");

  // Opened by its address, with no list behind it, Escape goes to the project's cases.
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/projects\/purchasing\/cases\?view=active/);

  // The help lists it, and opens with Ctrl or Cmd with "/" as Linear's does, with a search.
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  await page.keyboard.press("ControlOrMeta+/");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  const search = help.getByRole("searchbox", { name: "Search shortcuts" });
  await expect(search).toBeFocused();
  await search.fill("back");
  await expect(help.getByRole("listitem")).toHaveText([/^Back to the list\s*Esc/]);
});
