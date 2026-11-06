import type { Request } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, nextFrames, toast } from "./support/page.ts";
import { cleanUp, ownProject } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { archiveParties, partyObjectId } from "./support/records.ts";

// Records on the case list's primitives and found everywhere (records-lists part 5), against the
// running app in a project of the test's own: requests selected and edited together, server-
// confirmed with Undo; a records list's filter in its address; and a Party found on the search
// page's Records tab.

test("ticks three requests, sets Urgent on them in one change that says what it re-checks, and Undo sets them back", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // A phone selects by a row's long press; the bar and its Edit are the same (stories).
  // Selecting by pointer is the desktop's.
  test.setTimeout(120_000);
  const admin = await signedIn("admin");
  const { run, calls, projectId, slug } = await ownProject(admin, "Bulk", marker());
  const started: string[] = [];
  try {
    for (const vendor of ["Alder", "Birch", "Cedar"])
      started.push(
        (
          await startPurchase({
            requester: admin.ctx,
            marker: run,
            projectSlug: slug,
            vendor: `${vendor} ${run}`,
          })
        ).casePath,
      );
    await page.goto(`/projects/${slug}/objects/purchase-request`);
    const table = page.getByRole("table", { name: "Purchase requests" });
    // Last changed first: the third request made leads.
    await expect(table.getByRole("rowheader").first()).toContainText("Cedar");

    // 1 to 3: three ticks, the third with Shift for the run between.
    await table.getByRole("checkbox", { name: /^Select .*Cedar/ }).click();
    await table.getByRole("checkbox", { name: /^Select .*Alder/ }).click({ modifiers: ["Shift"] });
    const bar = page.getByRole("region", { name: "Selected rows" });
    await expect(bar).toContainText("3 selected");
    // 4: Edit, which opens above the bar on the first attribute.
    await bar.getByRole("button", { name: "Edit…" }).click();
    const layer = page.getByRole("form", { name: "Edit 3 purchase requests" });
    await layer.getByRole("combobox", { name: "Attribute" }).selectOption({ label: "Urgent" });
    // 5: Urgent ticked; its dry run says what the change re-checks before anything is sent.
    await layer.getByRole("checkbox", { name: /^Urgent/ }).check();
    await expect(layer).toContainText("Changing 3 purchase requests. It re-checks 3 open cases.");
    await expectNoAxeViolations(page);
    const sent = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/records/updates") && r.request().method() === "POST",
    );
    // The rows as shown before the change, which it must not reorder under the pointer (S5).
    const rowsShown = () => table.getByRole("rowheader").allTextContents();
    const shownBefore = await rowsShown();
    const lastRow = table.getByRole("rowheader").last();
    const lastAt = (await lastRow.boundingBox())?.y;
    // The list read again once the change answers (its write invalidates the records' lists): a
    // read asked after the change was sent, so none already in flight can stand in for it.
    let changeSent = false;
    const askedAfter = new Set<Request>();
    page.on("request", (r) => {
      if (r.url().endsWith("/api/v1/records/updates")) changeSent = true;
      else if (changeSent) askedAfter.add(r);
    });
    const reread = page.waitForResponse(
      (r) =>
        askedAfter.has(r.request()) &&
        /\/api\/v1\/records\?/.test(r.url()) &&
        r.request().method() === "GET",
    );
    // 6: Change.
    await layer.getByRole("button", { name: "Change 3 purchase requests" }).click();
    expect((await sent).ok()).toBe(true);
    const said = toast(page, "Changed Urgent of 3 purchase requests");
    await expect(said).toBeVisible();
    // Read again, the list keeps its order and place.
    await reread;
    await nextFrames(page);
    expect(await rowsShown()).toEqual(shownBefore);
    expect((await lastRow.boundingBox())?.y).toBe(lastAt);
    const objects = await calls.get<ListPage<{ id: string; slug: string }>>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const requests = objects.items.find((o) => o.slug === "purchase-request")?.id;
    const urgent = async () =>
      (
        await calls.get<{ items: { values: Record<string, unknown> }[] }>(
          `/api/v1/records?object_id=${requests}&limit=50`,
        )
      ).items.map((r) => r.values.urgent ?? null);
    expect(await urgent()).toEqual([true, true, true]);
    // The selection stays, as Linear keeps it after a bulk act.
    await expect(bar).toContainText("3 selected");

    await said.getByRole("button", { name: "Undo" }).click();
    await expect.poll(urgent).toEqual([null, null, null]);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a records list keeps its filter in the address, through a reload and Back", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(90_000);
  const admin = await signedIn("admin");
  const { run, slug } = await ownProject(admin, "Address", marker());
  const started: string[] = [];
  try {
    started.push(
      (await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug })).casePath,
    );
    await page.goto(`/projects/${slug}/objects/purchase-request`);
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("Urgent");
    await page
      .getByRole("option", { name: /^Urgent/ })
      .first()
      .click();
    const editor = page.getByRole("form", { name: /^Filter by Urgent/ });
    if (await editor.isVisible()) await editor.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/filter=/);
    const chip = page.getByRole("button", { name: /^Urgent/ }).first();
    await expect(chip).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: /^Urgent/ }).first()).toBeVisible();
    await page.goBack();
    await expect(page).not.toHaveURL(/filter=/);
  } finally {
    for (const path of started) await cleanUp(admin.ctx, path);
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the search page finds a party under Records, and a search that finds no case offers it", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const parties = await partyObjectId(admin.ctx);
  const name = `Juniper ${run}`;
  try {
    await api(admin.ctx).post("/api/v1/records", {
      object_id: parties,
      values: { name },
    });
    await page.goto(`/search?q=${encodeURIComponent(name)}`);
    await expect(page.getByRole("heading", { name: `No cases match ${name}` })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Records\s*1/ })).toBeVisible();
    await page.getByRole("link", { name: "Show the record" }).click();
    await expect(page).toHaveURL(/type=records/);
    const found = page.getByRole("list", { name: "Records" }).getByRole("link", { name });
    await expect(found).toBeVisible();
    await expectNoAxeViolations(page);
    await found.click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(name);
  } finally {
    await archiveParties(admin.ctx, parties, run);
  }
});
