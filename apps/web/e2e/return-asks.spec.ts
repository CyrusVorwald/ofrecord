import type { CaseDetail } from "@ofrecord/schemas";
import type { APIRequestContext, Browser, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { askRow, openDecision, sendOf, shownLabel } from "./support/decide.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, isDecide } from "./support/page.ts";
import { addFile } from "./support/purchase.ts";
import { actAs } from "./support/session.ts";
import { boxOf, expectInPlace } from "./support/stability.ts";

/**
 * Acceptance criterion A10, the web half (docs/assisted-submission.md, Return asks): the approver's
 * reason suggests asks, the approver removes one, adds a field and words of their own, and
 * returns; the requester reads each as still to do, replaces the quote, reads it done, and submits
 * again; the approver reads the tally. The dev profile's fixture adapter suggests the quote for a
 * reason that names it, and the total's check for one that names the total.
 */
const casePage = (caseId: string, requirement: string) =>
  `/projects/purchasing/cases/${caseId}?requirement=${requirement}`;
const answered = (page: Page, dryRun: boolean) =>
  page.waitForResponse((r) => isDecide(r.url(), dryRun));
/** The requester, signed in on a page of their own, on the requirement the Return reopened. */
async function asRequester(
  browser: Browser,
  person: (username: string) => Promise<{ ctx: APIRequestContext }>,
  caseId: string,
) {
  const requester = await person("requester");
  const requesting = await browser.newContext();
  await actAs(requesting, requester);
  const mine = await requesting.newPage();
  await mine.goto(casePage(caseId, "documents"));
  return { requester, requesting, mine };
}

test("a return's asks are suggested from its reason, kept, and read against the resubmission", async ({
  page,
  browser,
  atApproval,
  person,
  origin,
}) => {
  test.setTimeout(120_000);
  await page.goto("/work");
  await page.goto(casePage(atApproval.caseId, "approval"));
  // Return opens its layer; its candidates are there, none ticked, before a reason is written.
  const layer = await openDecision(page, "Return");
  const asks = layer.getByRole("region", { name: "Asks" });
  const row = (text: string) => askRow(layer, new RegExp(`^${text}`));
  await row("Replace the quote\\.");
  await layer
    .getByRole("textbox", { name: "Reason" })
    .fill("The quote is not signed and its total is wrong.");
  // The reason suggests asks, marked and left unticked for the approver.
  await expect(
    asks.getByText("Suggested from your reason. Add any the requester must fix."),
  ).toBeVisible();
  await expect(await row("Replace the quote\\.")).toHaveAccessibleDescription("Suggested");
  await expect(asks.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await (await row("Replace the quote\\.")).check();
  await (await row("Change Vendor\\.")).check();
  await asks.getByRole("textbox", { name: "Anything else to fix" }).fill("Sign the second page.");
  await expect.poll(() => shownLabel(page, "Return")).toBe("Return · 3 asks");
  await expectNoAxeViolations(page);
  const sent = answered(page, false);
  await (await sendOf(layer, "Return")).click();
  expect((await sent).status()).toBe(200);
  // Sent from its layer, no history entry of it is left: one Back leaves the case (review R2-B2).
  await expect(layer).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/work(\?|$)/);

  // The requester reads each ask still to do on the returned requirement.
  const { requester, requesting, mine } = await asRequester(browser, person, atApproval.caseId);
  await expect(mine.getByText(/sent this back and asked for 3 things\./)).toBeVisible();
  for (const ask of ["Replace the quote.", "Change Vendor.", "Sign the second page."])
    await expect(mine.getByText(`Still to do: ${ask}`)).toBeVisible();
  await expectNoAxeViolations(mine);

  // A new version of the quote does the first; the case then reads it done.
  const detail = await api(requester.ctx).get<CaseDetail>(atApproval.casePath);
  const quote = detail.evidence.find((e) => e.document_type_slug === "quote");
  await addFile({
    requester: requester.ctx,
    baseURL: origin,
    projectId: atApproval.projectId,
    casePath: atApproval.casePath,
    type: "quote",
    name: "Quote",
    fileName: `quote-signed-${atApproval.run}.txt`,
    contentType: "text/plain",
    bytes: Buffer.from(`Signed quote ${atApproval.run}.\n`),
    requirementId: "documents",
    ...(quote?.document_id ? { documentId: quote.document_id } : {}),
  });
  await mine.reload();
  await expect(mine.getByText("Done: Replace the quote.")).toBeVisible();
  const submit = mine.getByRole("button", { name: "Submit", exact: true });
  const submitted = answered(mine, false);
  await submit.click();
  expect((await submitted).status()).toBe(200);
  await requesting.close();

  // The approver reads the tally, then the asks not done: the one still to do, and the one in
  // their own words, which a new file does not do, left to them to judge.
  await page.goto(casePage(atApproval.caseId, "approval"));
  const tally = page.getByText("1 of 3 things you asked for were done.");
  await expect(tally).toBeVisible();
  await expect(tally.locator("xpath=..").getByRole("listitem")).toHaveText([
    "Still to do: Change Vendor.",
    "For the reviewer to judge: Sign the second page.",
  ]);
});

/** The approver returns the case asking for `field` to change, its name wrong. */
const returnedAsking = (
  atApproval: { approver: { ctx: APIRequestContext }; casePath: string; run: string },
  field: string,
) =>
  api(atApproval.approver.ctx).post(`${atApproval.casePath}/decide`, {
    requirement_id: "approval",
    outcome: "Return",
    rationale: `The ${field} is named wrong ${atApproval.run}.`,
    asks: [{ about: { field }, origin: "named" }],
  });

test("the requester answers a field's ask by changing the record's value in place, told what saving re-checks, and the ask reads done", async ({
  browser,
  atApproval,
  person,
}) => {
  test.setTimeout(90_000);
  await returnedAsking(atApproval, "vendor");
  const { requester, requesting, mine } = await asRequester(browser, person, atApproval.caseId);
  // Found while a phone's sheet makes the page behind inert.
  const ask = mine
    .getByRole("listitem", { includeHidden: true })
    .filter({ hasText: "Still to do: Change Vendor." });
  await expect(ask).toBeVisible();
  // The field opens in a popover on its button, needing the value drawn nowhere else, so the ask
  // and the button stay where they were (final review S9, B1).
  const change = mine.getByRole("button", { name: "Change Vendor", includeHidden: true });
  const [askWas, changeWas] = [await boxOf(ask), await boxOf(change)];
  await change.click();
  const layer = mine.getByRole("dialog", { name: "Still to do: Change Vendor." });
  await expect(layer).toBeVisible();
  await expectInPlace(ask, askWas, "the ask, as its field opens");
  await expectInPlace(change, changeWas, "Change Vendor, as its field opens");
  // Its own Save, never the page's bar.
  await expect(mine.getByRole("region", { name: "Changes to save" })).toHaveCount(0);
  const field = layer.getByRole("textbox", { name: /^Vendor/ });
  await expect(field).toBeFocused();
  await field.fill(`Contoso ${atApproval.run}`);
  // Vendor is the record's: saving it re-checks the cases that use the record, and says so first.
  await expect(
    layer.getByText(/^Saving re-checks the (1 )?open cases? that uses? this record\.$/),
  ).toBeVisible();
  const sent = mine.waitForResponse(
    (r) => r.request().method() === "PATCH" && /\/records\/[^/]+$/.test(new URL(r.url()).pathname),
  );
  await layer.getByRole("button", { name: "Save" }).click();
  const response = await sent;
  expect(response.status()).toBe(200);
  await expect(layer).toHaveCount(0);
  await expect(change.or(mine.getByText("Done: Change Vendor."))).toBeVisible();
  // What the field opened with goes with the change, so a change made since is not replaced unseen.
  expect(response.request().postDataJSON()).toMatchObject({
    values: { vendor: `Contoso ${atApproval.run}` },
    expected: { vendor: expect.stringContaining("Northwind") },
  });
  await expect(mine.getByText("Done: Change Vendor.")).toBeVisible({ timeout: 15_000 });
  // The item names the case (OWN-4), so the vendor stays a fact of it, changed.
  await expect
    .poll(
      async () =>
        (await api(requester.ctx).get<CaseDetail>(atApproval.casePath)).facts.find(
          (f) => f.slug === "vendor",
        )?.text,
    )
    .toContain(`Contoso ${atApproval.run}`);
  await expectNoAxeViolations(mine);
  await requesting.close();
});

test("an ask about the field that names the case opens it too, though no fact draws it (final review B1)", async ({
  browser,
  atApproval,
  person,
}) => {
  test.setTimeout(90_000);
  await returnedAsking(atApproval, "item");
  const { requesting, mine } = await asRequester(browser, person, atApproval.caseId);
  const change = mine.getByRole("button", { name: "Change Item" });
  await change.click();
  const layer = mine.getByRole("dialog", { name: "Still to do: Change Item." });
  await expect(layer.getByRole("textbox", { name: /^Item/ })).toBeFocused();
  await expectNoAxeViolations(mine);
  await mine.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  await expect(change).toBeFocused();
  await requesting.close();
});
