import { expect, marker, onlyInboxOn, onlyWorkOn, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, modifier, openPalette } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { anotherAtApproval } from "./support/purchase.ts";

// The shell's keys, its phone tab bar, and the palette's ranking (wave 7, p2-shell: SC-5, KB-7,
// D-8, D-9, D-11, SHE-X4).

test("C starts a case from the Inbox, G then S goes to Settings, and [ folds the sidebar and unfolds it", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // A phone has no keys.
  await signedIn("admin");
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  await page.locator("#main").focus();
  await page.keyboard.press("c");
  await expect(page).toHaveURL(/\/new$|\/cases\/new/);
  await page.goto("/inbox");
  await page.locator("#main").focus();
  await page.keyboard.press("g");
  await page.keyboard.press("s");
  await expect(page).toHaveURL(/\/settings/);

  await page.goto("/inbox");
  const sidebar = page.locator('[data-slot="sidebar"][data-state]').first();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  const main = page.locator("#main");
  const before = (await main.boundingBox())?.x ?? 0;
  await main.focus();
  await page.keyboard.press("[");
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect.poll(async () => (await main.boundingBox())?.x ?? 0).toBeLessThan(before);
  // Folded as the reader left it, across a reload; the header's toggle names the key.
  await page.reload();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(page.getByRole("button", { name: "Toggle sidebar" })).toHaveAttribute(
    "aria-keyshortcuts",
    "[",
  );
  await page.locator("#main").focus();
  await page.keyboard.press("[");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
});

test("C from the Inbox opens New case in the Project the reader was last in, which names it and offers another (SC-4)", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // A phone has no keys.
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Last shown ${marker()}`);
  try {
    // Shown once, the Project is remembered; nothing was started yet, so no process is.
    await page.goto(`/projects/${slug}/cases`);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeAttached();
    await page.goto("/inbox");
    await page.locator("#main").focus();
    await page.keyboard.press("c");
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/new`));
    const dialog = page.getByRole("dialog", { name: "New purchase request" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Another project" })).toHaveAttribute(
      "href",
      "/new",
    );
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("with single-key shortcuts off, J, C and [ do nothing and Ctrl or Cmd with K still opens the palette", {
  tag: "@desktop",
}, async ({ page, person, origin, atApproval }) => {
  // A phone has no keys. Two notices of the approver's own, so J has a row to move to.
  test.slow();
  const second = await anotherAtApproval(person, origin, `${atApproval.run}-b`);
  await onlyInboxOn(page, [atApproval.caseId, second.caseId]);
  // The person's preference, as whoami answers it to this page alone: the shared test people keep
  // theirs on for every other worker.
  await page.route("**/api/v1/whoami", async (route) => {
    const answer = await route.fetch();
    const body = await answer.json();
    await route.fulfill({
      response: answer,
      json: { ...body, member: { ...body.member, single_key_shortcuts: false } },
    });
  });
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  const sidebar = page.locator('[data-slot="sidebar"][data-state]').first();
  await page.locator("#main").focus();
  for (const key of ["j", "c", "["]) await page.keyboard.press(key);
  await expect(page).toHaveURL(/\/inbox$/);
  // A row with focus hears no J either: the cursor stays on it (S2).
  const notices = page.getByRole("region", { name: "Notices" }).getByRole("link");
  // Two notices, so J has a row to move to were it heard.
  await expect(notices).toHaveCount(2);
  const first = notices.first();
  await first.focus();
  await page.keyboard.press("j");
  await expect(first).toBeFocused();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await page.keyboard.press(`${await modifier(page)}+/`);
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help.getByText(/Single-key shortcuts are off/)).toBeVisible();
  await page.keyboard.press("Escape");
  await openPalette(page);
});

test("⌘K, a case's word, Enter goes to the case: three presses, the case ranked above the filters (D-8)", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // The keys' path.
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  // ⌘K and Enter, typing aside: the walkthrough's three with the typed word counted as one.
  await expectPresses(
    page,
    async () => {
      await openPalette(page);
      await page.keyboard.type(atApproval.run);
      const found = page.getByRole("option", {
        name: new RegExp(`^Case ${atApproval.caseNumber}`),
      });
      await expect(found).toBeVisible();
      await expect(page.getByRole("option").first()).toHaveAccessibleName(
        new RegExp(`^Case ${atApproval.caseNumber}`),
      );
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`/cases/${atApproval.caseId}`));
    },
    2,
  );
});

test("on a phone the tab bar holds the Inbox and My work with their counts, and Search", {
  tag: "@phone",
}, async ({ page, person, origin, atApproval }) => {
  // The tab bar is a phone's. Two rows waiting on the approver, since the selection bar shows
  // from two.
  test.slow();
  const second = await anotherAtApproval(person, origin, `${atApproval.run}-b`);
  await onlyWorkOn(page, [atApproval.caseId, second.caseId]);
  await page.goto("/inbox");
  const bar = page.getByRole("navigation", { name: "Places" });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("link", { name: /^My work/ })).toContainText(/\d+ waiting on you/);
  // One Search on the screen, the bar's: the Inbox's header keeps its name (SHE-X4).
  await expect(
    page.locator("#main header").getByRole("button", { name: "Search or go to" }),
  ).toHaveCount(0);
  for (const target of await bar.locator("a, button").all())
    expect((await target.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
  await expectNoAxeViolations(page);
  await bar.getByRole("link", { name: /^My work/ }).tap();
  await expect(page).toHaveURL(/\/work/);
  // Rows selected, their bar takes the foot and the tab bar steps aside (S3). The bar shows from
  // two rows.
  const rows = page.getByRole("region", { name: "Waiting on you" }).getByRole("link");
  for (const n of [0, 1]) {
    await rows.nth(n).click({ button: "right" });
    await page
      .getByRole("menu")
      .getByRole("menuitem", { name: /^Select/ })
      .click();
    // The first menu gone before the second press, so that press finds one menu.
    if (n === 0) await expect(page.getByRole("menu")).toHaveCount(0);
  }
  // Escape at once, while the last menu may still be fading out with focus on Select: it is the
  // page's even so, and clears the selection. This reproduces only by timing (2 of 10 on the base);
  // lib/actions.test.ts proves the fence.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Selected rows" })).toBeHidden();
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Search or go to" }).tap();
  await expect(page.getByRole("combobox", { name: "Search or go to" })).toBeFocused();
  await page.getByRole("button", { name: "Cancel" }).tap();
  // Inside a case the page's own bar takes the foot.
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeAttached();
  await expect(bar).toHaveCount(0);
});
