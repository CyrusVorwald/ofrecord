import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import {
  nextFrames,
  openOrganizationMenu,
  openPalette,
  openSidebar,
  phone,
} from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// What every page shares (wave 7, the shell): each page's title and the announcement of where a
// navigation arrived, Try again where a read failed, the palette's search across Projects and its
// settings, every Project in the sidebar, the Project last shown, and forced colours.

test("each page names itself in the title, as Linear's do", async ({ page, atApproval }) => {
  const started = atApproval;
  const detail = await api(atApproval.approver.ctx).get<CaseDetail>(started.casePath);

  await page.goto("/inbox");
  await expect(page).toHaveTitle(/^Inbox( \((\d+|99\+)\))?$/);
  await page.goto("/projects/purchasing/cases");
  await expect(page).toHaveTitle("Purchasing › Cases");
  await page.goto(`/projects/purchasing/cases/${started.caseId}`);
  await expect(page).toHaveTitle(`Case ${started.caseNumber} ${detail.title}`);
  await page.goto(`/projects/purchasing/objects/purchase-request/records/${detail.case.record_id}`);
  await expect(page).toHaveTitle(detail.title);
  await page.goto("/settings/notifications");
  await expect(page).toHaveTitle("Notifications");
});

test("a page still loading is titled by what it loads, never the last page's name (SC-1)", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  await page.goto("/inbox");
  await expect(page).toHaveTitle(/^Inbox/);
  // My work's reads held past the second the router waits before it shows the loading bar.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/assignments/, async (route) => {
    await held;
    await route.continue();
  });
  await openSidebar(page);
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "My work" })
    .click();
  await expect(page.getByRole("progressbar", { name: "Loading the page" })).toBeVisible();
  await expect(page).toHaveTitle("My work");
  release();
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await expect(page).toHaveTitle(/^My work/);
});

test("a navigation from the sidebar says the page it arrived at", async ({ page, signedIn }) => {
  await signedIn("requester");
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  const announcer = page.locator("#route-announcer");
  await expect(announcer).toHaveAttribute("aria-live", "polite");
  await openSidebar(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL(/\/inbox/);
  await expect(announcer).toHaveText(/^Inbox/);
});

test("a read that failed offers Try again, which reads it again", async ({ page, signedIn }) => {
  await signedIn("requester");
  let failures = 0;
  // Twice, since a read is tried once more by itself after a server's failure.
  await page.route(/\/api\/v1\/projects\/[^/]+\/cases\?/, (route) =>
    failures++ < 2
      ? route.fulfill({ status: 500, contentType: "text/html", body: "<p>Down</p>" })
      : route.continue(),
  );
  await page.goto("/projects/purchasing/cases");
  await expect(page.getByRole("heading", { name: "The cases could not be loaded" })).toBeVisible();
  await expect(page.getByText("The server sent an answer the app could not read.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "The cases could not be loaded" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
});

test("the palette finds a case in another Project and searches every case", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const name = `Monitoring ${run}`;
  const { slug } = await projectWithTemplate(admin.ctx, name);
  try {
    const started = await startPurchase({
      requester: admin.ctx,
      marker: run,
      projectSlug: slug,
      vendor: `Quillon ${run}`,
    });
    // The page's timers on a clock the test runs past the search field's wait, installed first.
    await page.clock.install();
    await page.goto("/projects/purchasing/cases");
    // Exact: the worker's Purchasing may hold no case, and its "No cases yet" is a heading too.
    await expect(page.getByRole("heading", { name: "Cases", exact: true })).toBeAttached();
    const field = await openPalette(page);
    await field.fill(`Quillon ${run}`);
    const found = page.getByRole("option", {
      name: new RegExp(`^Case ${started.caseNumber} in ${name}`),
    });
    await expect(found).toBeVisible();
    await found.click();
    await expect(page).toHaveURL(`/projects/${slug}/cases/${started.caseId}`);

    // The last row opens every case the search finds, here none.
    await openPalette(page);
    await page.getByRole("combobox", { name: "Search or go to" }).fill(`zzz${run}`);
    await page.getByRole("option", { name: `Search everything for zzz${run}` }).click();
    await expect(page).toHaveURL(new RegExp(`/search\\?q=zzz${run}`));
    await expect(page).toHaveTitle("Search");
    await expect(page.getByRole("heading", { name: `No cases match zzz${run}` })).toBeVisible();
    const searchbox = page.getByRole("searchbox", { name: "Search cases" });
    await searchbox.fill(`Quillon ${run}`);
    await expect(page.getByRole("list", { name })).toContainText(`Case ${started.caseNumber}`);
    await expect(page).toHaveURL(/\/search\?q=Quillon/);

    // A second search from the palette, on the search page, is the one shown and kept.
    await openPalette(page);
    await page.getByRole("combobox", { name: "Search or go to" }).fill(`yyy${run}`);
    await page.getByRole("option", { name: `Search everything for yyy${run}` }).click();
    await expect(page).toHaveURL(new RegExp(`/search\\?q=yyy${run}`));
    await expect(searchbox).toHaveValue(`yyy${run}`);
    // Past the 250 ms the field waits before it searches what was typed (SEARCH_MS).
    await page.clock.runFor(1_000);
    await nextFrames(page);
    await expect(page).toHaveURL(new RegExp(`/search\\?q=yyy${run}`));

    // Back shows the search before it, in the field and the list, and stays there.
    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=Quillon/);
    await expect(searchbox).toHaveValue(`Quillon ${run}`);
    await expect(page.getByRole("list", { name })).toContainText(`Case ${started.caseNumber}`);
    await page.clock.runFor(1_000);
    await nextFrames(page);
    await expect(page).toHaveURL(/\/search\?q=Quillon/);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a Project renamed while the search page is open shows its new name there", {
  tag: "@once",
}, async ({ page, signedIn }) => {
  const admin = await signedIn("admin");
  const run = marker();
  const name = `Renaming ${run}`;
  const { id, slug } = await projectWithTemplate(admin.ctx, name);
  try {
    const started = await startPurchase({
      requester: admin.ctx,
      marker: run,
      projectSlug: slug,
      vendor: `Quillon ${run}`,
    });
    await page.goto(`/search?q=${encodeURIComponent(`Quillon ${run}`)}`);
    await expect(page.getByRole("list", { name })).toContainText(`Case ${started.caseNumber}`);
    // Renamed elsewhere: project.changed reaches the tab, with no navigation here (G-5).
    const renamed = `Renamed ${run}`;
    await api(admin.ctx).patch(`/api/v1/projects/${id}`, { name: renamed });
    await expect(page.getByRole("list", { name: renamed })).toContainText(
      `Case ${started.caseNumber}`,
    );
    await expect(page).toHaveURL(/\/search\?q=Quillon/);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the palette reaches every settings section and Invite people", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/settings/members");
  await expect(page.getByRole("heading", { name: "Members", level: 1 })).toBeVisible();
  let field = await openPalette(page);
  await field.fill("webhook");
  await page.getByRole("option", { name: "Webhooks" }).click();
  await expect(page).toHaveURL(/\/settings\/webhooks$/);

  await page.goto("/inbox");
  field = await openPalette(page);
  await field.fill("invite");
  await page.getByRole("option", { name: "Invite people" }).click();
  await expect(page).toHaveURL(/\/settings\/members/);
  await expect(page.getByRole("form", { name: "Invite people" })).toBeVisible();
});

test("every Project is a group in the sidebar, one press from its cases", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const name = `Finance office ${marker()}`;
  const { slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await page.goto("/projects/purchasing/cases");
    await openSidebar(page);
    const projects = page
      .getByRole("navigation", { name: "Main" })
      .getByRole("list", { name: "Projects" });
    const group = projects
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name }) });
    await expect(projects.getByRole("button", { name: "Purchasing" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await group.getByRole("button", { name }).click();
    await group.getByRole("link", { name: "Cases" }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases`));
    await expect(page.getByRole("navigation", { name: "breadcrumb" })).toContainText(name);

    // The Project last shown is the shell's Project off a Project's page.
    await openSidebar(page);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Inbox" })
      .click();
    await expect(page).toHaveURL(/\/inbox/);
    await page.reload();
    await openSidebar(page);
    // Off a project's page New case goes across the projects (CMP-8); the group stays open. The
    // sidebar's: an empty Inbox offers New case in a Project too.
    await expect(
      page.locator('[data-sidebar="header"]').getByRole("link", { name: "New case" }),
    ).toHaveAttribute("href", "/new");
    // The groups stay as they were left.
    await expect(group.getByRole("button", { name })).toHaveAttribute("aria-expanded", "true");
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the Organization's menu opens Members with the invite form", async ({ page, signedIn }) => {
  await signedIn("admin");
  await page.goto("/work");
  await openOrganizationMenu(page);
  await page.getByRole("menuitem", { name: "Invite people" }).click();
  await expect(page).toHaveURL(/\/settings\/members/);
  await expect(page.getByRole("form", { name: "Invite people" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Email" })).toBeFocused();
});

test("a folded sidebar stays folded after a reload, and the header offers the palette", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // Folding is the desktop sidebar's.
  await signedIn("requester");
  await page.goto("/work");
  const sidebar = page.locator('[data-slot="sidebar"][data-state]');
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  // The sidebar holds the palette's control, so the header has none.
  await expect(page.getByRole("button", { name: "Search or go to" })).toHaveCount(1);
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await page.reload();
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  // Folded, the sidebar's Search is out of reach, and the page header offers it instead.
  await page.locator("#main").getByRole("button", { name: "Search or go to" }).click();
  await expect(page.getByRole("combobox", { name: "Search or go to" })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Toggle sidebar" }).click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
});

test("in forced colours the palette's highlighted item and the current place stand out", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/work");
  await expect(page.getByRole("heading", { name: "My work" })).toBeAttached();
  await openPalette(page);
  const options = page.getByRole("option");
  await expect(options.nth(1)).toBeVisible();
  const background = (index: number) =>
    options.nth(index).evaluate((el) => getComputedStyle(el).backgroundColor);
  const highlighted = await page
    .locator('[data-slot="command-item"][data-highlighted]')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(highlighted).not.toBe(await background(1));
  await page.keyboard.press("Escape");
  if (!phone(page)) {
    const current = page.locator('[data-slot="sidebar-menu-button"][data-active]');
    const other = page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Inbox" });
    expect(await current.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
      await other.evaluate((el) => getComputedStyle(el).backgroundColor),
    );
  }
});

test("in forced colours a list's current row stands out from the rows beside it (SHE-X3)", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // A phone moves through a list by touch, with no current row.
  await signedIn("admin");
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/settings/members");
  const rows = page.getByRole("list", { name: "Active members" }).locator('[data-slot="item"]');
  await expect(rows.nth(1)).toBeVisible();
  await page.locator("#main").focus();
  await page.keyboard.press("j");
  await expect(rows.first()).toHaveAttribute("data-active", "");
  const background = (index: number) =>
    rows.nth(index).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await background(0)).not.toBe(await background(1));
});
