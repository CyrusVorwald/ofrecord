import type { APIRequestContext } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { openSidebar, phone } from "./support/page.ts";
import { driveToApproval, driveToReviews } from "./support/purchase.ts";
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
  // From 1280 px the row is chosen beside the list; on a phone it opens its case.
  await expect(page).toHaveURL(
    phone(page)
      ? `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`
      : `/work?case=${atApproval.caseId}&requirement=approval`,
  );
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
  if (!phone(page)) {
    await expect(row).toHaveAttribute("aria-current", "page");
    // The case page's own Decide on control stays on the case page.
    await expect(page.locator("header").getByRole("button", { name: /^Decide on/ })).toHaveCount(0);
  }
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
  if (!phone(page)) {
    // Beside the list, the row leaves once the server confirms, and nothing is left to choose.
    await expect(inboxRow(page, atApproval.caseNumber)).toHaveCount(0);
    await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: "Nothing else is waiting on you." }),
    ).toBeAttached();
  }
  await openSidebar(page);
  await expect(page.getByRole("navigation", { name: "Main" })).not.toContainText("waiting");
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "My work" })
    .click();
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

  await row.press("Enter");
  await expect(page).toHaveURL(/requirement=approval/);
  if (phone(page)) {
    // An assignment opens its requirement with focus on its name.
    await expect(page.locator("#requirement-heading")).toBeFocused();
    await page.goBack();
  } else {
    // Beside the list, Enter goes to the decision.
    await expect(page).toHaveURL(/\/work\?/);
    await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeFocused();
  }

  // A case's comments opens its history with focus on the page.
  await comments.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tab=history/);
  await expect(page.locator("body")).not.toBeFocused();
});

test("j from the page chooses a row beside the list, and a decision there goes on to the next", async ({
  page,
  person,
  origin,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  const next = await driveToApproval({
    requester: (await person("requester")).ctx,
    reviewer: (await person("reviewer")).ctx,
    marker: `${atApproval.run}n`,
    baseURL: origin,
  });
  await onlyWorkOn(page, [atApproval.caseId, next.caseId]);
  await page.goto("/work");
  const first = inboxRow(page, atApproval.caseNumber);
  const second = inboxRow(page, next.caseNumber);
  await expect(second).toBeVisible();
  await expect(page.getByText("Choose a row to see its decision.")).toBeVisible();

  // No Tab first: j chooses the first row and shows its decision.
  await page.keyboard.press("j");
  await expect(first).toBeFocused();
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  await expect(pane.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();

  // Enter goes to the decision; once the server confirms it, the next row is chosen.
  await page.keyboard.press("Enter");
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeFocused();
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/work?case=${next.caseId}&requirement=approval`);
  await expect(second).toBeFocused();
  await expect(first).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: `Next: Case ${next.caseNumber}, Approval` }),
  ).toBeAttached();
  await expect(
    page
      .getByRole("region", { name: `Case ${next.caseNumber}` })
      .getByRole("heading", { level: 2, name: "Approval" }),
  ).toBeVisible();
});

test("Open case from the pane, then Back, returns to the row chosen", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await row.click();
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  await pane.getByRole("link", { name: "Open case" }).click();
  await expect(page).toHaveURL(
    `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`,
  );
  // The address changes before the case page is drawn, and until it is My work stays on screen, as
  // a slow page leaves it; Back only returns to the row once the list is left and the case shows.
  await expect(page.getByRole("region", { name: "Waiting on you" })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  await page.goBack();
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute("aria-current", "page");
  await expect(pane.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
});

test("t takes the active row and the slot shows you", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("listitem")
    .filter({ hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`) });
  // The approval waits on anyone with the Approver role; taking it is optional and quiet.
  await expect(row.getByRole("button", { name: "Anyone with the Approver role" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Take" })).toHaveCount(0);

  // j puts the cursor on the row; t takes it, once the server answers.
  await page.keyboard.press("j");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeFocused();
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    page.keyboard.press("t"),
  ]);
  expect(answer.status()).toBe(200);
  const mine = row.getByRole("button", { name: "Taken by you" });
  await expect(mine).toBeVisible();
  await expect(inboxRow(page, atApproval.caseNumber)).toBeFocused();
  const detail = await api(atApproval.approver.ctx).get<{
    evaluation: { requirements: { id: string; claimedBy?: string }[] };
  }>(atApproval.casePath);
  expect(detail.evaluation.requirements.find((r) => r.id === "approval")?.claimedBy).toBeDefined();

  // Shift with T gives it back to the pool.
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    page.keyboard.press("Shift+T"),
  ]);
  const pool = row.getByRole("button", { name: "Anyone with the Approver role" });
  await expect(pool).toBeVisible();
  await expect(inboxRow(page, atApproval.caseNumber)).toBeFocused();

  // Taken from the owner's menu, the row keeps its place and focus stays on its owner control.
  await pool.click();
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    page.getByRole("menuitem", { name: /^Take/ }).click(),
  ]);
  await expect(mine).toBeFocused();
});

test("a file opened in the pane shows beside the decision, and Escape goes back", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== "desktop",
    "The list and its pane are side by side from 1280 px.",
  );
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto(`/work?case=${atApproval.caseId}&requirement=approval`);
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const name = `Quote ${atApproval.run}`;
  const file = pane.getByRole("link", { name, exact: true });
  await file.click();
  // It opens in the pane, on My work, the row still chosen.
  await expect(page).toHaveURL(
    new RegExp(`/work\\?case=${atApproval.caseId}&requirement=approval&file=`),
  );
  const viewer = page.getByRole("region", { name });
  await expect(viewer.getByRole("heading", { name })).toBeFocused();
  await expect(inboxRow(page, atApproval.caseNumber)).toHaveAttribute("aria-current", "page");
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeInViewport();
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  await expect(file).toBeFocused();
  // The summary is back.
  await expect(pane.getByRole("link", { name: "Open case" })).toBeVisible();
});

test("d on the current row puts focus on its decision", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await page.keyboard.press("j");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeFocused();
  await page.keyboard.press("d");
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeFocused();
});
