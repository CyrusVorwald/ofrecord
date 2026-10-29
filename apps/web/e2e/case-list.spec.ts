import type { APIRequestContext, Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { expect, marker, onlyWorkOn, test } from "./support/fixtures.ts";
import {
  axe,
  openView,
  phone,
  stepTwoRows,
  tabTo,
  toast,
  viewActs,
  viewItem,
} from "./support/page.ts";
import { projectId } from "./support/projects.ts";
import { driveToReviews, startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";
import { inboxRow } from "./support/work.ts";

// The case list and its Views against the running app. Each test sees its own cases alone by
// searching for its marker, which the server finds in their titles.

const list = "/projects/purchasing/cases";
const rowOf = (page: Page, caseNumber: number) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^Case ${caseNumber}\\D`) });

/** Saves the list as a new View named `name`, made by the server and current. */
async function saveNewView(page: Page, name: string) {
  await nameNewView(page, name);
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().endsWith("/views"),
  );
  await page.getByRole("button", { name: "Save view" }).click();
  await viewIsCurrent(page, name);
  expect((await created).status()).toBe(201);
}

/** Save as new view, then the name in its popover, as a person names the view. */
async function nameNewView(page: Page, name: string) {
  await page.getByRole("button", { name: "Save as new view" }).click();
  await page
    .getByRole("dialog", { name: "Save as new view" })
    .getByRole("textbox", { name: "Name" })
    .fill(name);
}

/** Sets a filter as a person would: the Filter menu on a desktop, the sheet's select on a phone. */
async function chooseFilter(page: Page, filter: string, value: string) {
  if (phone(page)) {
    await page.getByRole("button", { name: /^Filter/ }).click();
    await page
      .getByRole("dialog")
      .getByRole("combobox", { name: filter })
      .selectOption({ label: value });
    await page.getByRole("button", { name: "Done" }).click();
    return;
  }
  await page.getByRole("combobox", { name: "Filter", exact: true }).click();
  await page.getByRole("combobox", { name: "Filter by" }).fill(value);
  // A person is a value of Waiting on and of Started by: the option under the filter's own name.
  await page
    .getByRole("group", { name: filter })
    .getByRole("option", { name: value, exact: true })
    .click();
}
const viewIsCurrent = (page: Page, name: string) =>
  phone(page)
    ? expect(page.getByRole("combobox", { name: "View" }).locator("option:checked")).toHaveText(
        name,
      )
    : expect(
        page
          .getByRole("navigation", { name: "Views" })
          .getByRole("link", { name: new RegExp(`^${name}`) }),
      ).toHaveAttribute("aria-current", "page");

/** Views a test saved are removed after it, so the Project's Views stay as they were. */
async function deleteViews(ctx: APIRequestContext, run: string) {
  const project = await projectId(ctx, "purchasing");
  if (!project) return;
  const views = (await (
    await ctx.get(`/api/v1/projects/${project}/views?limit=200`)
  ).json()) as ListPage<{ id: string; name: string }>;
  for (const view of views.items.filter((v) => v.name.includes(run))) {
    // A write without a JSON content type is refused as a form post from another site.
    const deleted = await ctx.delete(`/api/v1/projects/${project}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
    expect(deleted.ok(), `deleting the view ${view.name}`).toBe(true);
  }
}

test("the list shows each case's stage, every open requirement, whom each waits on, and how many match", async ({
  page,
  person,
  atApproval,
  origin,
}) => {
  const atReviews = await driveToReviews({
    requester: (await person("requester")).ctx,
    marker: `${atApproval.run}b`,
    baseURL: origin,
  });
  await page.goto(`${list}?q=${atApproval.run}`);

  const approval = rowOf(page, atApproval.caseNumber);
  // The Approval is a pool of the Approver role, which the approver holds: it waits on them.
  await expect(
    approval.getByText("Waiting on you", { exact: true }).filter({ visible: true }),
  ).toHaveCount(1);
  await expect(approval).toContainText("Decision");
  await expect(approval).toContainText("Approval");
  await expect(approval).toContainText("waiting on you or anyone else with the Approver role");
  const reviews = rowOf(page, atReviews.caseNumber);
  await expect(reviews).toContainText("Review");
  await expect(reviews).toContainText("Budget review");
  await expect(reviews).toContainText("waiting on anyone with the Finance role");
  await expect(reviews).toContainText("Legal review");
  await expect(reviews).toContainText("waiting on anyone with the Legal role");
  await expect(reviews.getByText("Waiting on you", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Cases" }).getByText("Overdue")).toHaveCount(0);
  // The server counts what the search matches.
  await expect(page.locator("main header")).toContainText("2 cases");
  // A whole number finds the case with that number.
  await page.goto(`${list}?q=${atReviews.caseNumber}`);
  await expect(rowOf(page, atReviews.caseNumber)).toBeVisible();
  await expect(page.locator("main header")).toContainText("1 case");
});

test("a search and a filter change the URL, and Back restores the list", async ({
  page,
  person,
  atApproval,
  origin,
}) => {
  const atReviews = await driveToReviews({
    requester: (await person("requester")).ctx,
    marker: `${atApproval.run}b`,
    baseURL: origin,
  });
  await page.goto(list);
  if (phone(page)) await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("searchbox", { name: "Search cases" }).fill(atApproval.run);
  await expect(page).toHaveURL(new RegExp(`q=${atApproval.run}`));
  await expect(rowOf(page, atReviews.caseNumber)).toBeVisible();

  await chooseFilter(page, "Waiting on", "Me");
  await expect(page).toHaveURL(/assignee_actor_id=me/);
  await expect(rowOf(page, atApproval.caseNumber)).toBeVisible();
  await expect(rowOf(page, atReviews.caseNumber)).toHaveCount(0);

  await page.goBack();
  await expect(page).not.toHaveURL(/assignee_actor_id=/);
  await expect(rowOf(page, atReviews.caseNumber)).toBeVisible();
  await page.goForward();
  await expect(rowOf(page, atReviews.caseNumber)).toHaveCount(0);
});

test("a View is saved, reopened after a reload, changed, and saved again", async ({
  page,
  signedIn,
}) => {
  const run = marker();
  const approver = await signedIn("approver");
  try {
    await page.goto(`${list}?view=active&final_state=active&q=${run}`);
    await chooseFilter(page, "Overdue", "Overdue");
    await expect(page).toHaveURL(/overdue=true/);
    await saveNewView(page, `Late ${run}`);

    await page.reload();
    await viewIsCurrent(page, `Late ${run}`);
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

    // A filter changed from the View's; a display is the reader's own and changes no View.
    await page.goto(`${page.url()}&assignee_actor_id=me`);
    await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/views/"),
    );
    await page.getByRole("button", { name: "Save changes" }).click();
    expect((await saved).status()).toBe(200);
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);

    await page.reload();
    await expect(page).toHaveURL(/assignee_actor_id=me/);
    await viewIsCurrent(page, `Late ${run}`);
    await expect(page.getByRole("button", { name: "Save changes" })).toHaveCount(0);
  } finally {
    await deleteViews(approver.ctx, run);
  }
});

test("a shared View appears for another member and they cannot change it", async ({
  page,
  browser,
  playwright,
  signedIn,
  origin,
}) => {
  const run = marker();
  const requester = await signedIn("requester");
  const other = await browser.newPage({ viewport: page.viewportSize() });
  const approver = await signedInPage({ playwright, page: other, baseURL: origin }, "approver");
  try {
    await page.goto(`${list}?view=active&final_state=active&overdue=true`);
    await saveNewView(page, `Team ${run}`);
    const patched = () =>
      page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().includes("/views/"));
    const name = `Team ${run}`;
    const shared = patched();
    const acts = await viewActs(page, name);
    await viewItem(page, acts, "choice", "Everyone in Purchasing").click();
    expect((await shared).status()).toBe(200);
    // Sharing waits for the server and offers no Undo (review B1).
    await expect(toast(page, `Shared ${name} with everyone in Purchasing`)).toBeVisible();
    await expect(
      toast(page, `Shared ${name} with everyone in Purchasing`).getByRole("button", {
        name: "Undo",
      }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Listed for everyone, a tab only for whoever keeps it (owner, 28 October).
    await other.goto(list);
    if (!phone(other)) {
      await expect(
        other
          .getByRole("navigation", { name: "Views" })
          .getByRole("link", { name: new RegExp(name) }),
      ).toHaveCount(0);
      await other.getByRole("button", { name: "More views" }).click();
      await other.getByRole("menuitem", { name: new RegExp(name) }).click();
    } else {
      await openView(other, name);
    }
    await expect(other).toHaveURL(/overdue=true/);
    // Another reader may keep it as a favourite or subscribe to it, but not share or delete it.
    const theirs = await viewActs(other, name);
    await expect(viewItem(other, theirs, "check", "Favorite")).toBeVisible();
    await expect(viewItem(other, theirs, "act", "Delete view")).toHaveCount(0);
    await other.keyboard.press("Escape");
    await other.goto(`${other.url()}&assignee_actor_id=me`);
    await expect(other.getByRole("button", { name: "Save as new view" })).toBeVisible();
    await expect(other.getByRole("button", { name: "Save changes" })).toHaveCount(0);

    // Making it private asks first, with no Undo after (review B1).
    const privately = patched();
    await viewItem(page, await viewActs(page, name), "choice", "Only me").click();
    const asked = page.getByRole("alertdialog", { name: `Make ${name} private?` });
    await expect(asked).toContainText("Everyone else in Purchasing loses it from their views.");
    await asked.getByRole("button", { name: "Make private" }).click();
    expect((await privately).status()).toBe(200);
    await expect(toast(page, `Made ${name} private`)).toBeVisible();

    // A private View no one follows is deleted with no question, and the list goes back to
    // Active; the toast's Undo makes it again under its id and opens it, and a reload finds it.
    const deleteIt = async () => {
      const deleted = page.waitForResponse(
        (r) => r.request().method() === "DELETE" && r.url().includes("/views/"),
      );
      await viewItem(page, await viewActs(page, name), "act", "Delete view").click();
      expect((await deleted).status()).toBe(200);
      await viewIsCurrent(page, "Active");
    };
    const viewId = new URL(page.url()).searchParams.get("view");
    await deleteIt();
    const made = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/views"),
    );
    await toast(page, `View ${name} deleted`).getByRole("button", { name: "Undo" }).click();
    expect((await made).status()).toBe(201);
    await expect(page).toHaveURL(new RegExp(`view=${viewId}`));
    await viewIsCurrent(page, name);
    await page.reload();
    await viewIsCurrent(page, name);
    await deleteIt();
  } finally {
    await deleteViews(requester.ctx, run);
    await Promise.all([approver.ctx.dispose(), other.close()]);
  }
});

test("grouping by process counts each group and keeps it whole across Show more", async ({
  page,
  person,
  signedIn,
}) => {
  const run = marker();
  const requester = await person("requester");
  for (const n of [1, 2, 3])
    await startPurchase({ requester: requester.ctx, marker: `${run}n${n}` });
  await signedIn("approver");
  // Two a page, so the group spans the server's pages.
  await page.goto(`${list}?q=${run}&group=process&limit=2`);
  const group = page.getByRole("list", { name: "Purchase request" });
  await expect(group.getByRole("link")).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Purchase request 3" })).toBeVisible();
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(group.getByRole("link")).toHaveCount(3);
  await expect(page.getByRole("heading", { name: /^Purchase request/ })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
  // Focus waits on the first row Show more brought.
  await expect(group.getByRole("link").nth(2)).toBeFocused();
});

test("focus stays on the control a person used", async ({ page, signedIn }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Focus is judged on the desktop.");
  const run = marker();
  const approver = await signedIn("approver");
  try {
    await page.goto(`${list}?view=active&final_state=active&q=${run}`);
    const filter = page.getByRole("combobox", { name: "Filter", exact: true });
    await filter.click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("Overdue");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/overdue=true/);
    await expect(filter).toBeFocused();
    await page.getByRole("button", { name: "Clear overdue" }).click();
    await expect(page).not.toHaveURL(/overdue=true/);
    await expect(filter).toBeFocused();

    await page.goto(`${list}?view=active&final_state=active&q=${run}&overdue=true`);
    await nameNewView(page, `Focus ${run}`);
    const created = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/views"),
    );
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: `Focus ${run}` }),
    ).toBeFocused();
    // The tab shows before the server answers; the page read next must find the View saved.
    expect((await created).status()).toBe(201);
    await page.goto(page.url().replace("&overdue=true", ""));
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(
      page.getByRole("navigation", { name: "Views" }).getByRole("link", { name: `Focus ${run}` }),
    ).toBeFocused();
  } finally {
    await deleteViews(approver.ctx, run);
  }
});

test("the list and the inbox work with the keyboard alone", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Keyboard use is judged on the desktop.");
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto(`${list}?q=${atApproval.run}`);
  const focused = () =>
    page.evaluate(
      () =>
        document.activeElement?.getAttribute("aria-label") ||
        document.activeElement?.textContent ||
        "",
    );
  await expect(page.getByRole("list", { name: "Cases" })).toBeVisible();
  // A search from anywhere, then a filter: open it, type, choose.
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox", { name: "Search cases" })).toBeFocused();
  await tabTo(page, async () => (await focused()) === "Filter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Me");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/assignee_actor_id=me/);
  await tabTo(page, async () => (await focused()).startsWith(`Case ${atApproval.caseNumber}`));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/cases/${atApproval.caseId}$`));

  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await tabTo(page, async () => (await focused()).includes("Approval"));
  // Beside the list, Enter chooses the row and goes to its requirement's name, never the decision.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeFocused();
});

test("j and Enter open a case from the page as it loads, and Back returns to its row", async ({
  page,
  person,
  atApproval,
  origin,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Keyboard use is judged on the desktop.");
  await driveToReviews({
    requester: (await person("requester")).ctx,
    marker: `${atApproval.run}b`,
    baseURL: origin,
  });
  await page.goto(`${list}?q=${atApproval.run}`);
  const rows = page.getByRole("list", { name: "Cases" }).getByRole("link");
  await expect(rows).toHaveCount(2);
  // No Tab first: the list takes j from the page.
  await stepTwoRows(page, rows);
  const second = (await rows.nth(1).getAttribute("href")) as string;
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${second}$`));
  await page.goBack();
  await expect(page.locator(`a[href="${second}"]`)).toBeFocused();
  await expect(page.locator(`a[href="${second}"]`)).toHaveAttribute("data-active", "");
});

test("the list and the inbox pass an accessibility scan", async ({ page, atApproval }) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto(`${list}?q=${atApproval.run}`);
  await expect(page.getByRole("list", { name: "Cases" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.goto("/work");
  await expect(page.getByRole("region", { name: "Waiting on you" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test("an address the list cannot read falls back to the list's defaults", async ({
  page,
  signedIn,
}) => {
  await signedIn("reviewer");
  const read = page.waitForRequest(
    (r) => r.method() === "GET" && /\/api\/v1\/projects\/[^/]+\/cases\?/.test(r.url()),
  );
  await page.goto(
    `${list}?sort=x&limit=999&process_id=notauuid&final_state=bogus&q=${"q".repeat(101)}`,
  );
  const sent = new URL((await read).url()).searchParams;
  expect(sent.get("sort")).toBe("updated");
  expect(sent.get("limit")).toBe("50");
  expect(sent.has("process_id") || sent.has("final_state") || sent.has("q")).toBe(false);
  await expect(page.getByRole("list", { name: "Cases" })).toBeVisible();
  await expect(page.getByText("could not be loaded")).toHaveCount(0);
});

test("the empty list's clear puts focus on the Filter control", async ({ page, signedIn }) => {
  await signedIn("reviewer");
  const filter = phone(page)
    ? page.getByRole("button", { name: /^Filter/ })
    : page.getByRole("combobox", { name: "Filter", exact: true });
  const nothing = "01900000-0000-7000-8000-000000000000";
  for (const [address, words] of [
    [`?q=${marker()}`, "Clear search"],
    [`?overdue=true&process_id=${nothing}`, "Clear filters"],
  ] as const) {
    await page.goto(`${list}${address}`);
    // On a desktop the bar has a Clear filters of its own, before the empty list's.
    const clear = page.getByRole("button", { name: words }).last();
    await clear.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("list", { name: "Cases" })).toBeVisible();
    await expect(page.getByRole("button", { name: words })).toHaveCount(0);
    await expect(filter).toBeFocused();
  }
});

test("the open Display menu passes an accessibility scan and Escape returns to it", async ({
  page,
  signedIn,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "On a phone the display is in the sheet.");
  await signedIn("reviewer");
  await page.goto(list);
  const display = page.getByRole("button", { name: "Display · Last changed first" });
  await display.click();
  await expect(page.getByRole("dialog", { name: "Display" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(display).toBeFocused();
});

test("offline, a changed search keeps the list shown at full contrast under its loading bar and drops its count until it is read", async ({
  page,
  signedIn,
}) => {
  await signedIn("reviewer");
  await page.goto(list);
  const cases = page.getByRole("list", { name: "Cases" });
  await expect(cases).toBeVisible();
  await expect(page.locator("main header")).toContainText(/\d+ cases?/);
  // The server's page shows the list before the scripts that hear "/" have run.
  await expect(page.locator("html")).toHaveAttribute("data-hydrated", "true");
  await page.context().setOffline(true);
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox", { name: "Search cases" })).toBeFocused();
  await page.keyboard.type(`zzqq-${marker()}`);
  await expect(page).toHaveURL(/q=zzqq-/);
  const busy = page.locator('[aria-busy="true"]').filter({ has: cases });
  await expect(busy).toBeVisible();
  // The rows keep their colours, so their text keeps its contrast (end of wave 7): the bar says it.
  await expect(page.getByRole("progressbar", { name: "Loading the cases" })).toBeVisible();
  expect(await busy.evaluate((element) => Number(getComputedStyle(element).opacity))).toBe(1);
  expect(await axe(page)).toEqual([]);
  await expect(page.locator("main header")).not.toContainText(/\d+ cases?/);
  await page.context().setOffline(false);
  await expect(page.getByRole("button", { name: "Clear search" })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
  await expect(page.getByRole("progressbar", { name: "Loading the cases" })).toHaveCount(0);
});

test("Enter on a case row opens the case with focus on the page, not its body", async ({
  page,
  atApproval,
}) => {
  await page.goto(`${list}?q=${atApproval.run}`);
  await rowOf(page, atApproval.caseNumber).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/cases/${atApproval.caseId}$`));
  await expect(page.locator("#main")).toBeFocused();
});
