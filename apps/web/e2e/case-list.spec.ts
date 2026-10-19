import type { APIRequestContext, Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { expect, marker, onlyWorkOn, test } from "./support/fixtures.ts";
import { axe, phone, toast } from "./support/page.ts";
import { projectId } from "./support/projects.ts";
import { driveToReviews, startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";
import { inboxRow } from "./support/work.ts";

// The case list and its Views against the running app. Each test sees its own cases alone by
// searching for its marker, which the server finds in their titles.

const list = "/projects/purchasing/cases";
const rowOf = (page: Page, caseNumber: number) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^Case ${caseNumber}\\D`) });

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
  await page.getByRole("option", { name: value, exact: true }).click();
}
/** On a phone the Views are a select; on a desktop, tabs. */
async function openView(page: Page, name: string) {
  if (phone(page)) {
    await page.getByRole("combobox", { name: "View" }).selectOption({ label: name });
  } else {
    await page.getByRole("navigation", { name: "Views" }).getByRole("link", { name }).click();
  }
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
  await expect(approval).toContainText("waiting on you and anyone else with the Approver role");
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
    await page.getByRole("button", { name: "Save as new view" }).click();
    await page.getByRole("textbox", { name: "Name of the view" }).fill(`Late ${run}`);
    const created = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/views"),
    );
    await page.getByRole("button", { name: "Save view" }).click();
    await viewIsCurrent(page, `Late ${run}`);
    expect((await created).status()).toBe(201);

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
    await page.getByRole("button", { name: "Save as new view" }).click();
    await page.getByRole("textbox", { name: "Name of the view" }).fill(`Team ${run}`);
    const created = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/views"),
    );
    await page.getByRole("button", { name: "Save view" }).click();
    await viewIsCurrent(page, `Team ${run}`);
    expect((await created).status()).toBe(201);
    const shared = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/views/"),
    );
    await page.getByRole("button", { name: `Actions for Team ${run}` }).click();
    await page.getByRole("menuitemcheckbox", { name: "Shared with the project" }).click();
    expect((await shared).status()).toBe(200);

    await other.goto(list);
    const more = other.getByRole("button", { name: "More views" });
    if (!phone(other) && (await more.count()) > 0) {
      await more.click();
      await other.getByRole("menuitem", { name: new RegExp(`Team ${run}`) }).click();
    } else {
      await openView(other, `Team ${run}`);
    }
    await expect(other).toHaveURL(/overdue=true/);
    // Another reader may keep it as a favourite or subscribe to it, but not share or delete it.
    await other.getByRole("button", { name: `Actions for Team ${run}` }).click();
    await expect(other.getByRole("menuitemcheckbox", { name: "Favorite" })).toBeVisible();
    await expect(other.getByRole("menuitem", { name: "Delete view" })).toHaveCount(0);
    await other.keyboard.press("Escape");
    await other.goto(`${other.url()}&assignee_actor_id=me`);
    await expect(other.getByRole("button", { name: "Save as new view" })).toBeVisible();
    await expect(other.getByRole("button", { name: "Save changes" })).toHaveCount(0);

    // Its owner deletes it, with no question, and the list goes back to Active; the toast's Undo
    // makes it again under its id and opens it, and a reload finds it. Sharing left the menu open,
    // as a checkbox item does.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    const deleteIt = async () => {
      const deleted = page.waitForResponse(
        (r) => r.request().method() === "DELETE" && r.url().includes("/views/"),
      );
      await page.getByRole("button", { name: `Actions for Team ${run}` }).click();
      await page.getByRole("menuitem", { name: "Delete view" }).click();
      expect((await deleted).status()).toBe(200);
      await viewIsCurrent(page, "Active");
      await expect(page.getByRole("button", { name: `Actions for Team ${run}` })).toHaveCount(0);
    };
    const viewId = new URL(page.url()).searchParams.get("view");
    await deleteIt();
    const made = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/views"),
    );
    await toast(page, `View Team ${run} deleted`).getByRole("button", { name: "Undo" }).click();
    expect((await made).status()).toBe(201);
    await expect(page.getByRole("button", { name: `Actions for Team ${run}` })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`view=${viewId}`));
    await viewIsCurrent(page, `Team ${run}`);
    await page.reload();
    await expect(page.getByRole("button", { name: `Actions for Team ${run}` })).toBeVisible();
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
    await page.getByRole("button", { name: "Save as new view" }).click();
    await page.getByRole("textbox", { name: "Name of the view" }).fill(`Focus ${run}`);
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
  const tabTo = async (matches: () => Promise<boolean>) => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      if (await matches()) return;
    }
    throw new Error("Tab never reached the control.");
  };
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
  await tabTo(async () => (await focused()) === "Filter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Me");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/assignee_actor_id=me/);
  await tabTo(async () => (await focused()).startsWith(`Case ${atApproval.caseNumber}`));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/cases/${atApproval.caseId}$`));

  await page.goto("/work");
  await expect(inboxRow(page, atApproval.caseNumber)).toBeVisible();
  await tabTo(async () => (await focused()).includes("Approval"));
  // Beside the list, Enter chooses the row and goes to its decision.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/work?case=${atApproval.caseId}&requirement=approval`);
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeFocused();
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
  await page.keyboard.press("j");
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toBeFocused();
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

test("offline, a changed search fades the list shown and drops its count until it is read", async ({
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
  await expect
    .poll(() => busy.evaluate((element) => Number(getComputedStyle(element).opacity)))
    .toBeLessThan(1);
  await expect(page.locator("main header")).not.toContainText(/\d+ cases?/);
  await page.context().setOffline(false);
  await expect(page.getByRole("button", { name: "Clear search" })).toBeVisible();
  await expect(page.locator('main [aria-busy="true"]')).toHaveCount(0);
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
