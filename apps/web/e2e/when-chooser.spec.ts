import type { Page } from "@playwright/test";
import { expect, onlyInboxOn, onlyWorkOn, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { expectStill } from "./support/stability.ts";
import { chooseInboxRow, inboxRow, noticeRow } from "./support/work.ts";

// Wave 7, daily walkthrough slice B (D-3, D-4): one When chooser for Snooze and Remind me, its
// typed line at the top, as Linear's H and ⇧H open one command menu.

/**
 * Opens the case's row in the Inbox's pane and answers the row and the pane's clock, once held
 * still: the pane's parts arrive on reads of their own.
 */
async function paneClock(page: Page, c: { caseId: string; caseNumber: number }) {
  const row = await chooseInboxRow(page, c);
  const clock = page
    .getByRole("region", { name: `Case ${c.caseNumber}` })
    .getByRole("button", { name: "Snooze" });
  await expect(async () => expectStill(page, clock, "hover")).toPass();
  return { row, clock };
}

test("H, a typed time and Enter snooze a notice: 2 presses and the typing", async ({
  page,
  atApproval,
}) => {
  test.skip(phone(page), "A phone has no keys; its bar's Snooze opens the same list as a sheet.");
  const { row } = await paneClock(page, atApproval);
  await expectPresses(
    page,
    async () => {
      await page.keyboard.press("h");
      const field = page.getByRole("combobox", { name: "Snooze until…" });
      await expect(field).toBeFocused();
      await field.pressSequentially("tomorrow 9am");
      await expect(page.getByRole("option", { name: /^Tomorrow at 09:00/ })).toBeVisible();
      await expectNoAxeViolations(page);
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
  const { clock } = await paneClock(page, atApproval);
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
  await expectNoAxeViolations(page);
  await sheet.getByRole("option", { name: /^Tomorrow/ }).tap();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(
    toast(page, new RegExp(`^Snoozed Case ${atApproval.caseNumber} until`)),
  ).toBeVisible();
});

test("opened above a row near the window's foot, the chooser keeps its field still while typing narrows the list (review S8)", async ({
  page,
  atApproval,
}) => {
  test.skip(phone(page), "A phone opens it as a sheet from the foot of the screen.");
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const row = inboxRow(page, atApproval.caseNumber);
  await expect(row).toBeVisible();
  // Down to the window's foot, so the layer has no room below and opens above its row.
  await row.evaluate((el) => {
    const list = el.closest("ul") as HTMLElement;
    const room = window.innerHeight - el.getBoundingClientRect().bottom - 8;
    list.style.marginTop = `${room}px`;
  });
  await row.focus();
  await page.keyboard.press("Shift+H");
  const field = page.getByRole("combobox", { name: "Remind me at…" });
  await expect(field).toBeFocused();
  const [fieldBox, rowBox] = await Promise.all([field.boundingBox(), row.boundingBox()]);
  expect((fieldBox?.y ?? 0) + (fieldBox?.height ?? 0)).toBeLessThan(rowBox?.y ?? 0);
  // Each letter narrows the list; the field under the caret never moves.
  const at = await field.boundingBox();
  await field.pressSequentially("tomo");
  await expect(page.getByRole("option", { name: /^Tomorrow/ }).first()).toBeVisible();
  expect(await field.boundingBox()).toEqual(at);
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  // Escape keeps what was typed for the next open (CT-2, review N7).
  await row.focus();
  await page.keyboard.press("Shift+H");
  await expect(page.getByRole("combobox", { name: "Remind me at…" })).toHaveValue("tomo");
});
