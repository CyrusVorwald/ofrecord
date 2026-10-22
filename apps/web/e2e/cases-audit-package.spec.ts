import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// An audit package over several cases against the running app (core depth plan, C7b), in a project
// of the test's own: asked for from the case list while a filter is in force, and from a record's
// cases, each shown where it was asked for until it is ready to download.

/** Long enough for a render that waits its turn behind the other tests' packages. */
const READY_MS = 120_000;

test("the case list packages the cases its filter shows, and a record's page the cases about it", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(2 * READY_MS + 60_000);
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Packages ${run}`);
  const started = [
    await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug }),
    await startPurchase({ requester: admin.ctx, marker: `${run}-b`, projectSlug: slug }),
  ];
  try {
    // With no filter in force the list offers no package of it.
    await page.goto(`/projects/${slug}/cases`);
    await expect(page.getByRole("link").filter({ hasText: /^Case 2\D/ })).toBeVisible();
    const ask = page.getByRole("button", { name: "Audit package for these cases" });
    await expect(ask).toHaveCount(0);

    await page.goto(`/projects/${slug}/cases?view=active&final_state=active`);
    await ask.click();
    const row = page.getByRole("listitem").filter({ hasText: /^As of/ });
    await expect(row.getByText("Generating")).toBeVisible();
    await expect(row.getByText("Stay on this page to download it when it is ready.")).toBeVisible();
    expect(await axe(page)).toEqual([]);
    const download = row.getByRole("button", {
      name: /^Download the package as of .*, \d{2}:\d{2}:\d{2} \S+$/,
    });
    await expect(download).toBeVisible({ timeout: READY_MS });
    await expect(page.getByRole("status").filter({ hasText: "ready" })).toHaveText(
      "The audit package is ready to download.",
    );
    const saved = page.waitForEvent("download");
    await download.click();
    expect((await saved).suggestedFilename()).toMatch(
      new RegExp(`^project-${slug}-audit-\\d{4}-\\d{2}-\\d{2}-\\d{6}\\.zip$`),
    );
    expect(await axe(page)).toEqual([]);

    // A record's cases: the one case about it, packaged as that case's own.
    const [first] = started;
    const read = await api(admin.ctx).get<CaseDetail>(first?.casePath ?? "");
    await page.goto(`/projects/${slug}/objects/purchase-request/records/${read.case.record_id}`);
    const cases = page.getByRole("region", { name: "Cases" });
    await cases.getByRole("button", { name: "Audit package for these cases" }).click();
    const recordDownload = cases.getByRole("button", { name: /^Download the package as of/ });
    await expect(recordDownload).toBeVisible({ timeout: READY_MS });
    const again = page.waitForEvent("download");
    await recordDownload.click();
    expect((await again).suggestedFilename()).toMatch(
      new RegExp(`^case-${first?.caseNumber}-audit-.*\\.zip$`),
    );
    expect(await axe(page)).toEqual([]);
  } finally {
    for (const c of started) await cleanUp(admin.ctx, c.casePath);
    await cleanUp(admin.ctx, undefined, slug);
  }
});
