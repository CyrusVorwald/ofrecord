import type { Page } from "@playwright/test";
import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { openSidebar, phone, toast } from "./support/page.ts";
import { inboxRow } from "./support/work.ts";

// Snoozing a row of My work against the running app: it leaves the list and its count, the Snoozed
// view lists it, Unsnooze brings it back, and a time past the deadline is moved to the deadline.

const sidebar = (page: Page) => page.getByRole("navigation", { name: "Main" });

/** The row's snooze menu: by h on the current row, or on a phone by its control. */
async function openSnooze(page: Page, row: ReturnType<typeof inboxRow>) {
  if (phone(page)) {
    await row.locator("xpath=..").getByRole("button", { name: "Snooze" }).click();
  } else {
    await row.focus();
    await page.keyboard.press("h");
  }
  return page.getByRole("menu");
}

/** A day `days` from now as a date field takes it, by the browser's clock. */
const dayFromNow = (page: Page, days: number) =>
  page.evaluate((n) => {
    const day = new Date();
    day.setDate(day.getDate() + n);
    const two = (v: number) => String(v).padStart(2, "0");
    return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
  }, days);

test("snoozing takes the row and its count away until it is unsnoozed", async ({
  page,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toBeVisible();
  await openSidebar(page);
  await expect(sidebar(page)).toContainText("1 waiting");
  await page.keyboard.press("Escape");

  const menu = await openSnooze(page, row);
  await expect(menu.getByRole("menuitem", { name: /^Later today/ })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Next week/ })).toBeVisible();
  await menu.getByRole("menuitem", { name: /^Tomorrow/ }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
  await expect(
    toast(page, `Snoozed Case ${atApproval.caseNumber} until tomorrow, 09:00.`),
  ).toBeVisible();
  await openSidebar(page);
  await expect(sidebar(page)).not.toContainText("waiting");
  await page.keyboard.press("Escape");

  // The Snoozed view lists it, with when it comes back.
  await page.getByRole("link", { name: /^Snoozed/ }).click();
  await expect(page).toHaveURL(/\/work\?view=snoozed$/);
  const snoozed = page
    .getByRole("region", { name: "Snoozed" })
    .getByRole("listitem")
    .filter({ hasText: `Case ${atApproval.caseNumber}` });
  await expect(snoozed).toContainText("Until tomorrow, 09:00");
  await snoozed.getByRole("button", { name: "Unsnooze" }).click();
  await expect(snoozed).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Nothing is snoozed" })).toBeVisible();

  // Back in My work, it waits again.
  await page
    .getByRole("navigation", { name: "breadcrumb" })
    .getByRole("link", { name: "My work" })
    .click();
  await expect(row).toBeVisible();
  await openSidebar(page);
  await expect(sidebar(page)).toContainText("1 waiting");
});

test("a snooze past the deadline ends at the deadline, and the other row stays", async ({
  page,
  atReviews,
}) => {
  await onlyWorkOn(page, atReviews.caseId);
  await page.goto("/work");
  const rows = inboxRow(page, atReviews.caseNumber);
  const budget = rows.filter({ hasText: "Budget review" });
  const legal = rows.filter({ hasText: "Legal review" });
  await expect(budget).toBeVisible();
  await expect(legal).toBeVisible();
  const menu = await openSnooze(page, budget);
  await menu.getByRole("menuitem", { name: "Pick a date" }).click();
  const picker = page.getByRole("dialog", { name: "Pick a date" });
  // Budget review is due 72 hours after it opened; ten days on is past it.
  await picker.getByLabel("Snooze until").fill(await dayFromNow(page, 10));
  await picker.getByRole("button", { name: "Snooze" }).click();
  await expect(budget).toHaveCount(0);
  await expect(legal).toBeVisible();
  await expect(
    toast(page, new RegExp(`^Snoozed Case ${atReviews.caseNumber} until its deadline,`)),
  ).toBeVisible();

  // A time gone is refused by the server in plain words.
  const legalId = await page.evaluate(
    async ([caseId]) => {
      const response = await fetch(`/api/v1/assignments?case_id=${caseId}`);
      const page = (await response.json()) as {
        items: { id: string; requirement_id: string }[];
      };
      return page.items.find((r) => r.requirement_id === "legal")?.id;
    },
    [atReviews.caseId],
  );
  const refused = await atReviews.reviewer.ctx.post(`/api/v1/assignments/${legalId}/snooze`, {
    data: { until: new Date(Date.now() - 60_000).toISOString() },
  });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error.message).toBe("Choose a time after now.");
});

test("a snooze's Undo brings the row back at once, and a reload keeps it", async ({
  page,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toBeVisible();
  const menu = await openSnooze(page, row);
  await menu.getByRole("menuitem", { name: /^Tomorrow/ }).click();
  await expect(row).toHaveCount(0);
  const unsnoozed = page.waitForResponse((r) => r.url().endsWith("/unsnooze"));
  await toast(page, `Snoozed Case ${atApproval.caseNumber} until tomorrow, 09:00.`)
    .getByRole("button", { name: "Undo" })
    .click();
  expect((await unsnoozed).status()).toBe(200);
  await expect(row).toBeVisible();
  await page.reload();
  await expect(row).toBeVisible();
});
