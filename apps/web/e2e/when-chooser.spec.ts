import { expect, onlyInboxOn, test } from "./support/fixtures.ts";
import { axe, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { expectStill } from "./support/stability.ts";
import { noticeRow } from "./support/work.ts";

// Wave 7, daily walkthrough slice B (D-3, D-4): one When chooser for Snooze and Remind me, its
// typed line at the top, as Linear's H and ⇧H open one command menu.

test("H, a typed time and Enter snooze a notice: 2 presses and the typing", async ({
  page,
  atApproval,
}) => {
  test.skip(phone(page), "A phone has no keys; its bar's Snooze opens the same list as a sheet.");
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, atApproval.caseNumber);
  await row.click();
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const clock = pane.getByRole("button", { name: "Snooze" });
  // Held still once the pane has settled: its parts arrive on reads of their own.
  await expect(async () => expectStill(page, clock, "hover")).toPass();
  await expectPresses(
    page,
    async () => {
      await page.keyboard.press("h");
      const field = page.getByRole("combobox", { name: "Snooze until…" });
      await expect(field).toBeFocused();
      await field.pressSequentially("tomorrow 9am");
      await expect(page.getByRole("option", { name: /^Tomorrow at 09:00/ })).toBeVisible();
      expect(await axe(page)).toEqual([]);
      await page.keyboard.press("Enter");
    },
    2,
  );
  await expect(
    toast(page, new RegExp(`^Snoozed Case ${atApproval.caseNumber} until .*09:00$`)),
  ).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("the chooser opens beside the pane's clock, moves nothing, and Escape hands focus back", async ({
  page,
  atApproval,
}) => {
  test.skip(phone(page), "The pane shows from 1280 px.");
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  await noticeRow(page, atApproval.caseNumber).click();
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const clock = pane.getByRole("button", { name: "Snooze" });
  await expect(async () => expectStill(page, clock, "hover")).toPass();
  await expectStill(page, clock, "press");
  const field = page.getByRole("combobox", { name: "Snooze until…" });
  await expect(field).toBeFocused();
  // Text that reads as no time says how to write one, in the same row's place.
  await field.pressSequentially("whenever");
  await expect(page.getByRole("option", { name: /^Try Friday 14:00/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(clock).toBeFocused();
});

test("⇧H on the case, a typed time and Enter set a reminder whose chip says when", async ({
  page,
  atApproval,
}) => {
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  if (phone(page)) {
    await page.getByRole("button", { name: "Case actions" }).click();
    await page.getByRole("menuitem", { name: "Remind me…" }).click();
  } else await page.keyboard.press("Shift+H");
  const chooser = page.getByRole("dialog", { name: "Remind me at" });
  await chooser.getByRole("combobox", { name: "Remind me at…" }).fill("in 2 hours");
  await expect(chooser.getByRole("option", { name: /^In 2 hours/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(toast(page, /^Reminder set for/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove reminder" })).toBeVisible();
});

test("on a phone, the bar's Snooze opens the list as a sheet, and a preset snoozes", async ({
  page,
  atApproval,
}) => {
  test.skip(!phone(page), "Narrower than the split, a row opens its case with the Inbox's bar.");
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  await noticeRow(page, atApproval.caseNumber).tap();
  const bar = page.getByRole("region", { name: "Inbox" });
  await bar.getByRole("button", { name: "Snooze" }).tap();
  const sheet = page.getByRole("dialog", { name: "Snooze until" });
  await expect(sheet).toBeVisible();
  const box = await sheet.boundingBox();
  // A bottom sheet: it meets the foot of the screen.
  expect(Math.round((box?.y ?? 0) + (box?.height ?? 0))).toBe(page.viewportSize()?.height);
  expect(await axe(page)).toEqual([]);
  await sheet.getByRole("option", { name: /^Tomorrow/ }).tap();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(
    toast(page, new RegExp(`^Snoozed Case ${atApproval.caseNumber} until`)),
  ).toBeVisible();
});
