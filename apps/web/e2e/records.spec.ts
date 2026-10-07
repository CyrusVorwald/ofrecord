import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openSidebar } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

// A record against the running app, in a project of the test's own, so no other worker's case
// changes under it: opened from its case, changed past a field's problem and a unique clash, read
// as it was, followed by its case, and a Party made from Parties; then a requester's own record,
// open to their edit and commented on, beside one they cannot see.

test("an administrator opens a case's record, changes it, reads it as it was before, sees the case follow, and creates a party", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const calls = api(admin.ctx);
  const run = marker();
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Records ${run}`);
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    // A unique code another record of the project already holds.
    const objects = await calls.get<{ items: { id: string; slug: string }[] }>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const objectId = objects.items.find((o) => o.slug === "purchase-request")?.id;
    await calls.post("/api/v1/attributes", {
      object_id: objectId,
      name: "Code",
      slug: "code",
      type: "text",
      is_unique: true,
    });
    await calls.post("/api/v1/records", {
      object_id: objectId,
      values: { amount: { amount: "1", currency: "USD" }, vendor: `Other ${run}`, code: run },
    });

    await page.goto(`/projects/${slug}/cases/${started.caseId}`);
    await page.getByRole("link", { name: `Northwind ${run}`, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/objects/purchase-request/records/`));
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(`Northwind ${run}`);
    await expect(page.getByText("30,000.00 USD").first()).toBeVisible();
    expect(await axe(page)).toEqual([]);

    await page.getByRole("button", { name: "Edit", exact: true }).click();
    const form = page.getByRole("form", { name: "Edit record" });
    const vendor = form.getByRole("textbox", { name: "Vendor" });
    await expect(vendor).toHaveValue(`Northwind ${run}`);
    // A required value emptied shows its problem at its field, which takes focus.
    await vendor.fill("");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(vendor).toHaveAccessibleDescription("Vendor is required.");
    await expect(vendor).toBeFocused();
    // A value another record holds for a unique attribute, the same.
    await vendor.fill(`Contoso ${run}`);
    const code = form.getByRole("textbox", { name: /^Code/ });
    await code.fill(run);
    await form.getByRole("button", { name: "Save" }).click();
    await expect(code).toHaveAccessibleDescription("Another record has this Code.");
    await expect(code).toBeFocused();
    await code.fill("");
    await form.getByRole("textbox", { name: "Amount" }).fill("500");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
    await expect(heading).toHaveText(`Contoso ${run}`);

    // Newest first.
    const history = page.getByRole("list", { name: "Value history" });
    const vendors = history.getByRole("listitem").filter({ hasText: /^Vendor/ });
    await expect(vendors).toHaveCount(2);
    await expect(vendors.first()).toContainText("Current");
    await expect(vendors.last()).toContainText(`Northwind ${run}`);
    await expect(vendors.last()).toContainText("Until");

    // Each way between now and then, followed from the keyboard, leaves focus on the record's name.
    await vendors
      .last()
      .getByRole("link", { name: /the record as of/ })
      .press("Enter");
    await expect(page).toHaveURL(/as_of=/);
    await expect(heading).toHaveText(`Northwind ${run}`);
    await expect(heading).toBeFocused();
    await expect(page.getByText(/^As of \d+ \w+ \d{4}, \d{2}:\d{2}:\d{2} UTC$/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
    await expect(history.getByRole("listitem").filter({ hasText: /^Vendor/ })).toHaveCount(1);
    await page.getByRole("link", { name: "Back to now" }).press("Enter");
    await expect(heading).toHaveText(`Contoso ${run}`);
    await expect(heading).toBeFocused();

    // The case takes the record's name at once; its requirements are rechecked by a job after the
    // change commits (DECISIONS.md), and its history then says why they changed.
    const casePath = `/projects/${slug}/cases/${started.caseId}?tab=history`;
    await page.goto(casePath);
    await expect(page.getByRole("heading", { level: 1, name: `Contoso ${run}` })).toBeVisible();
    const rechecked = page.getByText(
      "The requirements were rechecked after Vendor and Amount changed.",
    );
    await expect(async () => {
      await page.goto(casePath);
      await expect(rechecked).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    await openSidebar(page);
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Parties" })
      .click();
    await expect(page.getByRole("heading", { level: 1, name: "Parties" })).toBeVisible();
    await page.getByRole("button", { name: "New record" }).click();
    const party = page.getByRole("form", { name: "New record" });
    await expect(party.getByRole("textbox", { name: /^Name/ })).toBeFocused();
    await party.getByRole("textbox", { name: /^Name/ }).fill(`Party ${run}`);
    await party.getByRole("button", { name: "Create record" }).click();
    await expect(heading).toHaveText(`Party ${run}`);
    await expect(heading).toBeFocused();
    await expect(page).toHaveURL(/\/objects\/party\/records\//);
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});

test("a requester may edit and comment on their own record and cannot open another's", async ({
  page,
  person,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  const admin = await person("admin");
  const run = marker();
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: requester.ctx, marker: run });
    const theirs = await startPurchase({ requester: admin.ctx, marker: `${run}-admin` });
    const recordOf = async (casePath: string) =>
      (await api(admin.ctx).get<CaseDetail>(casePath)).case.record_id;
    const hidden = await recordOf(theirs.casePath);
    await cleanUp(admin.ctx, theirs.casePath);

    await page.goto(`/projects/purchasing/cases/${started.caseId}`);
    await page.getByRole("link", { name: `Northwind ${run}`, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Northwind ${run}`);
    await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeVisible();
    const field = page.getByRole("textbox", { name: "Comment" });
    await field.click();
    await page.keyboard.type(`On the record ${run}`);
    await page.getByRole("button", { name: "Comment" }).click();
    await expect(page.getByRole("article", { name: "Comment by Riley Requester" })).toContainText(
      `On the record ${run}`,
    );

    await page.goto(`/projects/purchasing/objects/purchase-request/records/${hidden}`);
    await expect(page.getByText("This record does not exist")).toBeVisible();
  } finally {
    await cleanUp(requester.ctx, started?.casePath);
  }
});

test("an as_of the API would refuse reads the record as it is now", async ({
  page,
  playwright,
  baseURL,
}) => {
  const requester = await signedInPage(
    { playwright, page, baseURL: baseURL as string },
    "requester",
  );
  const run = marker();
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: requester.ctx, marker: run });
    const { record_id } = (await api(requester.ctx).get<CaseDetail>(started.casePath)).case;
    const address = `/projects/purchasing/objects/purchase-request/records/${record_id}`;
    for (const asOf of ["garbage", "2026-10-06T03:31:14", "2026-02-30T00:00:00Z"]) {
      const read = page.waitForRequest((r) => r.url().endsWith("/records/by-ids"));
      await page.goto(`${address}?as_of=${encodeURIComponent(asOf)}`);
      expect((await read).postDataJSON()).not.toHaveProperty("as_of");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Northwind ${run}`);
      await expect(page.getByText("30,000.00 USD").first()).toBeVisible();
      await expect(page.getByText("The request is not valid.")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Back to now" })).toHaveCount(0);
    }
  } finally {
    await cleanUp(requester.ctx, started?.casePath);
  }
});
