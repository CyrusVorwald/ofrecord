import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import type { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, openPalette, openValueHistory, phone } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { filterByKeys } from "./support/presses.ts";
import { cleanUp, ownProject } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { listCount } from "./support/records.ts";

// An object's records as a table, and a record's page around it (wave 7), against the running app
// in a project of the test's own: the table's case column, count, order, columns, and search; a
// record found from the palette; a reference that links; the side column held at the right edge
// with no case row cut; and the attribute that names each record.

/** A Party of the run's, and the Supplier attribute of a purchase request that refers to Parties. */
async function partyAndSupplier(calls: ReturnType<typeof api>, projectId: string, run: string) {
  const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
    `/api/v1/objects?project_id=${projectId}`,
  );
  const objectId = (s: string) => objects.items.find((o) => o.slug === s)?.id;
  const party = await calls.post<{ id: string }>("/api/v1/records", {
    object_id: objectId("party"),
    values: { name: `Brindle ${run}` },
  });
  const supplier = await calls.post<{ id: string }>("/api/v1/attributes", {
    object_id: objectId("purchase-request"),
    name: "Supplier",
    slug: "supplier",
    type: "record_reference",
    config: { object_id: objectId("party") },
  });
  return { party, supplier };
}

test("the records table shows each request's case, counts, orders by a column, hides one, searches, and links a reference", async ({
  page,
  signedIn,
}) => {
  // Two cases started and a party made first, then a dozen steps on the table.
  test.setTimeout(90_000);
  const admin = await signedIn("admin");
  const { run, calls, projectId, slug } = await ownProject(admin, "Table", marker());
  const started: string[] = [];
  try {
    const { party } = await partyAndSupplier(calls, projectId, run);
    const small = await startPurchase({
      requester: admin.ctx,
      marker: run,
      projectSlug: slug,
      vendor: `Alder ${run}`,
      amount: "500.00",
    });
    const large = await startPurchase({
      requester: admin.ctx,
      marker: run,
      projectSlug: slug,
      vendor: `Zephyr ${run}`,
    });
    started.push(small.casePath, large.casePath);
    const largeRecord = (await calls.get<CaseDetail>(large.casePath)).case.record_id;
    await calls.patch(`/api/v1/records/${largeRecord}`, {
      values: { supplier: { record_id: party.id } },
    });

    await page.goto(`/projects/${slug}/objects/purchase-request`);
    await expect(page.getByRole("heading", { level: 1, name: "Purchase requests" })).toBeVisible();
    await expect(listCount(page, "2 purchase requests")).toBeVisible();
    if (phone(page)) {
      // Two lines a record: its name, then where its case stands.
      const rows = page.getByRole("list", { name: "Purchase requests" });
      await expect(rows.getByRole("link", { name: `Alder ${run}` })).toBeVisible();
      await expect(rows).toContainText(`Case ${small.caseNumber}`);
      await expectNoAxeViolations(page);
      return;
    }
    const table = page.getByRole("table", { name: "Purchase requests" });
    const names = table.getByRole("rowheader");
    // Last changed first (records-lists 5.5): Zephyr's request was made after Alder's.
    await expect(names).toHaveText([`Zephyr ${run}`, `Alder ${run}`]);
    // Each request's case beside it, whom it waits on in the row (principle 1).
    const zephyr = table.getByRole("row").filter({ hasText: `Zephyr ${run}` });
    await expect(zephyr.getByRole("link", { name: `Case ${large.caseNumber}` })).toBeVisible();
    await expect(zephyr).toContainText(/Quote/);
    // A reference is a link to the record it names.
    await zephyr.getByRole("link", { name: `Brindle ${run}` }).click();
    await expect(page).toHaveURL(new RegExp(`/objects/party/records/${party.id}`));
    await page.goBack();
    await expectNoAxeViolations(page);

    // Ordering by a column is the reader's own display, kept across a reload.
    await table.getByRole("button", { name: "Amount" }).click();
    await page.getByRole("menuitem", { name: "Sort descending" }).click();
    await expect(names).toHaveText([`Zephyr ${run}`, `Alder ${run}`]);
    await expect(page.getByRole("button", { name: /Display · Amount descending/ })).toBeVisible();
    await table.getByRole("button", { name: "Category" }).click();
    await page.getByRole("menuitem", { name: "Hide column" }).click();
    await expect(table.getByRole("columnheader", { name: "Category" })).toHaveCount(0);
    await page.reload();
    await expect(names).toHaveText([`Zephyr ${run}`, `Alder ${run}`]);
    await expect(table.getByRole("columnheader", { name: "Category" })).toHaveCount(0);

    // The search keeps the records whose name holds it, in the address.
    await page.keyboard.press("/");
    const search = page.getByRole("searchbox", { name: "Search purchase requests" });
    await expect(search).toBeFocused();
    await search.fill("alder");
    await expect(page).toHaveURL(/q=alder/);
    await expect(names).toHaveText([`Alder ${run}`]);
    await expect(listCount(page, "1 purchase request")).toBeVisible();

    // The Filter menu offers one Name for Parties, where the built-in name and the attribute were two.
    await page.goto(`/projects/${slug}/objects/party`);
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await expect(page.getByRole("option", { name: /^Name/ })).toHaveCount(1);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the palette finds a record by name, and a record's side column is held at the right edge with no case row cut", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { run, calls, slug } = await ownProject(admin, "Side", marker());
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    const recordId = (await calls.get<CaseDetail>(started.casePath)).case.record_id;

    await page.goto(`/projects/${slug}/cases`);
    const field = await openPalette(page);
    await field.fill(`Northwind ${run}`);
    const found = page.getByRole("option", {
      name: new RegExp(`^Northwind ${run}.*Purchase request`),
    });
    await expect(found).toBeVisible();
    await found.click();
    await expect(page).toHaveURL(new RegExp(`/objects/purchase-request/records/${recordId}`));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Northwind ${run}`);

    const cases = page.getByRole("region", { name: "Cases" });
    const row = cases.getByRole("link", { name: new RegExp(`^Case ${started.caseNumber}`) });
    await expect(row).toBeVisible();
    // A case titled by the record leads with its process, not the record's own name again.
    await expect(row).not.toContainText(`Northwind ${run}`);
    await expect(row).toContainText("Purchase request");
    const widths = phone(page) ? [390] : [1440, 1920];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      // Nothing in the row is cut: whom the case waits on wraps in the column, and no part of
      // the row, the waiting-on words included, is cut short inside it (OR-1).
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      const cut = await row.evaluate((el) =>
        [el, ...el.querySelectorAll<HTMLElement>("span")]
          // A screen reader's words, clipped to a pixel by design, are no part a reader sees.
          .filter((part) => part.checkVisibility() && !part.classList.contains("sr-only"))
          .filter((part) => part.scrollWidth > part.clientWidth + 1)
          .map((part) => part.textContent),
      );
      expect(cut).toEqual([]);
      if (width >= 1280) {
        const side = await cases.evaluate((el) =>
          (el.parentElement as HTMLElement).getBoundingClientRect(),
        );
        const main = await page
          .getByRole("main")
          .evaluate((el) => el.getBoundingClientRect().right);
        expect(Math.abs(main - side.right)).toBeLessThanOrEqual(1);
        // The main column takes the width the side column leaves: it reaches the side column.
        const column = await page.getByRole("heading", { level: 1 }).evaluate((el) => {
          let at = el.parentElement as HTMLElement;
          while (at.parentElement && getComputedStyle(at).overflowY !== "auto")
            at = at.parentElement;
          return at.getBoundingClientRect().right;
        });
        expect(Math.abs(column - side.left)).toBeLessThanOrEqual(1);
      }
    }
    await expectNoAxeViolations(page);

    // An earlier value, used again from the value's own history, is one change.
    await calls.patch(`/api/v1/records/${recordId}`, { values: { vendor: `Later ${run}` } });
    await page.reload();
    const vendors = await openValueHistory(page, "Vendor");
    await vendors.getByRole("button", { name: "Use this value" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Northwind ${run}`);
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});

test("Set default for everyone makes the reader's order a records View's, once the server has it", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The table and its column menu are the desktop's.
  const admin = await signedIn("admin");
  const { run, calls, projectId, slug } = await ownProject(admin, "Default", marker());
  const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
    `/api/v1/objects?project_id=${projectId}`,
  );
  const objectId = objects.items.find((o) => o.slug === "purchase-request")?.id;
  const attributes = await calls.get<ListPage<{ id: string; slug: string }>>(
    `/api/v1/attributes?object_id=${objectId}`,
  );
  const amount = attributes.items.find((a) => a.slug === "amount")?.id;
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    const view = await calls.post<{ id: string }>(`/api/v1/projects/${projectId}/views`, {
      name: `Requests ${run}`,
      target: "records",
      object_id: objectId,
      is_shared: true,
      definition: { sort: "created", direction: "asc", group: "none" },
    });
    await page.goto(`/projects/${slug}/objects/purchase-request?view=${view.id}`);
    const table = page.getByRole("table", { name: "Purchase requests" });
    await table.getByRole("button", { name: "Amount" }).click();
    await page.getByRole("menuitem", { name: "Sort descending" }).click();
    await expect(table.getByRole("columnheader", { name: /Amount/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    await page.getByRole("button", { name: /^Display/ }).click();
    await page.getByRole("button", { name: "Set default for everyone" }).click();
    await page.getByRole("button", { name: "Set as default" }).click();
    await expect
      .poll(async () => {
        const views = await calls.get<{
          items: { id: string; definition: Record<string, unknown> }[];
        }>(`/api/v1/projects/${projectId}/views?target=records&object_id=${objectId}`);
        return views.items.find((v) => v.id === view.id)?.definition;
      })
      .toMatchObject({
        sort: "attribute",
        sort_attribute: `attribute:${amount}`,
        direction: "desc",
      });
    // The reader's own display went back to the View's, which is now theirs too.
    await expect(page.getByRole("img", { name: "Your own display" })).toHaveCount(0);
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});

test("an administrator chooses the attribute that names each record, and the records and their cases follow", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { run, calls, projectId, slug } = await ownProject(admin, "Names", marker());
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    // The template names each request by its Item (OWN-4); the administrator chooses Vendor.
    started = await startPurchase({
      requester: admin.ctx,
      marker: run,
      projectSlug: slug,
      item: `Laptops ${run}`,
    });
    expect(objects.items.some((o) => o.slug === "purchase-request")).toBe(true);

    await page.goto(`/projects/${slug}/objects/purchase-request/attributes`);
    await expect(
      page.getByRole("list", { name: "Attributes" }).getByRole("button", { name: /^Item/ }),
    ).toContainText("Names each record");
    await page
      .getByRole("combobox", { name: "Each record is named by" })
      .selectOption({ label: "Vendor" });
    await expect(page.getByRole("region", { name: "Notifications" })).toContainText(
      "Each purchase request is named by its Vendor",
    );
    // Each case is titled again in a job of its own after the choice commits (records/index.ts,
    // changeNaming), so the page is read once the case's title has followed.
    const casePath = started.casePath;
    await expect
      .poll(async () => (await calls.get<CaseDetail>(casePath)).title, {
        message: "the case was titled again",
        ...pollOptions,
      })
      .toBe(`Northwind ${run}`);
    await page.goto(`/projects/${slug}/cases/${started.caseId}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Northwind ${run}`);
    await expectNoAxeViolations(page);
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});

/** The seeded Purchase requests list, its Filter ready, for a reader who need change nothing. */
async function openPurchaseRequests(page: Page) {
  await page.goto("/projects/purchasing/objects/purchase-request");
  await expect(page.getByRole("heading", { level: 1, name: "Purchase requests" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Filter", exact: true })).toBeVisible();
}

test("f opens Filter on a records list, and Enter chooses the first row", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The f key is the desktop's; a phone opens the sheet.
  await signedIn("approver");
  await openPurchaseRequests(page);
  await page.keyboard.press("f");
  await expect(page.getByRole("combobox", { name: "Filter by" })).toBeFocused();
  // With no row highlighted Enter still chooses the first shown: a field, which opens its editor.
  const first = await page.getByRole("option").first().textContent();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("form", { name: `Filter by ${first?.replace("…", "")}` }),
  ).toBeVisible();
});

test("f, a records field's name, Enter applies its first value", { tag: "@desktop" }, async ({
  page,
  signedIn,
}) => {
  // The f key is the desktop's; a phone opens the sheet.
  await signedIn("approver");
  await openPurchaseRequests(page);
  await filterByKeys(
    page,
    "categ",
    page.getByRole("group", { name: "Category" }).getByRole("option").first(),
  );
  await expect(page.getByRole("button", { name: /^Category is / })).toBeVisible();
});

test("a filter by a reference reads by the record's name, after reload too", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { run, calls, projectId, slug } = await ownProject(admin, "Named", marker());
  try {
    const { party, supplier } = await partyAndSupplier(calls, projectId, run);
    const filter = {
      and: [{ field: `attribute:${supplier.id}`, op: "any_of", value: [party.id] }],
    };
    await page.goto(
      `/projects/${slug}/objects/purchase-request?filter=${encodeURIComponent(JSON.stringify(filter))}`,
    );
    const chip = page.getByRole("button", { name: `Supplier is Brindle ${run}` });
    await expect(chip).toBeVisible();
    await page.reload();
    await expect(chip).toBeVisible();
    await expect(page.getByText(party.id)).toHaveCount(0);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
