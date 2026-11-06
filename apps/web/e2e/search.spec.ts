import { expect, marker, test } from "./support/fixtures.ts";
import { addToContext, expectNoAxeViolations } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";

// Search for a case (ADR 0014, section 7), against the running app and the dev profile's fake
// Microsoft 365, which answers from recorded Graph responses and reads no one's mail: the reviewer
// connects their Microsoft 365 account in Settings, Connected accounts, searches a case, sees leads
// from their mail, Teams, and files under the coverage note, attaches a mail lead, and finds it on
// the case's Context tab, marked as written outside.

test("connects Microsoft 365, searches a case as the person, and attaches a lead", async ({
  page,
  person,
}, testInfo) => {
  // One reviewer's grant: the desktop run alone connects it, so two runs never race over it; the
  // panel at phone width is its stories' (context-list.stories.tsx, SearchPhone).
  test.skip(testInfo.project.name !== "desktop", "The reviewer's one grant is desktop's.");
  test.setTimeout(120_000);
  const requester = await person("requester");
  const reviewer = await person("reviewer");
  const driven = await startPurchase({ requester: requester.ctx, marker: marker() });
  await page.context().addCookies((await reviewer.ctx.storageState()).cookies);

  await page.goto("/settings/accounts");
  const accounts = page.getByRole("list", { name: "Accounts" });
  await expect(accounts).toContainText("Microsoft 365 account");
  // An earlier run's grant is let go first, so this one connects afresh. The row shows Connect or
  // its actions once the accounts are read; wait for either before choosing.
  const connect = accounts.getByRole("button", { name: "Connect" });
  const actions = accounts.getByRole("button", { name: "Actions for Microsoft 365 account" });
  await expect(connect.or(actions)).toBeVisible();
  if (await actions.isVisible()) {
    await actions.click();
    await page.getByRole("menuitem", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Disconnect" }).click();
  }
  await connect.click();
  // The fake's sign-in passes the work account at once and sends the browser back, through two
  // redirects that a loaded machine stretches past the default wait.
  await expect(page.getByText("Your account is connected.")).toBeVisible({ timeout: 30_000 });
  await expect(accounts).toContainText("reviewer@example.com");
  // Connect asks for the first app; each other is asked for as it is wanted (N-scopes).
  // One grant may serve several apps (SharePoint's serves OneDrive), so add until none is left.
  // The menu's items render together, Disconnect last, so once it shows the Add items are counted.
  for (let left = 3; left > 0; left--) {
    await actions.click();
    await expect(page.getByRole("menuitem", { name: "Disconnect" })).toBeVisible();
    const add = page.getByRole("menuitem", { name: /^Add / }).first();
    if ((await add.count()) === 0) {
      await page.keyboard.press("Escape");
      break;
    }
    const app = ((await add.textContent()) ?? "").replace(/^Add /, "");
    await add.click();
    // Back from the fake's sign-in, the row says the grant now serves the app.
    await expect(accounts).toContainText(app, { timeout: 15_000 });
    await page.waitForLoadState("networkidle");
  }
  await expectNoAxeViolations(page);

  await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=context`);
  await addToContext(page, "Search apps and OfRecord");
  await page
    .getByRole("searchbox", { name: "Search connected apps and OfRecord" })
    .fill("retention");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Searched" })).toContainText(
    /Outlook, Microsoft Teams, SharePoint, and OneDrive as /,
  );
  const leads = page.getByRole("region", { name: "Leads" });
  await expect(leads).toContainText("Records retention policy 2026.docx");
  await expectNoAxeViolations(page);

  const lead = leads
    .getByRole("listitem")
    .filter({ hasText: "Certificate of insurance for the retention review" });
  await lead.getByRole("button", { name: "Add to case" }).click();
  await expect(lead.getByRole("button", { name: "Added" })).toBeDisabled();
  await page.getByRole("button", { name: "Close" }).click();
  const outlook = page.getByRole("region", { name: "Outlook" });
  await expect(outlook).toContainText("Certificate of insurance for the retention review");
  await expect(outlook).toContainText(/outside/);
});
