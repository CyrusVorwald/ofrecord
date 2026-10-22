import type { Page as BrowserPage } from "@playwright/test";
import { keptDraft, processIdOf, untilKept } from "./support/drafts.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";

// An editor's draft on the server (wave 7, AU-11) against the running app: a toast's Undo that
// never outlives its editor, and a draft from another device taken in or offered, each in a
// project of the test's own. Another definer told live is the API's stream test (events.test.ts),
// since the seed gives no second person definitions in a test's own project.

/** A second browser signed in as `ctx`'s person, as another device would be. */
async function anotherDevice(
  browser: import("@playwright/test").Browser,
  ctx: import("@playwright/test").APIRequestContext,
): Promise<BrowserPage> {
  const context = await browser.newContext();
  await context.addCookies((await ctx.storageState()).cookies);
  return context.newPage();
}

test("a toast's Undo closes once the version is saved, so nothing saved is undone and no draft comes back", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Undo after save ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await page.getByRole("button", { name: /^Legal review: / }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Removed Legal review" })).toBeVisible();
    const save = page.getByRole("button", { name: "Save as version 2" });
    await expect(save).toHaveAccessibleDescription(/^Save a new version of the process\./, {
      timeout: 15_000,
    });
    await save.click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
    // The act's toast closed with its editor: nothing to undo, and the draft stays gone.
    await expect(page.getByRole("dialog", { name: "Removed Legal review" })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByRole("dialog", { name: /^Undone/ })).toHaveCount(0);
    await untilKept(admin.ctx, `process_id=${await processIdOf(admin.ctx, slug)}`, true);
    await page.reload();
    await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a draft changed on another device is taken into an editor that changed nothing, and offered to one that did", async ({
  page,
  signedIn,
  browser,
}) => {
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Two devices ${marker()}`);
  const subject = async () => `process_id=${await processIdOf(admin.ctx, slug)}`;
  try {
    const edit = `/projects/${slug}/processes/purchase-request/edit`;
    const other = await anotherDevice(browser, admin.ctx);
    await other.goto(edit);
    await page.goto(edit);
    await expect(other.locator("#editor-heading")).toBeVisible();

    // This device removes a requirement; the other, untouched, takes it in.
    await page.getByRole("button", { name: /^Legal review: / }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await untilKept(admin.ctx, await subject());
    await expect(
      other.getByRole("dialog", { name: "Brought in your changes from another device." }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(other.getByRole("button", { name: /^Legal review: / })).toHaveCount(0);

    // Both change it: the other is asked which to keep.
    await other.getByLabel("Description").first().fill("Changed on the other device.");
    // Kept on the server before this device types, as two people a moment apart would be.
    await expect
      .poll(async () => (await keptDraft(admin.ctx, await subject())) ?? "", { timeout: 15_000 })
      .toContain("Changed on the other device.");
    await page.getByLabel("Description").first().fill("Changed on this device.");
    await expect(other.getByText("This draft changed on another device.")).toBeVisible({
      timeout: 15_000,
    });
    await other.getByRole("button", { name: "Use that one" }).click();
    await expect(other.getByLabel("Description").first()).toHaveValue("Changed on this device.");
    await other.context().close();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
