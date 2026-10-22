import { expect, marker, test } from "./support/fixtures.ts";
import { startPurchase } from "./support/purchase.ts";

// Times in the reader's own zone (wave 7, CMP-3): a reader in New York sees each history entry's
// exact time in New York's, named, on hover, and the list's day is New York's.

test.use({ timezoneId: "America/New_York" });

test("a reader in New York reads a case's times in New York's zone", async ({ page, signedIn }) => {
  const admin = await signedIn("admin");
  const started = await startPurchase({ requester: admin.ctx, marker: marker() });
  await page.goto(`/projects/purchasing/cases/${started.caseId}?tab=history`);
  const when = page.locator("time[title]").first();
  await expect(when).toHaveAttribute("title", /, \d{2}:\d{2} E[DS]T$/);
  const instant = new Date((await when.getAttribute("datetime")) as string);
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "America/New_York",
  }).format(instant);
  await expect(when).toHaveAttribute("title", new RegExp(`^${day}, `));
});
