import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { phone } from "./support/page.ts";
import { projectId } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// The case query in the running app (wave 6): an Attribute's condition from the Filter menu, the
// list as of an instant, a reader's own display over a View's, and a View pinned on a Process.

const list = "/projects/purchasing/cases";

test("filters the list by an Attribute's condition, as a chip the address keeps", async ({
  page,
  person,
  signedIn,
}, testInfo) => {
  test.skip(phone(page), "The Filter menu's editor is the desktop's; a phone reads the address.");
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
});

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

test("keeps a reader's display of a View their own, and the owner's default for everyone", async ({
  page,
  browser,
  person,
  signedIn,
}) => {
  test.skip(
    phone(page),
    "The display is the sheet's on a phone; its parts are the popover's here.",
  );
  const run = marker();
  const requester = await person("requester");
  await startPurchase({ requester: requester.ctx, marker: run });
  const admin = await signedIn("admin");
  const project = (await projectId(admin.ctx, "purchasing")) as string;
  const view = await api(admin.ctx).post<{ id: string }>(`/api/v1/projects/${project}/views`, {
    name: `Display ${run}`,
    is_shared: true,
    definition: { filters: {}, sort: "updated", direction: "desc", group: "none" },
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
    await other.context().addCookies((await reviewer.ctx.storageState()).cookies);
    await other.goto(`${list}?view=${view.id}&q=${run}`);
    await expect(other.getByRole("list", { name: "Cases" })).toBeVisible();
    await expect(other.getByRole("heading", { name: /^Active \d+/ })).toHaveCount(0);
    await page.getByRole("button", { name: /^Display ·/ }).click();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "PATCH" && r.url().includes("/views/"),
    );
    await panel.getByRole("button", { name: "Set default for everyone" }).click();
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
  const project = (await projectId(admin.ctx, "purchasing")) as string;
  const view = await api(admin.ctx).post<{ id: string }>(`/api/v1/projects/${project}/views`, {
    name: `Pinned ${run}`,
    is_shared: true,
    definition: {
      filters: {},
      filter: { field: "overdue", op: "is", value: true },
      sort: "updated",
      direction: "desc",
      group: "none",
    },
  });
  try {
    await page.goto("/projects/purchasing/processes/purchase-request");
    const tabs = page.getByRole("navigation", { name: "Case views" });
    await expect(tabs.getByRole("button", { name: "Open cases" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.getByRole("button", { name: "Tabs" }).click();
    await page.getByRole("menuitem", { name: `Pinned ${run}` }).click();
    await tabs.getByRole("button", { name: `Pinned ${run}` }).click();
    await expect(tabs.getByRole("button", { name: `Pinned ${run}` })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.reload();
    await expect(tabs.getByRole("button", { name: `Pinned ${run}` })).toBeVisible();
  } finally {
    await admin.ctx.delete(`/api/v1/projects/${project}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
  }
});
