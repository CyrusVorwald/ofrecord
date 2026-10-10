import type { APIRequestContext } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { openSidebar } from "./support/page.ts";
import { driveToReviews } from "./support/purchase.ts";
import { commentsRow, inboxRow } from "./support/work.ts";

// My work against the running app: what waits on the approver, and that deciding takes it off.

/**
 * A case at its reviews, which wait on Finance and Legal and not on the approver, with a comment by
 * the approver, who so follows it, and the requester's answer, unread to the approver.
 */
async function followedCase(options: {
  approver: APIRequestContext;
  requester: APIRequestContext;
  marker: string;
  baseURL: string;
}) {
  const driven = await driveToReviews({ ...options, requester: options.requester });
  const comment = (ctx: APIRequestContext, body: string) =>
    api(ctx).post("/api/v1/comments", { case_id: driven.caseId, body });
  await comment(options.approver, `Which quote is current ${options.marker}?`);
  await comment(options.requester, `The second one ${options.marker}.`);
  return driven;
}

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
  await expect(page.getByRole("navigation", { name: "Main" })).not.toContainText("waiting");
  await page.getByRole("link", { name: "My work" }).click();
  await expect(page).toHaveURL(/\/work$/);
  await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
  await expect(inboxRow(page, atApproval.caseNumber)).toHaveCount(0);
});

test("My work marks unread comments on an assignment, and lists the others under Comments", async ({
  page,
  person,
  origin,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toBeVisible();
  await expect(row.getByRole("img", { name: /unread$/ })).toHaveCount(0);
  const requester = (await person("requester")).ctx;
  // A comment on the case waiting on the approver marks its row, and Comments leaves it out.
  await api(atApproval.approver.ctx).post("/api/v1/comments", {
    case_id: atApproval.caseId,
    body: `Is the quote current ${atApproval.run}?`,
  });
  await api(requester).post("/api/v1/comments", {
    case_id: atApproval.caseId,
    body: `It is ${atApproval.run}.`,
  });
  // On a case nothing waits on the approver for, the comments are listed under Comments.
  const followed = await followedCase({
    approver: atApproval.approver.ctx,
    requester,
    marker: `${atApproval.run}c`,
    baseURL: origin,
  });
  await page.reload();
  await expect(row.getByRole("img", { name: "1 unread" })).toBeVisible();
  await expect(commentsRow(page, atApproval.caseNumber)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Comments \d+$/ })).toBeVisible();
  const comments = commentsRow(page, followed.caseNumber);
  await expect(comments.getByRole("img", { name: "1 unread" })).toBeVisible();
  await expect(comments).toContainText("last by Riley Requester");
  await comments.click();
  await expect(page).toHaveURL(`/projects/purchasing/cases/${followed.caseId}?tab=history`);
});

test("a failing comments read leaves the assignments shown", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.route(/\/api\/v1\/unread-cases/, (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
  );
  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await expect(page.getByText("Your work could not be loaded")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Comments/ })).toHaveCount(0);
});

test("Enter on a row opens it with focus on the page", async ({
  page,
  person,
  origin,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  const followed = await followedCase({
    approver: atApproval.approver.ctx,
    requester: (await person("requester")).ctx,
    marker: `${atApproval.run}e`,
    baseURL: origin,
  });
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  const comments = commentsRow(page, followed.caseNumber);
  await expect(comments).toBeVisible();

  // An assignment opens its requirement with focus on its name.
  await row.press("Enter");
  await expect(page).toHaveURL(/requirement=approval/);
  await expect(page.locator("#requirement-heading")).toBeFocused();
  await page.goBack();

  // A case's comments opens its history with focus on the page.
  await comments.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tab=history/);
  await expect(page.locator("body")).not.toBeFocused();
});
