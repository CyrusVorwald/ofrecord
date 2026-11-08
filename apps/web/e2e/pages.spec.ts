import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";
import { actAs } from "./support/session.ts";

/** A memo the requester starts on the case at approval, and where its case's pages are. */
async function memoBy(
  requester: { ctx: Parameters<typeof api>[0] },
  atApproval: { projectId: string; caseId: string },
) {
  const at = `/api/v1/projects/${atApproval.projectId}/cases/${atApproval.caseId}/pages`;
  const created = await api(requester.ctx).post<{ id: string }>(at, {
    kind: "memo",
    title: "Memo",
  });
  return { at, created };
}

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
  await actAs(page, requester);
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
  await expect(editor.locator("[data-reference]")).toHaveCount(1);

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
  await expect(editor.locator("[data-reference]")).toHaveCount(1);
  await page
    .getByRole("button", { name: /^Link procurement policy to Procurement policy/ })
    .click();
  await expect(editor.locator("[data-reference]")).toHaveCount(2);
  await expect(page.getByText("Saving…")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText("Not saved yet")).toHaveCount(0, { timeout: 15_000 });
  await expectNoAxeViolations(page);

  // 4. Freeze waits for the server, then reads as the Version, which becomes evidence.
  await page.getByRole("button", { name: "Freeze" }).click();
  await expect(page.getByText("Frozen as version 1")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Add to" }).click();
  await page.getByRole("menuitem", { name: "The case, toward no step" }).click();
  await expect(page.getByText("Added as evidence")).toBeVisible({ timeout: 15_000 });

  // 5. The policy lists the citing sentence under Cited in pages and comments.
  const cited = page.getByRole("region", { name: "Cited in pages and comments" });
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

// Someone who is not the page's writer types, then presses Suggest change: the editor's blur under
// the click must not try a save the server refuses, which took the button away before it was pressed.
test("a reader who is not the writer sends a suggestion with Suggest change", async ({
  page,
  atApproval,
  person,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const { at, created } = await memoBy(requester, atApproval);
  // The requester takes the writer's place, as typing first does.
  await api(requester.ctx).post(`${at}/${created.id}/writer`, {});

  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}/pages/${created.id}`);
  await expect(page.getByText(/is editing/)).toBeVisible();
  await page.locator("[contenteditable=true]").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" A reader's addition.");
  await expect(page.getByText("Your change will be a suggestion")).toBeVisible();
  const sent = page.waitForRequest(
    (r) => r.url().endsWith("/suggestions") && r.method() === "POST",
  );
  await page.getByRole("button", { name: "Suggest change" }).click();
  await sent;
  await expect(page.getByText("Suggestion sent")).toBeVisible();
});

// The writer types and goes Back before the pause after typing is up, focus still in the editor:
// the page saves what it held as it closes, so the words are there when the page opens again.
test("a page typed and left before its pause keeps its words", async ({
  page,
  atApproval,
  person,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const run = marker();
  const { created } = await memoBy(requester, atApproval);
  await actAs(page, requester);
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}?tab=pages`);
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}/pages/${created.id}`);
  const editor = page.getByRole("textbox", { name: "Memo" });
  await editor.click();
  await page.keyboard.type(`Left at once ${run}`);
  await page.goBack();
  await page.goForward();
  await expect(page.getByRole("textbox", { name: "Memo" })).toContainText(`Left at once ${run}`);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Memo" })).toContainText(`Left at once ${run}`);
});
