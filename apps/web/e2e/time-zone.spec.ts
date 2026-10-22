import { expect, marker, test } from "./support/fixtures.ts";
import { startPurchase } from "./support/purchase.ts";

// Times in the reader's own zone (wave 7, CMP-3): a reader in New York hears each history entry's
// exact time in New York's, named, sees it in a tooltip on focus, and a list's day is New York's.

test.use({ timezoneId: "America/New_York" });

test("a reader in New York reads a case's times in New York's zone", async ({ page, signedIn }) => {
  const admin = await signedIn("admin");
  const run = marker();
  const started = await startPurchase({ requester: admin.ctx, marker: run });
  await page.goto(`/projects/purchasing/cases/${started.caseId}?tab=history`);
  const when = page.getByRole("tabpanel").locator("time[datetime]").first();
  const at = (await when.getAttribute("datetime")) as string;
  const zoned = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "America/New_York" }).format(
      new Date(at),
    );
  const day = zoned({ day: "numeric", month: "long", year: "numeric" });
  // "just now", and to a screen reader its exact time, named.
  await expect(when).toContainText(new RegExp(`, ${day}, \\d{2}:\\d{2} E[DS]T$`));
  // Its tooltip shows it on hover, or reached by the keyboard.
  await when.hover();
  await expect(page.getByText(new RegExp(`^${day}, \\d{2}:\\d{2} E[DS]T$`))).toBeVisible();
  // A list's age column says the day and time in New York's zone to a screen reader.
  await page.goto(`/projects/purchasing/cases?q=${run}`);
  await expect(page.locator("time[datetime]").first()).toContainText(
    new RegExp(`${day}, \\d{2}:\\d{2} E[DS]T`),
  );
});
