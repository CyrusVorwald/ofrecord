import { api } from "./support/api.ts";
import { expect, onlyInboxOn, onlyWorkOn, test } from "./support/fixtures.ts";
import { axe, phone } from "./support/page.ts";
import { noticeRow } from "./support/work.ts";

// Wave 7, inbox-work: a Return pauses the approver's deadline and keeps the case in My work under
// "Waiting on the requester" (owner decision 2026-10-21); the Inbox row names the event and says
// where its ask stands (IW-1); My work groups by what the checks found (IW-3); and the home view
// is the person's choice (OWN-1).

test("a returned case stays in My work under Waiting on the requester, its deadline paused, and the Inbox says what it waits for", async ({
  page,
  atApproval,
}) => {
  const approver = api(atApproval.approver.ctx);
  await approver.post(`${atApproval.casePath}/decide`, {
    requirement_id: "approval",
    outcome: "Return",
    rationale: `The quote is out of date ${atApproval.run}.`,
  });
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const returned = page
    .getByRole("list", { name: "Waiting on the requester" })
    .getByRole("link")
    .filter({ hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`) });
  await expect(returned).toContainText("Waiting for Quote and justification to be resubmitted.");
  await expect(returned).toContainText("Paused");
  await expect(returned).toContainText(
    "Its deadline is paused until Quote and justification is resubmitted.",
  );
  expect(await axe(page)).toEqual([]);
  await returned.click();
  await expect(page).toHaveURL(
    `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`,
  );
  await expect(
    page.getByText("Its deadline is paused until Quote and justification is resubmitted.").first(),
  ).toBeVisible();

  // The Inbox row names what happened, and that the ask now waits for the resubmission.
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, atApproval.caseNumber);
  await expect(row).toContainText("Approval was assigned to you.");
  await expect(row).toContainText("Waiting for Quote and justification to be resubmitted.");
  await expect(row).not.toContainText("is waiting on you");
  expect(await axe(page)).toEqual([]);
});

test("My work groups by what the checks found, the quote's concern first, and never says ready", async ({
  page,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await page.getByRole("button", { name: /^Display options/ }).click();
  await page.getByRole("menuitemradio", { name: "What the checks found" }).click();
  await expect(page).toHaveURL(/grouping=checks/);
  // The fixture's check finds the quote does not name Acme: a concern.
  const concerns = page.getByRole("list", { name: "A check found a concern" });
  const row = concerns.getByRole("link").filter({
    hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`),
  });
  await expect(row).toContainText(/\d+ concerns?/);
  await expect(page.getByText(/ready to approve/i)).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  if (!phone(page)) {
    // Back puts the deadline's groups back.
    await page.goBack();
    await expect(page).not.toHaveURL(/grouping=checks/);
  }
});

test("the home view is the person's choice, set in Preferences, and / lands there", async ({
  page,
  signedIn,
}) => {
  // The reviewer: no other test opens / as them, so the choice reaches no one else's run.
  const reviewer = await signedIn("reviewer");
  try {
    await page.goto("/settings/preferences");
    const select = page.getByRole("combobox", { name: "Home view" });
    await select.selectOption("work");
    await page.getByRole("button", { name: "Save home view" }).click();
    await expect(page.getByRole("button", { name: "Save home view" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(await axe(page)).toEqual([]);
    await page.goto("/");
    await expect(page).toHaveURL(/\/work$/);
    // G then H goes home from anywhere.
    await page.goto("/inbox");
    await page.getByRole("heading", { level: 1, name: "Inbox" }).waitFor({ state: "attached" });
    await page.keyboard.press("g");
    await page.keyboard.press("h");
    await expect(page).toHaveURL(/\/work$/);
  } finally {
    await api(reviewer.ctx).patch("/api/v1/me/preferences", { home_view: null });
  }
  await page.goto("/");
  await expect(page).toHaveURL(/\/inbox$/);
});
