import type { Page } from "@playwright/test";
import { expect, marker, test } from "./support/fixtures.ts";
import { cleanUp } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

// Comments on a case's History, between the admin and the requester, each on their own page: what
// one posts shows on the other's page as it is posted, a reply nests under its comment, a deletion
// keeps the comment's place and says who deleted another's, and a copied link opens the comment.

/** A comment's row, by its author. */
const rowBy = (page: Page, author: string) =>
  page.getByRole("article", { name: `Comment by ${author}` });

test("comments arrive, nest, and are deleted live, and a link opens one", async ({
  page,
  browser,
  person,
  playwright,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const run = marker();
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const history = `/projects/purchasing/cases/${driven.caseId}?tab=history`;
  const other = await browser.newContext({
    baseURL: baseURL as string,
    viewport: page.viewportSize(),
    reducedMotion: "reduce",
  });
  try {
    await other.addCookies((await requester.ctx.storageState()).cookies);
    const theirs = await other.newPage();
    await Promise.all([page.goto(history), theirs.goto(history)]);

    // 1. The admin writes with markdown's shortcuts and sends.
    const field = page.getByRole("textbox", { name: "Comment" });
    await field.click();
    await page.keyboard.type(`**Please** attach the signed quote ${run}`);
    await page.keyboard.press("Enter");
    await page.keyboard.type("- signed");
    await page.keyboard.press("Enter");
    await page.keyboard.type("dated");
    // A phone sends with the button; a desktop with the keys.
    if (test.info().project.name === "phone")
      await page.getByRole("button", { name: "Comment" }).click();
    else await page.keyboard.press("ControlOrMeta+Enter");
    const posted = rowBy(page, "Avery Admin");
    await expect(posted.locator("strong")).toHaveText("Please");
    await expect(posted.getByRole("listitem")).toHaveText(["signed", "dated"]);
    await expect(posted.getByText("Sending")).toHaveCount(0);
    await expect(field).toHaveText("");

    // 2. The requester sees it without reloading, and the History tab counts it.
    await expect(rowBy(theirs, "Avery Admin")).toContainText(`attach the signed quote ${run}`);
    await expect(theirs.getByRole("tab", { name: "History 1" })).toBeVisible();

    // 3. The requester replies from the comment's actions; the admin sees the reply nested.
    await rowBy(theirs, "Avery Admin")
      .getByRole("button", { name: "Actions for the comment by Avery Admin" })
      .click();
    await theirs.getByRole("menuitem", { name: "Reply" }).click();
    const reply = theirs.getByRole("textbox", { name: "Reply" });
    await expect(reply).toBeFocused();
    await theirs.keyboard.type(`Attached now ${run}`);
    await theirs.getByRole("button", { name: "Reply" }).click();
    const nested = rowBy(page, "Riley Requester");
    await expect(nested).toContainText(`Attached now ${run}`);
    await expect(posted.locator("xpath=..").getByRole("article")).toHaveCount(2);
    await expect(page.getByRole("tab", { name: "History 2" })).toBeVisible();

    // 4. The admin deletes their comment, confirmed in place; its place stays, with the reply.
    await posted.getByRole("button", { name: "Actions for the comment by Avery Admin" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(posted.getByText("Delete the comment.")).toBeVisible();
    await posted.getByRole("button", { name: "Delete" }).click();
    await expect(posted).toHaveText(/Deleted$/);
    await expect(rowBy(theirs, "Avery Admin")).toContainText("Deleted");
    await expect(rowBy(theirs, "Riley Requester")).toContainText(`Attached now ${run}`);
    await expect(theirs.getByRole("tab", { name: "History 1" })).toBeVisible();

    // 5. A copied link opens the case's History at the comment, which takes focus.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const reply2 = rowBy(page, "Riley Requester");
    await reply2
      .getByRole("button", { name: "Actions for the comment by Riley Requester" })
      .click();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Link copied" })).toHaveCount(1);
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toMatch(/\?tab=history#comment-/);
    const opened = await page.context().newPage();
    await opened.goto(link);
    await expect(rowBy(opened, "Riley Requester")).toBeFocused();

    // 6. The admin, who manages the project, deletes the requester's reply; the requester sees who.
    await reply2
      .getByRole("button", { name: "Actions for the comment by Riley Requester" })
      .click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await reply2.getByRole("button", { name: "Delete" }).click();
    await expect(rowBy(theirs, "Riley Requester")).toContainText("Deleted by Avery Admin");
  } finally {
    await other.close();
    await cleanUp(admin.ctx, "", driven.casePath);
  }
});
