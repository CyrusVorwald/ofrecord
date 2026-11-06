import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, onlyInboxOn, onlyWorkOn, test } from "./support/fixtures.ts";
import { remindApproverNow, reminderDueNow } from "./support/notices.ts";
import { expectNoAxeViolations, phone, toast } from "./support/page.ts";
import { driveToApproval } from "./support/purchase.ts";
import { inboxRow, noticeRow } from "./support/work.ts";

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

/** Opens "Remind me at" on the case shown: ⇧H, or on a phone the case's menu. */
async function openRemindMe(page: Page) {
  if (phone(page)) {
    await page.getByRole("button", { name: "Case actions" }).click();
    await page.getByRole("menuitem", { name: "Remind me…" }).click();
  } else await page.keyboard.press("Shift+H");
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
  // The badge leaves the reminders out: My work counts every ask they repeat (review S1).
  const approver = api(atApproval.approver.ctx);
  const badge = async () => (await approver.get<{ unread: number }>("/api/v1/inbox/count")).unread;
  const before = await badge();
  await remindApproverNow(databaseUrl as string, [atApproval.caseId, other.caseId]);
  expect(await badge()).toBe(before);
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
  await expectNoAxeViolations(page);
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
  await expectNoAxeViolations(page);
});

test("Remind me sets a reminder on the case, which lands in the Inbox at its time", async ({
  page,
  atApproval,
}) => {
  test.skip(!databaseUrl, "Needs DATABASE_URL to bring the reminder's time to now.");
  test.setTimeout(120_000);
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await openRemindMe(page);
  const dialog = page.getByRole("dialog", { name: "Remind me at" });
  await dialog.getByRole("option", { name: /^An hour from now/ }).click();
  const set = toast(page, /^Reminder set for/);
  await expect(set).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove reminder" })).toBeVisible();
  await expectNoAxeViolations(page);
  // Undo takes it away again (review N9).
  await set.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: "Remove reminder" })).toHaveCount(0);
  // A time typed, as Linear's command input reads it.
  await openRemindMe(page);
  await dialog.getByRole("combobox", { name: "Remind me at…" }).fill("in 2 minutes");
  await page.keyboard.press("Enter");
  await expect(toast(page, /^Reminder set for \d{2}:\d{2}$/)).toBeVisible();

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
  await expectNoAxeViolations(page);
  // Held at the screen's top as the case scrolls, Done stays in reach (wave 7, D-9).
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(done).toBeInViewport();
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

test("⇧H on a My work row sets a reminder about its case", async ({ page, atApproval }) => {
  test.skip(phone(page), "A phone has no keys; the row's menu offers it.");
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await row.focus();
  await page.keyboard.press("Shift+H");
  const dialog = page.getByRole("dialog", { name: "Remind me at" });
  await dialog.getByRole("combobox", { name: "Remind me at…" }).fill("tomorrow 9am");
  await page.keyboard.press("Enter");
  await expect(toast(page, /^Reminder set for/)).toBeVisible();
  const mine = await api(atApproval.approver.ctx).get<{ items: { case_id: string }[] }>(
    "/api/v1/reminders",
  );
  expect(mine.items.map((r) => r.case_id)).toContain(atApproval.caseId);
});

test("Done on a phone goes to the Inbox, though the reader opened a file within the case (review S4)", async ({
  page,
  atApproval,
}) => {
  test.skip(!phone(page), "Narrower than the split, a row opens its case.");
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  await noticeRow(page, atApproval.caseNumber).tap();
  await expect(page).toHaveURL(new RegExp(`/cases/${atApproval.caseId}\\?.*opened=inbox`));
  // On a phone the case opens at its requirement, whose files are listed with it.
  await page
    .getByRole("link", { name: /^Quote/ })
    .first()
    .tap();
  await expect(page).toHaveURL(/file=/);
  await page.getByRole("region", { name: "Inbox" }).getByRole("button", { name: "Done" }).tap();
  await expect(page).toHaveURL(/\/inbox$/);
});
