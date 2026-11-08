import type { Page as BrowserPage } from "@playwright/test";
import { keptDraft, processIdOf, untilKept } from "./support/drafts.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { modifier } from "./support/page.ts";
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
    const save = page.getByRole("button", { name: "Publish version 2" });
    await expect(save).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await save.click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
    // The act's toast closed with its editor: nothing to undo, and the draft stays gone.
    await expect(page.getByRole("dialog", { name: "Removed Legal review" })).toHaveCount(0);
    await page.keyboard.press(`${await modifier(page)}+z`);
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

test("typing on while each kept save echoes back shows no change from another device (IN-3)", async ({
  page,
  signedIn,
}) => {
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Echoes ${marker()}`);
  const subject = async () => `process_id=${await processIdOf(admin.ctx, slug)}`;
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeVisible();
    const description = page.getByLabel("Description").first();
    await description.click();
    // To the end of the whole text, which a wrapped line's End is not.
    await description.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(el.value.length, el.value.length),
    );
    // About ten seconds of typing, each pause past the second a save waits for, so every save is
    // kept and its event comes back to this tab while it goes on typing.
    for (const word of [" one", " two", " three", " four", " five", " six", " seven", " eight"]) {
      await page.keyboard.type(word, { delay: 40 });
      await page.waitForTimeout(1_150);
      await expect(page.getByText("This draft changed on another device.")).toHaveCount(0);
    }
    await untilKept(admin.ctx, await subject());
    await expect
      .poll(async () => (await keptDraft(admin.ctx, await subject())) ?? "", { timeout: 15_000 })
      .toContain("seven eight");
    // The last save's own event comes back to this tab with nothing on the page to mark it, so a
    // wall-clock wait past its round trip stands in for it (quality web-2b, H-5).
    await page.waitForTimeout(1_500);
    await expect(page.getByText("This draft changed on another device.")).toHaveCount(0);
    await expect(description).toHaveValue(/one two three four five six seven eight$/);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a version saved in one tab is no conflict in the other that held the same draft (IN-3)", async ({
  page,
  signedIn,
  browser,
}) => {
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Two tabs ${marker()}`);
  const subject = async () => `process_id=${await processIdOf(admin.ctx, slug)}`;
  try {
    const edit = `/projects/${slug}/processes/purchase-request/edit`;
    const other = await anotherDevice(browser, admin.ctx);
    await page.goto(edit);
    await other.goto(edit);
    await expect(other.locator("#editor-heading")).toBeVisible();
    await page.getByLabel("Description").first().fill("Saved from the first tab.");
    await untilKept(admin.ctx, await subject());
    // The other tab, untouched, takes the same draft in.
    await expect(other.getByLabel("Description").first()).toHaveValue("Saved from the first tab.", {
      timeout: 15_000,
    });
    const saveIn = (p: BrowserPage) => p.getByRole("button", { name: /^Publish version \d+$/ });
    await expect(saveIn(page)).toHaveAccessibleName("Publish version 2");
    await saveIn(page).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/processes/purchase-request$`));
    // The other tab is told it was saved, with no conflict, and its button names the next number.
    await expect(
      other.getByText(/is now current|was published after the version you edited/),
    ).toHaveCount(0);
    await expect(saveIn(other)).toHaveAccessibleName("Publish version 3", { timeout: 15_000 });
    await expect(
      other.getByText(/is now current|was published after the version you edited/),
    ).toHaveCount(0);
    await expect(other.getByText("This draft changed on another device.")).toHaveCount(0);
    await other.context().close();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
