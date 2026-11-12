import { openDecision } from "./support/decide.ts";
import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, modifier, nextFrames, openPalette, phone } from "./support/page.ts";
import { inboxRow } from "./support/work.ts";

// The command palette against the running app: opened with Ctrl or Cmd with K on a desktop and
// by the page header's control on a phone, it finds a case by its title, goes where its items say,
// and leaves the page in place when the session has ended.

const casePage = (caseId: string) => `/projects/purchasing/cases/${caseId}`;

test("finds a case by part of its vendor and opens it", async ({ page, atApproval }) => {
  await page.goto("/projects/purchasing/cases");
  await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
  const field = await openPalette(page);
  // The list's "/" does not take the key from the palette's field.
  await field.press("/");
  await expect(field).toHaveValue("/");
  await expect(field).toBeFocused();

  await field.fill(atApproval.run);
  const found = page.getByRole("option", { name: new RegExp(`^Case ${atApproval.caseNumber}\\D`) });
  await expect(found).toBeVisible();
  if (phone(page)) await found.click();
  else await field.press("Enter");
  await expect(page).toHaveURL(casePage(atApproval.caseId));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
});

test("goes to a requirement of the case and to its decision by the address", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  const field = await openPalette(page);
  await field.fill("open legal");
  await field.press("Enter");
  await expect(page).toHaveURL(`${casePage(atApproval.caseId)}?requirement=legal`);
  await openPalette(page);
  await page.getByRole("option", { name: "Decide on Approval" }).click();
  await expect(page).toHaveURL(`${casePage(atApproval.caseId)}?requirement=approval`);
});

test("leaves out the page already shown and marks the view in force", async ({
  page,
  atPool: atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await openPalette(page);
  await expect(page.getByRole("option", { name: "Cases in Purchasing" })).toBeVisible();
  await expect(page.getByRole("option", { name: "My work" })).toHaveCount(0);
  await expect(
    page.getByRole("option", { name: new RegExp(`^Northwind ${atApproval.run}`) }),
  ).toBeVisible();
  // No row is current, so no row's Take is offered (Linear lists the focused issue's alone).
  await expect(page.getByRole("option", { name: /^Assign/ })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("combobox", { name: "Search or go to" })).toHaveCount(0);
  if (!phone(page)) {
    // With a row current, its actions lead under its case, Take among them, sent as t sends it.
    await page.keyboard.press("j");
    await expect(inboxRow(page, atApproval.caseNumber)).toBeFocused();
    await openPalette(page);
    // Needs attention leads when other runs left the approver an open Draft; the row's case follows.
    const row = page
      .getByRole("group")
      .filter({ hasNot: page.getByText("Needs attention", { exact: true }) })
      .first();
    // Named with its Project once the reader sees several, as other runs' grants may make them.
    await expect(row).toHaveAccessibleName(new RegExp(`^Case ${atApproval.caseNumber}( in .+)?$`));
    await Promise.all([
      page.waitForResponse((r) => r.url().includes("/claim-assignment")),
      row.getByRole("option", { name: /^Assign/ }).click(),
    ]);
    await expect(
      page
        .getByRole("region", { name: "Waiting on you" })
        .getByRole("img", { name: "Assigned to you" }),
    ).toBeVisible();
  }

  await page.goto("/projects/purchasing/cases?view=active&final_state=active");
  await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
  await openPalette(page);
  await expect(page.getByRole("option", { name: "My work" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Cases in Purchasing" })).toHaveCount(0);
  await expect(page.getByRole("option", { name: "Active", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(page.getByRole("option", { name: "Overdue", exact: true })).not.toHaveAttribute(
    "aria-current",
  );
});

test("a search after the session ended leaves the page and what was typed in place", async ({
  page,
  atApproval,
}) => {
  const here = `${casePage(atApproval.caseId)}?requirement=approval`;
  await page.goto(here);
  const layer = await openDecision(page, "Return");
  await layer.getByRole("textbox", { name: "Reason" }).fill("Checked against the quote.");
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  await page.context().clearCookies();
  const field = await openPalette(page);
  // The palette's own search, by its query: no other read of the cases carries one.
  const refused = page.waitForResponse((r) => {
    const url = new URL(r.url());
    return url.pathname === "/api/v1/cases" && url.searchParams.has("q");
  });
  await field.fill("Case 1");
  expect((await refused).status()).toBe(401);
  // The page says so, at every width, and stays where it was once the refusal is handled.
  await expect(page.getByText("Your session ended.").first()).toBeVisible();
  await nextFrames(page);
  await expect(page).toHaveURL(here);
  await expect(field).toHaveValue("Case 1");
  await field.press("Escape");
  const again = await openDecision(page, "Return");
  await expect(again.getByRole("textbox", { name: "Reason" })).toHaveValue(
    "Checked against the quote.",
  );
});

test("Ctrl or Cmd with K pressed as the app loads opens the palette", { tag: "@desktop" }, async ({
  page,
  atApproval,
}) => {
  // A phone opens the palette by its control.
  await page.goto(casePage(atApproval.caseId));
  await page.waitForFunction(() => document.documentElement.dataset.hydrated === "true");
  await page.keyboard.press(`${await modifier(page)}+k`);
  await expect(page.getByRole("combobox", { name: "Search or go to" })).toBeFocused();
});

test("j in the open palette types into it, and leaves the list behind it alone", async ({
  page,
  atApproval,
}) => {
  await page.goto(`/projects/purchasing/cases?q=${atApproval.run}`);
  await expect(page.getByRole("list", { name: "Cases" }).getByRole("link")).toHaveCount(1);
  const field = await openPalette(page);
  await field.press("j");
  await field.press("k");
  await expect(field).toHaveValue("jk");
  await expect(field).toBeFocused();
  await expect(
    page.getByRole("list", { name: "Cases", includeHidden: true }).locator("[data-active]"),
  ).toHaveCount(0);
});

test("the open palette passes an accessibility scan", async ({ page, atApproval }) => {
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(atApproval.run);
  const field = await openPalette(page);
  await field.fill("approval");
  await expect(page.getByRole("option", { name: "Decide on Approval" })).toBeVisible();
  await expectNoAxeViolations(page);
  await field.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
