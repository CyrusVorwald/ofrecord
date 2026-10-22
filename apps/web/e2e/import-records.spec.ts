import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, toast } from "./support/page.ts";
import { cleanUp } from "./support/projects.ts";

// Importing an object's records from a spreadsheet (wave 7, OR-7), in a project of the test's own:
// the empty list offers Import; the file is read and its columns matched; the plan names the row it
// skips and why; Import writes the rest; Undo takes them back as one batch.

test("an administrator imports vendors from a CSV file, reads the plan, imports, and undoes it", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(90_000);
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const project = await calls.post<{ id: string; slug: string }>("/api/v1/projects", {
    name: `Imports ${run}`,
  });
  try {
    const vendor = await calls.post<{ id: string }>("/api/v1/objects", {
      project_id: project.id,
      name: "Vendor",
      plural_name: "Vendors",
      slug: "vendor",
    });
    await calls.post("/api/v1/attributes", {
      object_id: vendor.id,
      name: "Name",
      slug: "name",
      type: "text",
      is_required: true,
    });
    await calls.post("/api/v1/attributes", {
      object_id: vendor.id,
      name: "Code",
      slug: "code",
      type: "text",
      is_unique: true,
    });

    await page.goto(`/projects/${project.slug}/objects/vendor`);
    await expect(page.getByText("No vendors yet")).toBeVisible();
    await page.getByRole("link", { name: "Import from a spreadsheet" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Import vendors");
    expect(await axe(page)).toEqual([]);
    await page.getByLabel("CSV file", { exact: true }).setInputFiles({
      name: "vendors.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`Name,Code\nAcme ${run},A-1\nBeta ${run},B-2\n,C-3\n`),
    });

    await expect(page.getByRole("heading", { level: 1 })).toHaveText("vendors.csv");
    await expect(page.getByRole("combobox", { name: "Attribute for Name" })).toHaveValue("name");
    await expect(
      page.getByText("2 vendors will be created · 1 will be skipped", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Name is required.")).toBeVisible();
    // The rows' table scrolls inside itself; the page never scrolls sideways, on a phone too.
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(await axe(page)).toEqual([]);

    await page.getByRole("button", { name: "Import 2 vendors" }).click();
    await expect(toast(page, "Imported 2 vendors")).toBeVisible();
    await expect(page.getByText(/confirmed it/)).toBeVisible();
    const undo = page.getByRole("button", { name: "Undo import" });
    await expect(undo).toBeVisible();
    expect(await axe(page)).toEqual([]);

    await page.goto(`/projects/${project.slug}/objects/vendor`);
    await expect(page.getByText(`Acme ${run}`).first()).toBeVisible();
    await page.goBack();
    await undo.click();
    await expect(page.getByText("Undone", { exact: true })).toBeVisible();
    await page.goto(`/projects/${project.slug}/objects/vendor`);
    await expect(page.getByText("No vendors yet")).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});
