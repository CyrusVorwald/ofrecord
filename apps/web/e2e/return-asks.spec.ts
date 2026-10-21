import type { CaseDetail } from "@ofrecord/schemas";
import type { APIRequestContext, Browser, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, test } from "./support/fixtures.ts";
import { axe, isDecide } from "./support/page.ts";
import { addFile } from "./support/purchase.ts";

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
/** Presses `outcome`, which confirms on intent, once its confirmation for the body as it stands is read. */
async function decide(page: Page, outcome: string) {
  const button = page.getByRole("button", { name: outcome, exact: true });
  const confirmed = answered(page, true);
  await button.focus();
  await confirmed;
  const sent = answered(page, false);
  await button.click();
  expect((await sent).status()).toBe(200);
}

/** The requester, signed in on a page of their own, on the requirement the Return reopened. */
async function asRequester(
  browser: Browser,
  person: (username: string) => Promise<{ ctx: APIRequestContext }>,
  caseId: string,
) {
  const requester = await person("requester");
  const requesting = await browser.newContext();
  await requesting.addCookies((await requester.ctx.storageState()).cookies);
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
  await page.goto(casePage(atApproval.caseId, "approval"));
  await page
    .getByRole("textbox", { name: "Reason" })
    .fill("The quote is not signed and its total is wrong.");
  // The asks open once Return is under intent.
  await page.getByRole("button", { name: "Return", exact: true }).hover();
  const asks = page.getByRole("region", { name: "Asks" });
  await expect(asks.getByText("Replace the quote.")).toBeVisible();
  await expect(
    asks.getByText("The requester will be asked for these. Remove any that are wrong."),
  ).toBeVisible();
  await asks
    .getByRole("button", {
      name: "Remove: Replace the quote with one whose total matches the request.",
    })
    .click();
  await asks.getByRole("combobox", { name: "Ask for" }).selectOption({ label: "Change Vendor." });
  await asks.getByRole("button", { name: "Add ask", exact: true }).click();
  await asks.getByRole("textbox", { name: "In your own words" }).fill("Sign the second page.");
  await asks.getByRole("button", { name: "Add your own ask" }).click();
  await expect(asks.getByRole("listitem")).toHaveText([
    /Replace the quote\./,
    /Change Vendor\./,
    /Sign the second page\./,
  ]);
  expect(await axe(page)).toEqual([]);
  await decide(page, "Return");

  // The requester reads each ask still to do on the returned requirement.
  const { requester, requesting, mine } = await asRequester(browser, person, atApproval.caseId);
  await expect(mine.getByText(/sent this back and asked for 3 things\./)).toBeVisible();
  for (const ask of ["Replace the quote.", "Change Vendor.", "Sign the second page."])
    await expect(mine.getByText(`Still to do: ${ask}`)).toBeVisible();
  expect(await axe(mine)).toEqual([]);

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
  const sent = answered(mine, false);
  await submit.click();
  expect((await sent).status()).toBe(200);
  await requesting.close();

  // The approver reads the tally, then the one ask not done, and no other.
  await page.goto(casePage(atApproval.caseId, "approval"));
  const tally = page.getByText("2 of 3 things you asked for were done.");
  await expect(tally).toBeVisible();
  await expect(tally.locator("xpath=..").getByRole("listitem")).toHaveText([
    "Still to do: Change Vendor.",
  ]);
});

test("the requester answers a field's ask by changing the record's value in place, told what saving re-checks, and the ask reads done", async ({
  browser,
  atApproval,
  person,
}) => {
  test.setTimeout(90_000);
  await api(atApproval.approver.ctx).post(`${atApproval.casePath}/decide`, {
    requirement_id: "approval",
    outcome: "Return",
    rationale: `The vendor is named wrong ${atApproval.run}.`,
    asks: [{ about: { field: "vendor" }, origin: "named" }],
  });
  const { requester, requesting, mine } = await asRequester(browser, person, atApproval.caseId);
  await expect(mine.getByText("Still to do: Change Vendor.")).toBeVisible();
  await mine.getByRole("button", { name: "Change Vendor" }).click();
  const form = mine.getByRole("form", { name: "Edit Vendor" });
  const field = form.getByRole("textbox", { name: /^Vendor/ });
  await expect(field).toBeFocused();
  await field.fill(`Contoso ${atApproval.run}`);
  // Vendor is the record's: saving it re-checks the cases that use the record, and says so first.
  await expect(
    mine.getByText(/^Saving re-checks the (1 )?open cases? that uses? this record\.$/),
  ).toBeVisible();
  const sent = mine.waitForResponse(
    (r) => r.request().method() === "PATCH" && /\/records\/[^/]+$/.test(new URL(r.url()).pathname),
  );
  await field.press("Enter");
  const response = await sent;
  expect(response.status()).toBe(200);
  // What the field opened with goes with the change, so a change made since is not replaced unseen.
  expect(response.request().postDataJSON()).toMatchObject({
    values: { vendor: `Contoso ${atApproval.run}` },
    expected: { vendor: expect.stringContaining("Northwind") },
  });
  await expect(mine.getByText("Done: Change Vendor.")).toBeVisible({ timeout: 15_000 });
  const detail = await api(requester.ctx).get<CaseDetail>(atApproval.casePath);
  expect(detail.facts.find((f) => f.slug === "vendor")).toBeUndefined();
  // The record's name retitles its cases in a job of its own.
  await expect
    .poll(async () => (await api(requester.ctx).get<CaseDetail>(atApproval.casePath)).title)
    .toContain(`Contoso ${atApproval.run}`);
  expect(await axe(mine)).toEqual([]);
  await requesting.close();
});
