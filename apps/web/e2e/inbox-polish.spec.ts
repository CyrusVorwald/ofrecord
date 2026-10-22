import type { Page } from "@playwright/test";
import { requireService } from "./support/env.ts";
import { expect, marker, onlyInboxOn, test } from "./support/fixtures.ts";
import { remindApproverNow, reminderDueNow } from "./support/notices.ts";
import { axe, phone, toast } from "./support/page.ts";
import { driveToApproval } from "./support/purchase.ts";
import { noticeRow } from "./support/work.ts";

// Wave 7, p2-inbox: the automatic reminders fold into one Inbox row (IW-2); a person's own reminder
// about a case lands in their Inbox at its time (IW-7); and a case opened from the Inbox on a phone
// offers Done and Snooze as buttons (IW-8).

const databaseUrl = requireService("DATABASE_URL");

/** Shows only the Reminders row, and the rows of `caseIds`, of what the Inbox reads. */
async function onlyRemindersAnd(page: Page, caseIds: string[]) {
  await page.route(/\/api\/v1\/inbox(\?|$)/, async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as {
      items: { id: string; case: { id: string } | null; main: { kind: string } }[];
    };
    const ours = (row: (typeof body.items)[number]) =>
      row.case === null ? row.main.kind === "reminder" : caseIds.includes(row.case.id);
    return route.fulfill({
      response: answer,
      json: { ...body, items: body.items.filter(ours), next_cursor: null },
    });
  });
}

test("the reminders of several cases are one Inbox row, whose pane lists each ask", async ({
  page,
  atApproval,
  person,
  origin,
}) => {
  test.skip(!databaseUrl, "Needs DATABASE_URL to write the reminders the clock would.");
  test.setTimeout(120_000);
  const [requester, reviewer] = [await person("requester"), await person("reviewer")];
  const other = await driveToApproval({
    requester: requester.ctx,
    reviewer: reviewer.ctx,
    marker: marker(),
    baseURL: origin,
  });
  await remindApproverNow(databaseUrl as string, [atApproval.caseId, other.caseId]);
  await onlyRemindersAnd(page, [atApproval.caseId, other.caseId]);
  await page.goto("/inbox");
  const folded = page
    .getByRole("region", { name: "Notices" })
    .getByRole("link")
    .filter({ hasText: /^.*Reminders/ });
  await expect(folded).toHaveCount(1);
  await expect(folded).toContainText(/\d+ reminders/);
  await expect(folded).toContainText(/still wait/);
  // Neither case's own row repeats its reminder.
  for (const n of [atApproval.caseNumber, other.caseNumber])
    await expect(noticeRow(page, n)).not.toContainText("Reminder:");
  expect(await axe(page)).toEqual([]);
  await folded.click();
  if (phone(page)) {
    // Narrower than the split, it opens My work, which lists what it reminds of.
    await expect(page).toHaveURL(/\/work$/);
    return;
  }
  const pane = page.getByRole("region", { name: "Reminders" });
  const asks = pane.getByRole("list", { name: "What the reminders are about" });
  for (const n of [atApproval.caseNumber, other.caseNumber])
    await expect(
      asks.getByRole("link").filter({ hasText: new RegExp(`Case ${n}(?!\\d)`) }),
    ).toContainText("Still waiting on you.");
  await expect(pane.getByRole("link", { name: "Open My work" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test("Remind me sets a reminder on the case, which lands in the Inbox at its time", async ({
  page,
  atApproval,
}) => {
  test.skip(!databaseUrl, "Needs DATABASE_URL to bring the reminder's time to now.");
  test.setTimeout(120_000);
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (phone(page)) {
    await page.getByRole("button", { name: "Case actions" }).click();
    await page.getByRole("menuitem", { name: "Remind me…" }).click();
  } else await page.keyboard.press("Shift+H");
  const dialog = page.getByRole("dialog", { name: "Remind me at" });
  await dialog.getByRole("button", { name: /^An hour from now/ }).click();
  await expect(toast(page, /^Reminder set for/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove reminder" })).toBeVisible();
  expect(await axe(page)).toEqual([]);

  await reminderDueNow(databaseUrl as string, atApproval.caseId);
  await onlyInboxOn(page, atApproval.caseId);
  await expect(async () => {
    await page.goto("/inbox");
    await expect(noticeRow(page, atApproval.caseNumber)).toContainText(
      "You asked to be reminded about this case.",
      { timeout: 2_000 },
    );
  }).toPass({ timeout: 30_000 });
});

test("a case opened from the Inbox on a phone offers Done and Snooze as buttons", async ({
  page,
  atApproval,
}) => {
  test.skip(!phone(page), "Narrower than the split, a row opens its case.");
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, atApproval.caseNumber);
  await row.tap();
  await expect(page).toHaveURL(new RegExp(`/cases/${atApproval.caseId}\\?.*opened=inbox`));
  const bar = page.getByRole("region", { name: "Inbox" });
  await expect(bar.getByRole("button", { name: "Snooze" })).toBeVisible();
  const done = bar.getByRole("button", { name: "Done" });
  await expect(done).toBeVisible();
  expect((await done.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(await axe(page)).toEqual([]);
  await done.tap();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(row).toHaveCount(0);
  const said = toast(
    page,
    `Done for Case ${atApproval.caseNumber}. Approval still waits on you in My work`,
  );
  await expect(said).toBeVisible();
  await said.getByRole("button", { name: "Undo" }).tap();
  await expect(row).toBeVisible();
});
