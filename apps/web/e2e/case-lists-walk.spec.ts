import type { Page } from "@playwright/test";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, modifier, phone, toast } from "./support/page.ts";
import { countPresses, expectPresses } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { boxOf, expectInPlace, expectStill } from "./support/stability.ts";

// Wave 7, records-lists part 3, the walkthrough's tasks 1 to 4 against the running app: a bulk act
// said at the press, a text filter typed into at once, a grouping change that never says something
// false, a search that says what its View leaves out, and a View saved shared in one form, its
// menu beside its tab, and a private View's link said plainly. Each test reads only its own cases.

const list = "/projects/purchasing/cases";
const rowOf = (page: Page, caseNumber: number) =>
  page
    .getByRole("link")
    .filter({ hasText: new RegExp(`^(Unread comments )?Case ${caseNumber}\\D`) });
const views = (page: Page) => page.getByRole("navigation", { name: "Views" });

test("a bulk Unfollow is said at the press, before the server answers, and Undo puts it back (RL-2, RL-14)", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The palette's keys are a desktop's.
  const run = marker();
  const { ctx } = await signedIn("requester");
  const [first, second] = await Promise.all([
    startPurchase({ requester: ctx, marker: run }),
    startPurchase({ requester: ctx, marker: run }),
  ]);
  // The requester follows what they started; one of the two no longer.
  const unfollowed = await ctx.post(
    `/api/v1/projects/${second.projectId}/cases/${second.caseId}/unfollow`,
    { data: {} },
  );
  expect(unfollowed.ok()).toBe(true);
  await page.goto(`${list}?q=${run}`);
  await expect(rowOf(page, first.caseNumber)).toBeVisible();
  await expect(rowOf(page, second.caseNumber)).toBeVisible();
  // The server's answer is held back: what shows meanwhile is the client's.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/unfollow", async (route) => {
    await held;
    await route.continue();
  });
  const palette = page.getByRole("dialog", { name: "Search or go to" });
  const presses = await countPresses(page, async () => {
    await page.keyboard.press("j");
    await page.keyboard.press("x");
    await page.keyboard.press("Shift+J");
    await page.keyboard.press(`${await modifier(page)}+k`);
    await palette.getByRole("combobox").fill("unfollow");
    // Labelled by what it will do, the rest named together.
    const option = palette.getByRole("option", { name: /^Unfollow 1 of 2 cases/ });
    await expect(option).toBeVisible();
    await expect(option).toContainText(`You do not follow Case ${second.caseNumber}.`);
    await page.keyboard.press("Enter");
  });
  expect(presses.total, "select 2, the palette, Enter").toBeLessThanOrEqual(5);
  await expect(toast(page, "Unfollowed 1 case.")).toBeVisible();
  // The row's own menu already offers Follow, its answer still held.
  await rowOf(page, first.caseNumber).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Follow", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  release();
  await page.unroute("**/unfollow");
  await toast(page, "Unfollowed 1 case.").getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, "Undone: Unfollowed 1 case.")).toBeVisible();
  await rowOf(page, first.caseNumber).click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Unfollow", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("a text filter opens on its value: Filter, its name, Enter, the value, Enter (RL-9)", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The phone's filters are a sheet.
  const run = marker();
  const admin = await signedIn("admin");
  const mine = await startPurchase({
    requester: admin.ctx,
    marker: run,
    vendor: `Northwind ${run}`,
  });
  // A View of the test's own, so the filter it remembers stays off the lists other tests read.
  const own = await makeView(admin.ctx, `Vendors ${run}`, false, {
    field: "state",
    op: "any_of",
    value: ["active"],
  });
  await page.goto(`${list}?view=${own.id}&q=${run}`);
  await expect(rowOf(page, mine.caseNumber)).toBeVisible();
  await expectPresses(
    page,
    async () => {
      await page.keyboard.press("f");
      await page.getByRole("combobox", { name: "Filter by" }).fill("vendor");
      // As a person does, Enter once the row it chooses is drawn: it acts on the first row shown,
      // and pressed before any row is drawn, it does nothing.
      await expect(page.getByRole("option", { name: /^Vendor/ })).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("textbox", { name: "Value" })).toBeFocused();
      await page.keyboard.type("northwind");
      await page.keyboard.press("Enter");
    },
    4,
  );
  await expect(page.getByRole("button", { name: /Vendor contains northwind/ })).toBeVisible();
  await expect(rowOf(page, mine.caseNumber)).toBeVisible();
  await own.remove();
});

test("a grouping change keeps the rows' own headings until the new ones are read (RL-3)", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // Display is the desktop's popover.
  const { ctx } = await signedIn("admin");
  // A case of the test's own in Equipment: a database seeded without the demo has no other.
  await startPurchase({ requester: ctx, marker: marker(), category: "equipment" });
  // A View of this test's own: a reader's display is kept per list on the server, so changing
  // All's grouping would change it for every other test reading All as the admin.
  const own = await makeView(ctx, `Grouping ${marker()}`, false, {
    field: "state",
    op: "any_of",
    value: ["active"],
  });
  await page.goto(`${list}?view=${own.id}`);
  await expect(page.getByRole("link", { name: /Case \d+/ }).first()).toBeVisible();
  // Every set of headings the list shows from the press on.
  await page.evaluate(() => {
    const seen: string[][] = [];
    (window as unknown as { __headings: string[][] }).__headings = seen;
    const main = document.getElementById("main") as HTMLElement;
    new MutationObserver(() =>
      seen.push([...main.querySelectorAll("h2, h3")].map((h) => h.textContent ?? "")),
    ).observe(main, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole("button", { name: /^Display/ }).click();
  await page.getByLabel("Grouping", { exact: true }).selectOption({ label: "Category" });
  await expect(page.getByRole("heading", { name: /^Equipment \d+/ })).toBeVisible();
  const seen = await page.evaluate(
    () => (window as unknown as { __headings: string[][] }).__headings,
  );
  // Never every case under one "No value" while the grouping is read.
  const false_ = seen.filter((set) => {
    const groups = set.filter((h) => /\d+$/.test(h));
    return groups.length === 1 && /^No value/.test(groups[0] ?? "");
  });
  expect(false_).toEqual([]);
  await own.remove();
});

test("a search says what the View's own filters leave out, with Show all (RL-19)", async ({
  page,
  signedIn,
}) => {
  const run = marker();
  const admin = await signedIn("admin");
  const followed = await startPurchase({ requester: admin.ctx, marker: run });
  const other = await startPurchase({ requester: admin.ctx, marker: run });
  const unfollowed = await admin.ctx.post(
    `/api/v1/projects/${other.projectId}/cases/${other.caseId}/unfollow`,
    { data: {} },
  );
  expect(unfollowed.ok()).toBe(true);
  await page.goto(`${list}?view=following&following=true&final_state=active&q=${run}`);
  await expect(rowOf(page, followed.caseNumber)).toBeVisible();
  await expect(page.getByText("1 more", { exact: true })).toBeVisible();
  await expect(page.getByText(/outside Following/)).toBeVisible();
  await page.getByRole("button", { name: "Show all" }).click();
  await expect(rowOf(page, other.caseNumber)).toBeVisible();
  await expect(rowOf(page, followed.caseNumber)).toBeVisible();
  await expect(page).not.toHaveURL(/following=true/);
  await expectNoAxeViolations(page);
});

test("adding chips moves neither the toolbar nor the list (RL-13)", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // The phone's filters are a sheet.
  const run = marker();
  const admin = await signedIn("admin");
  const mine = await startPurchase({ requester: admin.ctx, marker: run });
  await page.goto(`${list}?view=all&q=${run}`);
  const row = rowOf(page, mine.caseNumber);
  await expect(row).toBeVisible();
  const was = await boxOf(row);
  await page.goto(`${list}?view=all&q=${run}&final_state=active&following=true&started_by=me`);
  await expect(row).toBeVisible();
  const now = await boxOf(row);
  expect(Math.abs(now.y - was.y), "the first row moved down").toBeLessThanOrEqual(1);
});

test("a View is saved shared in one form, its menu beside its tab, and the View saved from is not left changed (RL-8)", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The desktop's tabs; the phone's select is the same form.
  const run = marker();
  await signedIn("reviewer");
  // A link that names a search is taken as it is, whatever filter the reader last used here.
  await page.goto(`${list}?view=active&final_state=active&q=${run}`);
  const filter = page.getByRole("combobox", { name: "Filter", exact: true });
  await expect(filter).toBeVisible();
  const name = `Overdue ${run}`;
  const presses = await countPresses(page, async () => {
    await filter.click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("overdue");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Save as new view" }).click();
    const form = page.getByRole("dialog", { name: "Save as new view" });
    const field = form.getByRole("textbox", { name: "Name" });
    // Drafted from the filter, selected, so typing replaces it.
    await expect(field).toHaveValue("Overdue");
    await expect(field).toBeFocused();
    await page.keyboard.type(name);
    await form.getByRole("radio", { name: "Everyone in Purchasing" }).click();
    await page.keyboard.press("ControlOrMeta+Enter");
  });
  expect(presses.total, "filter, Save, Everyone, send").toBeLessThanOrEqual(5);
  const tab = views(page).getByRole("link", { name: new RegExp(`^${name}`) });
  await expect(tab).toHaveAttribute("aria-current", "page");
  await expect(tab.getByRole("img", { name: "Shared" })).toBeVisible();
  // Active goes back to its own filter: not changed, no Reset.
  await views(page).getByRole("link", { name: "Active" }).click();
  await expect(views(page).getByRole("img", { name: "Changed" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reset" })).toHaveCount(0);
  // The View's menu, beside its tab: hover and focus move nothing.
  await tab.click();
  const menu = views(page).getByRole("button", { name: `Actions for ${name}` });
  await expectStill(page, menu, "hover");
  await expectStill(page, menu, "focus");
  await menu.click();
  await expect(page.getByRole("menuitemradio", { name: "Everyone in Purchasing" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expectNoAxeViolations(page);
  // A shared View is deleted only once asked, and comes back by no Undo (review S2).
  await page.getByRole("menuitem", { name: "Delete view" }).click();
  const asked = page.getByRole("alertdialog", { name: `Delete ${name}?` });
  await expect(asked).toContainText("Everyone in Purchasing loses it.");
  await asked.getByRole("button", { name: "Delete view" }).click();
  await expect(tab).toHaveCount(0);
  await expect(
    toast(page, `View ${name} deleted`).getByRole("button", { name: "Undo" }),
  ).toHaveCount(0);
});

test("a colleague's private View, by its link, shows its filters and says so, never Changed (RL-8c)", async ({
  page,
  signedIn,
  person,
}) => {
  const run = marker();
  const reviewer = await person("reviewer");
  const view = await makeView(reviewer.ctx, `Private ${run}`);
  await signedIn("approver");
  // Nothing about the View itself is read: no request names it, and its name is shown nowhere.
  const named: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes(view.id) && new URL(request.url()).pathname.startsWith("/api/"))
      named.push(request.url());
  });
  await page.goto(`${list}?view=${view.id}&overdue=true`);
  // The web app's copy, which its stories hold: here, that the link's filters are shown.
  await expect(
    page.getByRole("status").filter({ hasText: /private or was deleted\. Showing the filters/ }),
  ).toBeVisible();
  await expect(page.getByText(`Private ${run}`)).toHaveCount(0);
  expect(named).toEqual([]);
  await expect(page.getByRole("button", { name: "Save as my view" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset" })).toHaveCount(0);
  if (!phone(page)) await expect(views(page).getByRole("img", { name: "Changed" })).toHaveCount(0);
  await expectNoAxeViolations(page);
  expect((await view.remove()).ok()).toBe(true);
});

/** Creates a View of `person`'s in `slug`, private unless shared, named for the run; answers its id. */
async function makeView(
  ctx: import("@playwright/test").APIRequestContext,
  name: string,
  shared = false,
  filter: Record<string, unknown> = { field: "overdue", op: "is", value: true },
  slug = "purchasing",
) {
  const projects = (await (await ctx.get("/api/v1/projects?limit=200")).json()) as {
    items: { id: string; slug: string }[];
  };
  const projectId = projects.items.find((p) => p.slug === slug)?.id as string;
  const made = await ctx.post(`/api/v1/projects/${projectId}/views`, {
    data: {
      name,
      is_shared: shared,
      definition: {
        filter,
        sort: "updated",
        direction: "desc",
        group: "none",
        columns: ["number", "stage", "open_requirements", "waiting_on", "updated"],
        finished: "all",
      },
    },
  });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  return {
    projectId,
    id,
    remove: () =>
      ctx.delete(`/api/v1/projects/${projectId}/views/${id}`, {
        headers: { "content-type": "application/json" },
      }),
  };
}

test("changing between two saved tabs moves no tab (review B2)", { tag: "@desktop" }, async ({
  page,
  person,
  signedIn,
}) => {
  // The desktop's tabs.
  const run = marker();
  // A project of the test's own: the reader's own Views take their first tabs by name, so another
  // worker's Views of the same reader in Purchasing would take these tabs' places as they come and go.
  const admin = await person("admin");
  const project = await projectWithTemplate(admin.ctx, `Tabs ${run}`);
  await grantRole(admin.ctx, "reviewer@example.com", "Finance", project.id);
  const { ctx } = await signedIn("reviewer");
  const filter = { field: "overdue", op: "is", value: true };
  const a = await makeView(ctx, `0 A ${run}`, false, filter, project.slug);
  const b = await makeView(ctx, `0 B ${run}`, false, filter, project.slug);
  try {
    // Wide enough that every tab is in view, so the strip has nothing to scroll (review R3-7's).
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(`/projects/${project.slug}/cases?view=${a.id}`);
    const tabA = views(page).getByRole("link", { name: new RegExp(`^0 A ${run}`) });
    const tabB = views(page).getByRole("link", { name: new RegExp(`^0 B ${run}`) });
    await expect(tabA).toHaveAttribute("aria-current", "page");
    await expect(tabB).toBeInViewport({ ratio: 1 });
    const was = await boxOf(tabB);
    await tabB.click();
    await expect(tabB).toHaveAttribute("aria-current", "page");
    await expectInPlace(tabB, was, "the tab pressed");
    // And back from a built-in View: the saved tabs keep their places too.
    await views(page).getByRole("link", { name: "Active" }).click();
    await expectInPlace(tabB, was, "a saved tab, from a built-in View");
  } finally {
    await a.remove();
    await b.remove();
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("making a followed shared View private asks first, naming whom it takes from, with no Undo (review B1)", {
  tag: "@desktop",
}, async ({ page, signedIn, person }) => {
  // The desktop's View menu; the phone's sheet has the same items.
  const run = marker();
  const { ctx } = await signedIn("reviewer");
  const name = `Followed ${run}`;
  const view = await makeView(ctx, name, true);
  try {
    const approver = await person("approver");
    const followed = await approver.ctx.post(
      `/api/v1/projects/${view.projectId}/view-subscriptions`,
      { data: { view_id: view.id } },
    );
    expect(followed.ok()).toBe(true);
    await page.goto(`${list}?view=${view.id}`);
    await views(page)
      .getByRole("button", { name: `Actions for ${name}` })
      .click();
    await page.getByRole("menuitemradio", { name: "Only me" }).click();
    const asked = page.getByRole("alertdialog", { name: `Make ${name} private?` });
    await expect(asked).toContainText("1 person loses their favorite or subscription.");
    await expect(asked.getByRole("button", { name: "Cancel" })).toBeFocused();
    await asked.getByRole("button", { name: "Make private" }).click();
    await expect(toast(page, `Made ${name} private`)).toBeVisible();
    await expect(
      toast(page, `Made ${name} private`).getByRole("button", { name: "Undo" }),
    ).toHaveCount(0);
  } finally {
    await view.remove();
  }
});
