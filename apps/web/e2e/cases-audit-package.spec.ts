import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { projectWithTwoCases } from "./support/purchase.ts";

// An audit package over several cases against the running app (core depth plan, C7b), in a project
// of the test's own: asked for from the case list's menu while a filter is in force, and from a
// record's cases' menu, each followed in a toast until it is ready to download (wave 7, RL-12),
// never a block inserted above the list.

/** Long enough for a render that waits its turn behind the other tests' packages. */
const READY_MS = 120_000;

test("the case list packages the cases its filter shows, and a record's page the cases about it", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(2 * READY_MS + 60_000);
  const admin = await signedIn("admin");
  const run = marker();
  const { slug, started, removeAll } = await projectWithTwoCases(admin.ctx, "Packages", run);
  try {
    // With no filter in force the list's menu offers no package of it.
    await page.goto(`/projects/${slug}/cases`);
    await expect(page.getByRole("link").filter({ hasText: /^Case 2\D/ })).toBeVisible();
    const menu = page.getByRole("button", { name: "Case list actions" });
    await menu.click();
    const ask = page.getByRole("menuitem", { name: "Audit package for these cases" });
    await expect(page.getByRole("menuitem", { name: "Export CSV" })).toBeVisible();
    await expect(ask).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.goto(`/projects/${slug}/cases?view=active&final_state=active`);
    const first = page.getByRole("link").filter({ hasText: /^Case 2\D/ });
    const was = await first.boundingBox();
    await menu.click();
    await ask.click();
    await expect(page.getByText("Building the audit package…")).toBeVisible();
    // Nothing is inserted above the list.
    expect((await first.boundingBox())?.y).toBe(was?.y);
    const download = page.getByRole("button", { name: "Download" });
    await expect(page.getByText("Audit package ready")).toBeVisible({ timeout: READY_MS });
    await expectNoAxeViolations(page);
    const saved = page.waitForEvent("download");
    await download.click();
    expect((await saved).suggestedFilename()).toMatch(
      new RegExp(`^project-${slug}-audit-\\d{4}-\\d{2}-\\d{2}-\\d{6}\\.zip$`),
    );
    await page.getByRole("button", { name: "Dismiss" }).first().click();

    // A record's cases: the one case about it, from that project's menu in Cases.
    const [one] = started;
    const read = await api(admin.ctx).get<CaseDetail>(one?.casePath ?? "");
    await page.goto(`/projects/${slug}/objects/purchase-request/records/${read.case.record_id}`);
    const cases = page.getByRole("region", { name: "Cases" });
    await cases.getByRole("button", { name: /^Actions for the cases in / }).click();
    await page.getByRole("menuitem", { name: "Audit package for these cases" }).click();
    await expect(page.getByText("Audit package ready")).toBeVisible({ timeout: READY_MS });
    const again = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download" }).click();
    expect((await again).suggestedFilename()).toMatch(
      new RegExp(`^case-${one?.caseNumber}-audit-.*\\.zip$`),
    );
    await expectNoAxeViolations(page);
  } finally {
    await removeAll();
  }
});
