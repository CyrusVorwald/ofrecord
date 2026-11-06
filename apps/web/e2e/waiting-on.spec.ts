import { expect, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";

// Filtering a case list by the role a case waits on (wave 7, RL-4), against the running app: the
// Filter menu finds "Finance role" by typing, in 3 presses, as it finds a person.

test("Filter, fin, Enter shows the cases waiting on the Finance role, in 3 presses", async ({
  page,
  atReviews,
}) => {
  test.skip(phone(page), "On a phone the filters are a sheet of selects (RL-17, part 5).");
  // Submitted, the case waits on the Finance role's Budget review and the Legal role's.
  await page.goto(`/projects/purchasing/cases?q=${atReviews.run}`);
  await expect(page.getByRole("link").filter({ hasText: atReviews.run }).first()).toBeVisible();
  await expectPresses(
    page,
    async () => {
      await page.getByRole("combobox", { name: "Filter" }).click();
      await expect(page.getByRole("combobox", { name: "Filter by" })).toBeFocused();
      await page.keyboard.type("fin");
      await expect(page.getByRole("option", { name: /^Finance role/ })).toBeVisible();
      await page.keyboard.press("Enter");
    },
    3,
  );
  await expect(page).toHaveURL(/waiting_on_role=Finance/);
  await expect(page.getByText("Waiting on: Finance role")).toBeVisible();
  await expect(page.getByRole("link").filter({ hasText: atReviews.run }).first()).toBeVisible();
  // Scanned on the address read afresh, the chip kept, not while the list fades between reads.
  await page.reload();
  await expect(page.getByText("Waiting on: Finance role")).toBeVisible();
  await expect(page.getByRole("link").filter({ hasText: atReviews.run }).first()).toBeVisible();
  await expect(page.locator("[aria-busy=true]")).toHaveCount(0, { timeout: 15_000 });
  await expectNoAxeViolations(page);
});
