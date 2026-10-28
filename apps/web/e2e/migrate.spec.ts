import type { HistoryEntryPublic } from "@ofrecord/schemas";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { addRequirement, choose, openCard, opened, toStack } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// Moving an open case to a new version from the earlier version's page, in a project of the test's
// own, so the shared Purchasing process never gains a version.

test("criterion 5: an administrator saves version 2 with a new review and moves a case on version 1 to it, with its preview", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(120_000);
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Migrate ${run}`);
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    const review = `Security review ${run}`;

    // Version 2 adds a review the Reviewed milestone requires.
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await addRequirement(page, review, "Review", "Legal", "Add step to Review");
    await openCard(page, "Reviewed");
    await choose(page, opened(page, "Reviewed"), "Requires", review);
    await toStack(page);
    await page.getByRole("button", { name: "Publish version 2" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);

    // Version 1's open case, followed from its count on the Versions tab, moved with its own preview.
    await page
      .getByRole("navigation", { name: "Process" })
      .getByRole("link", { name: "Versions" })
      .click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/versions`);
    // Version 1's row, by its link; a row's own lists hold list items too.
    const first = page
      .getByRole("list", { name: "Versions" })
      .getByRole("listitem")
      .filter({ has: page.getByRole("link", { name: "Version 1", exact: true }) });
    await first.getByRole("link", { name: "1", exact: true }).click();
    await expect(page).toHaveURL(
      `/projects/${slug}/processes/purchase-request/versions/1#open-cases`,
    );
    const section = page.getByRole("region", { name: "Open cases" });
    const row = section.getByRole("link", { name: new RegExp(`^Case ${started.caseNumber}`) });
    await expect(row).toBeVisible();
    await section.getByRole("button", { name: "Migrate to version 2" }).click();
    const name = `Migrate Case ${started.caseNumber}`;
    const act = page.getByRole("dialog", { name }).getByRole("button", { name });
    await expect(act).toBeFocused();
    await expect(act).toHaveAccessibleDescription(
      new RegExp(`^Moving Case ${started.caseNumber} to version 2 of its process.*${review}`),
    );
    const confirmation = await act.evaluate(
      (el) =>
        document.getElementById((el.getAttribute("aria-describedby") ?? "").split(" ")[0] ?? "")
          ?.textContent,
    );
    await act.click();
    await expect(row).toHaveCount(0);
    await expect(section.getByText("No open cases")).toBeVisible();

    // The case now runs on version 2: the review is on it, and its history says it moved.
    await page.goto(`/projects/${slug}/cases/${started.caseId}`);
    await expect(page.getByRole("link", { name: new RegExp(`^${review}`) })).toBeVisible();
    await expect(page.getByRole("link", { name: "Version 2", exact: true })).toHaveAttribute(
      "href",
      `/projects/${slug}/processes/purchase-request/versions/2`,
    );
    const entries = await api(admin.ctx).get<ListPage<HistoryEntryPublic>>(
      `${started.casePath}/history?limit=200`,
    );
    const moved = entries.items.find((e) => e.command === "migrate_case");
    expect(moved, "the migration is recorded").toBeTruthy();
    await page.getByRole("tab", { name: "History" }).click();
    await expect(page.getByText(moved?.sentence as string, { exact: true })).toBeVisible();
    test.info().annotations.push({ type: "confirmation", description: confirmation ?? "" });
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});
