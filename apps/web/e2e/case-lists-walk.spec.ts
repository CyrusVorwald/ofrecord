import type { Page } from "@playwright/test";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, phone, toast } from "./support/page.ts";
import { countPresses, expectPresses } from "./support/presses.ts";
import { startPurchase } from "./support/purchase.ts";
import { boxOf, expectStill } from "./support/stability.ts";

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

test("a bulk Unfollow is said at the press, before the server answers, and Undo puts it back (RL-2, RL-14)", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "The palette's keys are a desktop's.");
  const run = marker();
  const requester = await signedIn("requester");
  const first = await startPurchase({ requester: requester.ctx, marker: run });
  const second = await startPurchase({ requester: requester.ctx, marker: run });
  // The requester follows what they started; one of the two no longer.
  const unfollowed = await requester.ctx.post(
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
    await page.keyboard.press("ControlOrMeta+k");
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

test("a text filter opens on its value: Filter, its name, Enter, the value, Enter (RL-9)", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "The phone's filters are a sheet.");
  const run = marker();
  const admin = await signedIn("admin");
  const mine = await startPurchase({
    requester: admin.ctx,
    marker: run,
    vendor: `Northwind ${run}`,
  });
  await page.goto(`${list}?q=${run}`);
  await expect(rowOf(page, mine.caseNumber)).toBeVisible();
  await expectPresses(
    page,
    async () => {
      await page.keyboard.press("f");
      await page.getByRole("combobox", { name: "Filter by" }).fill("vendor");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("textbox", { name: "Value" })).toBeFocused();
      await page.keyboard.type("northwind");
      await page.keyboard.press("Enter");
    },
    4,
  );
  await expect(page.getByRole("button", { name: /Vendor contains northwind/ })).toBeVisible();
  await expect(rowOf(page, mine.caseNumber)).toBeVisible();
});

test("a grouping change keeps the rows' own headings until the new ones are read (RL-3)", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "Display is the desktop's popover.");
  await signedIn("admin");
  await page.goto(`${list}?view=all`);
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
  expect(await axe(page)).toEqual([]);
});

test("adding chips moves neither the toolbar nor the list (RL-13)", async ({ page, signedIn }) => {
  test.skip(phone(page), "The phone's filters are a sheet.");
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

test("a View is saved shared in one form, its menu beside its tab, and the View saved from is not left changed (RL-8)", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "The desktop's tabs; the phone's select is the same form.");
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
  expect(await axe(page)).toEqual([]);
  await page.getByRole("menuitem", { name: "Delete view" }).click();
  await expect(tab).toHaveCount(0);
});

test("a colleague's private View, by its link, shows its filters and says so, never Changed (RL-8c)", async ({
  page,
  signedIn,
  person,
}) => {
  const run = marker();
  const reviewer = await person("reviewer");
  const projects = (await (await reviewer.ctx.get("/api/v1/projects?limit=200")).json()) as {
    items: { id: string; slug: string }[];
  };
  const projectId = projects.items.find((p) => p.slug === "purchasing")?.id as string;
  const made = await reviewer.ctx.post(`/api/v1/projects/${projectId}/views`, {
    data: {
      name: `Private ${run}`,
      definition: {
        filter: { field: "overdue", op: "is", value: true },
        sort: "updated",
        direction: "desc",
        group: "none",
        columns: ["number", "stage", "open_requirements", "waiting_on", "updated"],
        finished: "all",
      },
    },
  });
  expect(made.ok()).toBe(true);
  const view = (await made.json()) as { id: string };
  await signedIn("approver");
  await page.goto(`${list}?view=${view.id}&overdue=true`);
  await expect(
    page.getByText("This view is private or was deleted. Showing its filters."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save as my view" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset" })).toHaveCount(0);
  if (!phone(page)) await expect(views(page).getByRole("img", { name: "Changed" })).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  const deleted = await reviewer.ctx.delete(`/api/v1/projects/${projectId}/views/${view.id}`, {
    headers: { "content-type": "application/json" },
  });
  expect(deleted.ok()).toBe(true);
});
