import type { CaseDetail } from "@ofrecord/schemas";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, openSidebar, openValueHistory, phone, toast } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// A record against the running app, in a project of the test's own, so no other worker's case
// changes under it: opened from its case, each value changed where it stands past a field's problem
// and a unique clash, read as it was from one value's history, followed by its case, and a Party
// made from Parties; then a requester's own record, open to their edit and commented on, beside
// one they cannot see.

test("an administrator opens a case's record, changes it, reads it as it was before, sees the case follow, and creates a party", async ({
  page,
  signedIn,
}) => {
  // Each value is now its own write, and the case's recheck is waited for.
  test.setTimeout(90_000);
  const admin = await signedIn("admin");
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
      values: {
        item: `Other ${run}`,
        amount: { amount: "1", currency: "USD" },
        vendor: `Other ${run}`,
        code: run,
      },
    });

    await page.goto(`/projects/${slug}/cases/${started.caseId}`);
    await page.getByRole("link", { name: `Northwind ${run}`, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${slug}/objects/purchase-request/records/`));
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveText(`Northwind ${run}`);
    await expect(page.getByText("30,000.00 USD").first()).toBeVisible();
    expect(await axe(page)).toEqual([]);

    // Each value is edited where it stands. Its open case is re-checked by a change, so the
    // changes collect and are saved together, the case re-checked once.
    const value = (label: string) => page.getByRole("button", { name: new RegExp(`^${label}: `) });
    await value("Vendor").click();
    const vendor = page.getByRole("textbox", { name: "Vendor" });
    await expect(vendor).toBeFocused();
    await expect(vendor).toHaveValue(`Northwind ${run}`);
    await expect(
      page.getByText("Saving re-checks the 1 open case that uses this record."),
    ).toBeVisible();
    // A required value emptied shows its problem at its field, which keeps focus.
    await vendor.fill("");
    await vendor.press("Enter");
    await expect(vendor).toHaveAccessibleDescription("Vendor is required.");
    await expect(vendor).toBeFocused();
    await vendor.fill(`Contoso ${run}`);
    await value("Amount").click();
    await page.getByRole("textbox", { name: /^Amount/ }).fill("500");
    await page.getByRole("button", { name: "Save 2 changes" }).click();
    // The save is confirmed once the value reads as saved and nothing waits to be saved.
    await expect(value("Vendor")).toContainText(`Contoso ${run}`);
    await expect(page.getByRole("button", { name: /^Save \d+ changes?$/ })).toHaveCount(0);
    // The record is named by its Item (OWN-4), so a new vendor leaves its name as it was.
    await expect(heading).toHaveText(`Northwind ${run}`);
    await expect(toast(page, `Changed Vendor and Amount of Northwind ${run}`)).toBeVisible();
    // A value another record holds for a unique attribute shows its problem at its field.
    await value("Code").click();
    const code = page.getByRole("textbox", { name: /^Code/ });
    await code.fill(run);
    await code.press("Enter");
    await expect(code).toHaveAccessibleDescription("Another record has this Code.");
    await expect(code).toBeFocused();
    await code.press("Escape");
    await expect(value("Code")).toBeFocused();
    expect(await axe(page)).toEqual([]);

    // History as acts, newest first, the two values one change.
    const history = page.getByRole("list", { name: "History" });
    await expect(history).toContainText(/changed (Vendor and Amount|Amount and Vendor)/);
    // One value's own history: on a phone from its menu, else its clock.
    const vendorHistory = () => openValueHistory(page, "Vendor");
    const vendors = await vendorHistory();
    await expect(vendors.getByRole("listitem")).toHaveCount(2);
    await expect(vendors.getByRole("listitem").first()).toContainText("Current");
    await expect(vendors.getByRole("listitem").last()).toContainText(`Northwind ${run}`);

    // Each way between now and then, followed from the keyboard, leaves focus on the record's name.
    await vendors
      .getByRole("listitem")
      .last()
      .getByRole("link", { name: /^Vendor as of/ })
      .press("Enter");
    await expect(page).toHaveURL(/as_of=/);
    await expect(heading).toHaveText(`Northwind ${run}`);
    await expect(heading).toBeFocused();
    await expect(page.getByText(/^As of \d+ \w+ \d{4}, \d{2}:\d{2}:\d{2} \S+$/)).toBeVisible();
    await expect(page.getByRole("button", { name: /^Vendor: .*Edit$/ })).toHaveCount(0);
    // As it was then, Vendor had held one value.
    const then = await vendorHistory();
    await expect(then.getByRole("listitem")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(then).toBeHidden();
    await page.getByRole("link", { name: "Back to now" }).press("Enter");
    await expect(heading).toHaveText(`Northwind ${run}`);
    await expect(heading).toBeFocused();

    // The case takes the record's name at once; its requirements are rechecked by a job after the
    // change commits (DECISIONS.md), and its history then says why they changed.
    const casePath = `/projects/${slug}/cases/${started.caseId}?tab=history`;
    await page.goto(casePath);
    await expect(page.getByRole("heading", { level: 1, name: `Northwind ${run}` })).toBeVisible();
    // The two values were one change, so the case was re-checked once, for both.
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
    await page.getByRole("button", { name: "New party" }).first().click();
    const party = page.getByRole("form", { name: "New party" });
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
  signedIn,
}) => {
  const requester = await signedIn("requester");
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
    await expect(page.getByRole("button", { name: /^Vendor: / })).toBeVisible();
    const field = page.getByRole("textbox", { name: "Comment" });
    // The page puts focus on its heading once it is read; typing waits for that and for the field,
    // since a letter typed while the page holds focus is a key (C is New case).
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await field.click();
    await expect(field).toBeFocused();
    await field.pressSequentially(`On the record ${run}`);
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

test("an as_of the API would refuse reads the record as it is now", async ({ page, signedIn }) => {
  const requester = await signedIn("requester");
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

test("a saved records View whose filter changed is saved again in place (review B1)", async ({
  page,
  signedIn,
}) => {
  test.skip(phone(page), "A phone's filter chips are in its filter sheet.");
  const admin = await signedIn("admin");
  const run = marker();
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Views ${run}`);
  try {
    const calls = api(admin.ctx);
    const objects = await calls.get<{ items: { id: string; slug: string }[] }>(
      `/api/v1/objects?project_id=${projectId}`,
    );
    const party = objects.items.find((o) => o.slug === "party");
    const name = (
      await calls.get<{ items: { id: string; slug: string }[] }>(
        `/api/v1/attributes?object_id=${party?.id}`,
      )
    ).items.find((a) => a.slug === "name");
    await calls.post(`/api/v1/projects/${projectId}/views`, {
      name: `Brindle ${run}`,
      target: "records",
      object_id: party?.id,
      definition: {
        sort: "created",
        direction: "asc",
        group: "none",
        columns: [],
        filter: { field: `attribute:${name?.id}`, op: "contains", value: "Brindle" },
      },
    });
    await page.goto(`/projects/${slug}/objects/party`);
    await page
      .getByRole("navigation", { name: "Record views" })
      .getByRole("button", { name: `Brindle ${run}` })
      .click();
    await page.getByRole("button", { name: "Clear Name", exact: true }).click();
    const save = page.getByRole("button", { name: "Save changes" });
    await expect(save).toBeVisible();
    await expect(page.getByRole("button", { name: "Save as new view" })).toBeVisible();
    await save.click();
    await expect(save).toHaveCount(0);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
