import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, onlyWorkOn, test } from "./support/fixtures.ts";

// My work against the running app: what waits on the approver, and that deciding takes it off.

const inboxRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("list", { name: "Waiting on you" })
    .getByRole("link")
    .filter({ hasText: new RegExp(`Case ${caseNumber}(?!\\d)`) });

/** On a phone the sidebar is a sheet, opened from the page header. */
async function openSidebar(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("button", { name: "Toggle sidebar" }).click();
  }
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

test("My work lists what is waiting on the approver and opens its requirement", async ({
  page,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  // The first page after sign-in.
  await page.goto("/");
  await expect(page).toHaveURL(/\/work$/);
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toContainText("Approval");
  // What it asks, as the engine says it.
  await expect(row).toContainText("Decide on Approval.");
  await openSidebar(page);
  await expect(page.getByRole("navigation", { name: "Main" })).toContainText("1 waiting");
  await page.keyboard.press("Escape");
  await row.click();
  await expect(page).toHaveURL(
    `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`,
  );
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
});

test("after approving, My work no longer lists it", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await inboxRow(page, atApproval.caseNumber).click();
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await approve.click();
  await expect(approve).toHaveCount(0);
  await openSidebar(page);
  await page.getByRole("link", { name: "My work" }).click();
  await expect(page).toHaveURL(/\/work$/);
  await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
  await expect(inboxRow(page, atApproval.caseNumber)).toHaveCount(0);
});

test("My work lists comments the approver has not read under Comments, and not before", async ({
  page,
  person,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  const row = page
    .getByRole("list", { name: "Comments" })
    .getByRole("link")
    .filter({ hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`) });
  await expect(row).toHaveCount(0);
  // The approver comments, so follows the case; the requester answers.
  const comment = (ctx: typeof atApproval.approver.ctx, body: string) =>
    api(ctx).post("/api/v1/comments", { case_id: atApproval.caseId, body });
  await comment(atApproval.approver.ctx, `Which quote is current ${atApproval.run}?`);
  await comment((await person("requester")).ctx, `The second one ${atApproval.run}.`);
  await page.reload();
  await expect(page.getByRole("heading", { name: /^Comments \d+$/ })).toBeVisible();
  await expect(row).toContainText("1 unread");
  await expect(row).toContainText("last by Riley Requester");
  await row.click();
  await expect(page).toHaveURL(`/projects/purchasing/cases/${atApproval.caseId}?tab=history`);
});
