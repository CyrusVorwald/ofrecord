import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";

// A page on a case against the running app (ADR 0016): the requester starts a determination, writes
// a heading, a table, and a sentence citing a passage of the Procurement policy chosen from its
// text, freezes it into a Version, adds that to the case as evidence, sees the citation under the
// policy's Cited by, and restores the first revision from the history.

test("a page is written, cites a policy's passage, freezes into evidence, is cited by, and restores", async ({
  page,
  person,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const run = marker();
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  await page.context().addCookies((await requester.ctx.storageState()).cookies);
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=pages`);

  // 1. A new determination opens on its own page, its writer the one who started it.
  await page.getByRole("button", { name: "New page" }).click();
  await page.getByRole("menuitem", { name: "Determination", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Determination" })).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Determination" });
  await editor.click();

  // 2. A heading, a sentence, and a citation chosen through "[[", quoting a passage of its text.
  await page.keyboard.type("## Budget");
  await page.keyboard.press("Enter");
  await page.keyboard.type(`The vendor ${run} gave one quote, short of [[procurement`);
  const option = page.getByRole("option", { name: /Procurement policy, version/ });
  await expect(option.first()).toBeVisible();
  await page.keyboard.press("Enter");
  const source = page.getByRole("textbox", { name: /^Text of Procurement policy/ });
  // The source's own text, not "Reading…" while it is read.
  await expect(source).toHaveValue(/Purchases/);
  // The first twelve characters selected, as a drag would select them.
  await source.focus();
  await source.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(0, 12);
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  });
  await expect(page.getByText("Quoting 12 characters.")).toBeVisible();
  await page.getByRole("button", { name: "Quote passage" }).click();
  await expect(editor.locator("span[data-reference]")).toHaveCount(1);

  // 3. A table from the keyboard, then the page saves itself.
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+Alt+t");
  await expect(editor.locator("table")).toHaveCount(1);
  // Each header named, as a table read aloud needs.
  for (const header of ["Vendor", "Amount", "Note"]) {
    await page.keyboard.type(header);
    await page.keyboard.press("Tab");
  }
  // 3b. A name typed plainly is offered quietly as an unlinked mention, and linked only on Link.
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" The procurement policy applies.");
  await page.getByRole("button", { name: /unlinked mention/ }).click();
  await expect(editor.locator("span[data-reference]")).toHaveCount(1);
  await page
    .getByRole("button", { name: /^Link procurement policy to Procurement policy/ })
    .click();
  await expect(editor.locator("span[data-reference]")).toHaveCount(2);
  await expect(page.getByText("Saving…")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText("Not saved yet")).toHaveCount(0, { timeout: 15_000 });
  expect(await axe(page)).toEqual([]);

  // 4. Freeze waits for the server, then reads as the Version, which becomes evidence.
  await page.getByRole("button", { name: "Freeze" }).click();
  await expect(page.getByText("Frozen as version 1")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Add to" }).click();
  await page.getByRole("menuitem", { name: "The case, toward no requirement" }).click();
  await expect(page.getByText("Added as evidence")).toBeVisible({ timeout: 15_000 });

  // 5. The policy lists the citing sentence under Cited by.
  const cited = page.getByRole("region", { name: "Cited by" });
  await page.goto("/projects/purchasing/policies/procurement-policy");
  await expect(cited.getByText(new RegExp(`The vendor ${run} gave one quote`))).toBeVisible();

  // 6. The history restores the first revision as a new one.
  await page.goBack();
  await page.getByRole("button", { name: "History" }).click();
  const first = page.getByRole("button", { name: /^Revision 1/ });
  await first.click();
  await page.getByRole("button", { name: "Restore revision 1" }).click();
  await expect(page.getByText("Restored revision 1", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Revision \d+ · current/ })).toContainText(
    /Restored revision 1/,
  );
});
