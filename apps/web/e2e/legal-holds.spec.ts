import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, settingsNav } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";

// Legal holds against the running app (wave 6, slice F; ADR 0018, section 8): a records officer
// places a hold over a case from Settings, exports what it covers, and releases it, each step said
// in the row; someone who is not a records officer is not offered the page.

test("a records officer places a hold over a case, exports it, and releases it", async ({
  page,
  person,
  signedIn,
}) => {
  test.setTimeout(90_000);
  const run = marker();
  const requester = await person("requester");
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  await signedIn("admin");
  await page.goto("/settings/holds");
  await expect(page.getByRole("heading", { level: 1, name: "Legal holds" })).toBeVisible();

  await page.getByRole("button", { name: "Place hold" }).click();
  const dialog = page.getByRole("dialog", { name: "Place hold" });
  const name = `Claim ${run}`;
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "Reason" }).fill("A notice of claim.");
  await dialog.getByRole("combobox", { name: "Cases" }).click();
  await page
    .getByRole("option", { name: new RegExp(`^Case ${driven.caseNumber}( in [^:]+)?:`) })
    .click();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Place hold" }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole("listitem").filter({ hasText: name });
  await expect(row).toContainText(`Case ${driven.caseNumber} · In force`);
  await expectNoAxeViolations(page);

  await row.getByRole("button", { name: `Export what ${name} covers` }).click();
  await expect(row.getByRole("link", { name: "Download the export" })).toBeVisible();
  await expect(row).toContainText("The link works for five minutes.");

  const asked = page.getByRole("alertdialog");
  await row.getByRole("button", { name: `Release ${name}` }).click();
  await asked.getByRole("button", { name: "Release", exact: true }).click();
  await expect(row).toContainText("Released. Deletion resumes");
  await expect(row.getByRole("button", { name: `Release ${name}` })).toHaveCount(0);

  await row.getByRole("button", { name: `Reactivate ${name}` }).click();
  await expect(row).toContainText("In force");
  await row.getByRole("button", { name: `Release ${name}` }).click();
  await asked.getByRole("button", { name: "Release", exact: true }).click();
  await expect(asked).toHaveCount(0);
  await row.getByRole("button", { name: `End the protection of ${name} now` }).click();
  await asked.getByRole("button", { name: "End protection", exact: true }).click();
  await expect(row).toContainText("Released. Protection ended");
});

test("someone who is not a records officer is not offered legal holds", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  await page.goto("/settings/notifications");
  const nav = await settingsNav(page);
  await expect(nav.getByRole("link", { name: "Notifications" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Legal holds" })).toHaveCount(0);
});
