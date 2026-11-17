import type { APIRequestContext } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectPresses, filterByKeys } from "./support/presses.ts";
import { cleanUp, ownProject, projectId } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { archiveParties } from "./support/records.ts";
import { actAs } from "./support/session.ts";

// The case query in the running app (wave 6): an Attribute's condition from the Filter menu, the
// list as of an instant, a reader's own display over a View's, and a View pinned on a Process.

const list = "/projects/purchasing/cases";

/**
 * A View of Purchasing's cases shared with everyone, newest change first, filtered by `filter`;
 * its id and its Project's.
 */
async function sharedView(ctx: APIRequestContext, name: string, filter: Record<string, unknown>) {
  const project = (await projectId(ctx, "purchasing")) as string;
  const view = await api(ctx).post<{ id: string }>(`/api/v1/projects/${project}/views`, {
    name,
    is_shared: true,
    definition: { filter, sort: "updated", direction: "desc", group: "none" },
  });
  return { ...view, project };
}

test(
  "filters the list by an Attribute's condition, as a chip the address keeps",
  { tag: "@desktop" },
  async ({ page, person, signedIn }, testInfo) => {
    // The Filter menu's editor is the desktop's; a phone reads the address.
    const run = marker();
    const requester = await person("requester");
    await startPurchase({ requester: requester.ctx, marker: `${run}a`, amount: "500.00" });
    const large = await startPurchase({
      requester: requester.ctx,
      marker: `${run}b`,
      amount: "90000.00",
    });
    await signedIn("approver");
    await page.goto(`${list}?q=${run}`);
    await expect(page.getByRole("list", { name: "Cases" }).getByRole("link")).toHaveCount(2);
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("Amount");
    await page.getByRole("option", { name: "Amount…" }).click();
    const editor = page.getByRole("form", { name: "Filter by Amount" });
    await editor.getByRole("combobox", { name: "Operator" }).selectOption({ label: "more than" });
    await editor.getByRole("spinbutton", { name: "Value" }).fill("10000");
    await editor.getByRole("button", { name: "Apply" }).click();
    await expect(page.getByRole("button", { name: "Amount more than 10,000" })).toBeVisible();
    await expect(page).toHaveURL(/filter=/);
    const rows = page.getByRole("list", { name: "Cases" }).getByRole("link");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Case ${large.caseNumber}`);
    await page.reload();
    await expect(page.getByRole("button", { name: "Amount more than 10,000" })).toBeVisible();
    await page.getByRole("button", { name: "Clear Amount" }).click();
    await expect(rows).toHaveCount(2);
    testInfo.annotations.push({ type: "cases", description: `${large.caseNumber}` });
  },
);

test("reads the list as of an instant, which says what it counted and goes back to now", async ({
  page,
  person,
  signedIn,
}) => {
  const run = marker();
  const requester = await person("requester");
  const before = new Date(Date.now() - 1000).toISOString();
  await startPurchase({ requester: requester.ctx, marker: run });
  await signedIn("approver");
  await page.goto(`${list}?q=${run}`);
  await expect(page.getByRole("list", { name: "Cases" }).getByRole("link")).toHaveCount(1);
  await page.goto(`${list}?q=${run}&as_of=${encodeURIComponent(before)}`);
  const banner = page.getByRole("status").filter({ hasText: /you can read now/ });
  await expect(banner).toContainText("you can read now");
  await expect(page.getByText("No cases match this search")).toBeVisible();
  await banner.getByRole("button", { name: "Back to now" }).click();
  await expect(page).not.toHaveURL(/as_of=/);
  await expect(page.getByRole("list", { name: "Cases" }).getByRole("link")).toHaveCount(1);
});

test("reads the list with a relative Started condition, from a link and from a saved View", async ({
  page,
  person,
  signedIn,
}) => {
  // The condition stays a condition of the list's read, never a flat start date list-cases refuses
  // (quality web-16 review M1).
  const run = marker();
  const requester = await person("requester");
  const started = await startPurchase({ requester: requester.ctx, marker: run });
  const admin = await signedIn("admin");
  const failed: string[] = [];
  page.on("response", (r) => {
    if (r.status() === 400 && /\/cases(-values)?\b|\/case-values/.test(r.url()))
      failed.push(r.url());
  });
  const before = { field: "started", op: "before", value: "-P30D" };
  await page.goto(`${list}?q=${run}&filter=${encodeURIComponent(JSON.stringify(before))}`);
  await expect(page.getByRole("button", { name: /^Started before 30 days ago/ })).toBeVisible();
  await expect(page.getByText("No cases match this search")).toBeVisible();
  const view = await sharedView(admin.ctx, `Recent ${run}`, {
    not: { field: "started", op: "before", value: "-P30D" },
  });
  try {
    await page.goto(`${list}?view=${view.id}&q=${run}`);
    const rows = page.getByRole("list", { name: "Cases" }).getByRole("link");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(`Case ${started.caseNumber}`);
    expect(failed).toEqual([]);
  } finally {
    await admin.ctx.delete(`/api/v1/projects/${view.project}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
  }
});

test("keeps a reader's display of a View their own, and the owner's default for everyone", {
  tag: "@desktop",
}, async ({ page, browser, person, signedIn }) => {
  // The display is the sheet's on a phone; its parts are the popover's here.
  const run = marker();
  const requester = await person("requester");
  await startPurchase({ requester: requester.ctx, marker: run });
  const admin = await signedIn("admin");
  const project = (await projectId(admin.ctx, "purchasing")) as string;
  const view = await api(admin.ctx).post<{ id: string }>(`/api/v1/projects/${project}/views`, {
    name: `Display ${run}`,
    is_shared: true,
    definition: { sort: "updated", direction: "desc", group: "none" },
  });
  try {
    await page.goto(`${list}?view=${view.id}&q=${run}`);
    await page.getByRole("button", { name: /^Display ·/ }).click();
    const panel = page.getByRole("dialog", { name: "Display" });
    await panel
      .getByRole("combobox", { name: "Grouping", exact: true })
      .selectOption({ label: "State" });
    await expect(page.getByRole("heading", { name: /^Active \d+/ })).toBeVisible();
    await expect(page.getByRole("img", { name: "Your own display" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: /^Active \d+/ })).toBeVisible();
    // Another reader sees the View's own display until its owner sets it for everyone.
    const other = await browser.newPage();
    const reviewer = await person("reviewer");
    await actAs(other, reviewer);
    await other.goto(`${list}?view=${view.id}&q=${run}`);
    await expect(other.getByRole("list", { name: "Cases" })).toBeVisible();
    await expect(other.getByRole("heading", { name: /^Active \d+/ })).toHaveCount(0);
    await page.getByRole("button", { name: /^Display ·/ }).click();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/views/"),
    );
    await panel.getByRole("button", { name: "Set default for everyone" }).click();
    await page
      .getByRole("alertdialog", { name: "Set this display as the default?" })
      .getByRole("button", { name: "Set as default" })
      .click();
    expect((await saved).status()).toBe(200);
    await other.reload();
    await expect(other.getByRole("heading", { name: /^Active \d+/ })).toBeVisible();
    await other.close();
  } finally {
    await admin.ctx.delete(`/api/v1/projects/${project}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
  }
});

test("pins a shared View as a tab on its Process's page", async ({ page, signedIn }) => {
  const run = marker();
  const admin = await signedIn("admin");
  const view = await sharedView(admin.ctx, `Pinned ${run}`, {
    field: "overdue",
    op: "is",
    value: true,
  });
  try {
    // The "Case views" tabs are on the Process's Cases tab (process-page.tsx, `shown === "cases"`).
    await page.goto("/projects/purchasing/processes/purchase-request/cases");
    const tabs = page.getByRole("tablist", { name: "Case views" });
    await expect(tabs.getByRole("tab", { name: "Open cases" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByRole("button", { name: "Tabs" }).click();
    await page.getByRole("menuitem", { name: `Pinned ${run}` }).click();
    await tabs.getByRole("tab", { name: `Pinned ${run}` }).click();
    await expect(tabs.getByRole("tab", { name: `Pinned ${run}` })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.reload();
    await expect(tabs.getByRole("tab", { name: `Pinned ${run}` })).toBeVisible();
  } finally {
    await admin.ctx.delete(`/api/v1/projects/${view.project}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
  }
});

test("counts each value in the Filter menu, and groups conditions in the advanced filter", {
  tag: "@desktop",
}, async ({ page, person, signedIn }) => {
  // The Filter menu is the desktop's; a phone opens the sheet.
  const run = marker();
  const requester = await person("requester");
  await startPurchase({ requester: requester.ctx, marker: `${run}a`, amount: "500.00" });
  await startPurchase({ requester: requester.ctx, marker: `${run}b`, amount: "90000.00" });
  await signedIn("approver");
  await page.goto(`${list}?q=${run}`);
  const rows = page.getByRole("list", { name: "Cases" }).getByRole("link");
  await expect(rows).toHaveCount(2);
  await page.keyboard.press("f");
  const filterBy = page.getByRole("combobox", { name: "Filter by" });
  await filterBy.fill("Active");
  // Over the search the list holds: both cases are active.
  await expect(
    page.getByRole("option", { name: "Active", exact: true }),
  ).toHaveAccessibleDescription("2 cases");
  await filterBy.fill("Advanced");
  await page.getByRole("option", { name: "Advanced filter…" }).click();
  const advanced = page.getByRole("dialog", { name: "Advanced filter" });
  await advanced.getByRole("button", { name: "Add condition" }).click();
  await advanced.getByRole("combobox", { name: "Field" }).selectOption({ label: "Amount" });
  await advanced.getByRole("combobox", { name: "Operator" }).selectOption({ label: "more than" });
  await advanced.getByRole("spinbutton", { name: "Value" }).fill("10000");
  await advanced.getByRole("button", { name: "Add condition" }).click();
  await advanced.getByRole("combobox", { name: "Field" }).nth(1).selectOption({ label: "Amount" });
  await advanced
    .getByRole("combobox", { name: "Operator" })
    .nth(1)
    .selectOption({ label: "less than" });
  await advanced.getByRole("spinbutton", { name: "Value" }).nth(1).fill("100");
  // The second row's joiner switches the group from all to any.
  await advanced.getByRole("button", { name: "Match any of these instead" }).click();
  await advanced.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("button", { name: /^Any of 2 conditions/ })).toBeVisible();
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: "Clear any of 2 conditions" }).click();
  await expect(rows).toHaveCount(2);
});

test.describe("filter memory", () => {
  test.use({ rememberFilters: true });

  test("brings a reader's last filter back to a View's plain address, and Clear goes back to the View's", {
    tag: "@desktop",
  }, async ({ page, signedIn }) => {
    // The chips are the desktop's; a phone reads the address.
    await signedIn("reviewer");
    await page.goto(`${list}?view=overdue&final_state=active&overdue=true`);
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("Started");
    await page.getByRole("option", { name: "Started…" }).click();
    const editor = page.getByRole("form", { name: "Filter by Started" });
    await editor.getByRole("combobox", { name: "Operator" }).selectOption({ label: "between" });
    await editor
      .getByRole("combobox", { name: "Date" })
      .selectOption({ label: "Relative to today" });
    await editor.getByRole("spinbutton", { name: "How many" }).fill("4");
    await editor.getByRole("combobox", { name: "Unit" }).selectOption({ label: "weeks" });
    await expect(editor.getByText(/^last 4 weeks · \d+ \w+ to \d+ \w+$/)).toBeVisible();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/view-preferences"),
    );
    await editor.getByRole("button", { name: "Apply" }).click();
    const chipName = /^Started in the last 4 weeks · /;
    const chip = page.getByRole("button", { name: chipName });
    await expect(chip).toBeVisible();
    expect((await saved).status()).toBe(200);
    // The View's plain address brings the reader's filter back.
    await page.goto(`${list}?view=overdue&final_state=active&overdue=true`);
    await expect(page).toHaveURL(/filter=/);
    // Arriving, the row shows from its start, whole chips only: beside this View's actions the
    // date, after the View's own two chips, waits in "+N", which lists every chip (web-19).
    const more = page.getByRole("button", { name: /^\d+ more filters?$/ });
    await more.click();
    await expect(
      page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: chipName }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    // Clear filters goes back to the View's own, and the plain address then stays so.
    const forgot = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/view-preferences"),
    );
    // The bar's, beside the chips; the list's own end says the same.
    await page.getByRole("button", { name: "Clear filters" }).first().click();
    expect((await forgot).status()).toBe(200);
    // Gone, not folded away: the View's own two chips fit with no "+N".
    await expect(chip).toHaveCount(0);
    await expect(more).toHaveCount(0);
    await expect(page).not.toHaveURL(/filter=/);
    await page.goto(`${list}?view=overdue&final_state=active&overdue=true`);
    await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
    await expect(chip).toHaveCount(0);
  });
});

test("follows a reader's display from another of their open pages at once", {
  tag: "@desktop",
}, async ({ page, browser, signedIn }) => {
  // The display is the sheet's on a phone; its parts are the popover's here.
  const run = marker();
  const reviewer = await signedIn("reviewer");
  const other = await browser.newPage();
  await actAs(other, reviewer);
  try {
    await page.goto(`${list}?view=mine&assignee_actor_id=me&final_state=active&q=${run}`);
    await other.goto(`${list}?view=mine&assignee_actor_id=me&final_state=active&q=${run}`);
    await expect(
      other.getByRole("button", { name: /^Display · Last changed first/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /^Display ·/ }).click();
    await page
      .getByRole("dialog", { name: "Display" })
      .getByRole("combobox", { name: "Ordering" })
      .selectOption({ label: "Due soonest first" });
    // The other page follows without a reload.
    await expect(other.getByRole("button", { name: /^Display · Due soonest first/ })).toBeVisible();
    await page
      .getByRole("dialog", { name: "Display" })
      .getByRole("button", { name: "Reset" })
      .click();
    await expect(
      other.getByRole("button", { name: /^Display · Last changed first/ }),
    ).toBeVisible();
  } finally {
    await other.close();
  }
});

test("Shift V shows the display options, as Linear's does", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // A phone has no keyboard; its display is the sheet's.
  await signedIn("approver");
  await page.goto(`${list}?q=${marker()}`);
  await page.getByRole("searchbox", { name: "Search cases" }).blur();
  await page.keyboard.press("Shift+V");
  await expect(page.getByRole("dialog", { name: "Display" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Display" })).toHaveCount(0);
});

test("shows a case in each group of a field of several values, and says so in the headings", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The grouping is read through the address on both; one width is enough. In a project of its
  // own, so the attribute it adds never shows in another test's Filter menu or columns.
  const admin = await signedIn("admin");
  const { run, calls, projectId: project, slug } = await ownProject(admin, "Areas", marker());
  try {
    const started = await startPurchase({
      requester: admin.ctx,
      marker: run,
      projectSlug: slug,
    });
    const objects = await calls.get<{ items: { id: string; slug: string }[] }>(
      `/api/v1/objects?project_id=${project}&limit=200`,
    );
    const object = objects.items.find((o) => o.slug === "purchase-request") as { id: string };
    const areas = await calls.post<{ id: string; slug: string }>("/api/v1/attributes", {
      object_id: object.id,
      name: `Areas ${run}`,
      slug: `areas_${run}`,
      type: "multi_select",
      config: {
        options: [
          { id: "north", label: "North" },
          { id: "south", label: "South" },
        ],
      },
    });
    const detail = await calls.get<{ case: { record_id: string } }>(started.casePath);
    await calls.patch(`/api/v1/records/${detail.case.record_id}`, {
      values: { [areas.slug]: [{ option_id: "north" }, { option_id: "south" }] },
    });
    await page.goto(
      `/projects/${slug}/cases?q=${run}&group=attribute&group_attribute=${encodeURIComponent(`attribute:${areas.id}`)}`,
    );
    for (const area of ["North", "South"]) {
      await expect(
        page.getByRole("heading", { name: `${area} 1 · 1 also in another group` }),
      ).toBeVisible();
      await expect(
        page
          .getByRole("list", { name: area })
          .getByRole("link", { name: new RegExp(`Case ${started.caseNumber}\\b`) }),
      ).toBeVisible();
    }
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("keeps a favorite View in the sidebar, and a subscription tells the Inbox of a newly matching case", {
  tag: "@desktop",
}, async ({ page, person, signedIn }) => {
  // The sidebar and the View's menu are the desktop's here.
  const run = marker();
  const admin = await signedIn("admin");
  const view = await sharedView(admin.ctx, `Watched ${run}`, {
    field: "title",
    op: "contains",
    value: run,
  });
  try {
    await page.goto(`${list}?view=${view.id}`);
    await page.getByRole("button", { name: `Actions for Watched ${run}` }).click();
    const menu = page.getByRole("menu");
    await menu.getByRole("menuitemcheckbox", { name: "Favorite" }).click();
    await menu.getByRole("menuitemcheckbox", { name: "A case newly matches" }).click();
    await page.keyboard.press("Escape");
    const favorite = page.getByRole("list", { name: "Favorites" }).getByRole("link", {
      name: `Watched ${run}`,
    });
    await expect(favorite).toBeVisible();
    // A case that newly matches the View reaches the Inbox.
    const requester = await person("requester");
    const started = await startPurchase({ requester: requester.ctx, marker: run });
    await expect(async () => {
      await page.goto("/inbox");
      await expect(page.getByText(`Now matches Watched ${run}.`)).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 30_000 });
    await expect(page.getByText(`Case ${started.caseNumber}`).first()).toBeVisible();
    await favorite.click();
    await expect(page).toHaveURL(new RegExp(`view=${view.id}`));
  } finally {
    await admin.ctx.delete(`/api/v1/projects/${view.project}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
  }
});

test("f, sta, Enter applies the first State value", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // The f key is the desktop's; a phone opens the sheet.
  await signedIn("approver");
  await page.goto(list);
  await filterByKeys(page, "sta", page.getByRole("option", { name: "Active", exact: true }));
  await expect(page).toHaveURL(/final_state=active/);
  await expect(page.getByText("State: Active")).toBeVisible();
});

test("a reference filter finds a record by name in a long list", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // The f key is the desktop's; a phone opens the sheet.
  test.setTimeout(120_000);
  const admin = await signedIn("admin");
  const { run, calls, projectId: id, slug } = await ownProject(admin, "Long", marker());
  let partyId = "";
  try {
    const objects = await calls.get<{ items: { id: string; slug: string }[] }>(
      `/api/v1/objects?project_id=${id}`,
    );
    const objectId = (s: string) => objects.items.find((o) => o.slug === s)?.id ?? "";
    partyId = objectId("party");
    // More Parties than one page reads, made in order, so the last lies past it.
    let last = "";
    for (let i = 1; i <= 55; i += 1)
      last = (
        await calls.post<{ id: string }>("/api/v1/records", {
          object_id: partyId,
          values: { name: `Longlist ${run} ${i}` },
        })
      ).id;
    await calls.post("/api/v1/attributes", {
      object_id: objectId("purchase-request"),
      name: "Supplier",
      slug: "supplier",
      type: "record_reference",
      config: { object_id: partyId },
    });
    await page.goto(`/projects/${slug}/cases`);
    // Filter and the field, 2; then Enter on the value and Apply, 2 more.
    await filterByKeys(page, "Supplier", page.getByRole("option", { name: "Supplier…" }));
    await expectPresses(
      page,
      async () => {
        const editor = page.getByRole("form", { name: "Filter by Supplier" });
        const box = editor.getByRole("searchbox", { name: "Find a value" });
        await expect(box).toBeFocused();
        await box.fill(`${run} 55`);
        await page.keyboard.press("Enter");
        await expect(editor.getByRole("checkbox", { name: `Longlist ${run} 55` })).toBeChecked();
        await page.keyboard.press("Control+Enter");
      },
      2,
    );
    await expect(
      page.getByRole("button", { name: `Supplier is Longlist ${run} 55` }),
    ).toBeVisible();
    // A Party past the page keeps its name after a reload.
    await page.goto(`/projects/${slug}/cases?party_record_id=${last}`);
    await expect(page.getByText(`Party: Longlist ${run} 55`)).toBeVisible();
    await page.reload();
    await expect(page.getByText(`Party: Longlist ${run} 55`)).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
    if (partyId) await archiveParties(admin.ctx, partyId, run);
  }
});
