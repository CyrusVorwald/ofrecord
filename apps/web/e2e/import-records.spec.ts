import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, toast } from "./support/page.ts";
import { cleanUp } from "./support/projects.ts";

// Importing an object's records from a spreadsheet (wave 7, OR-7), in a project of the test's own:
// the empty list offers Import; the file is read and its columns matched; the plan names the row it
// skips and why; Import writes the rest; Undo takes them back as one batch.

/**
 * The administrator signed in, and a project of the test's own with a Vendor object holding
 * `attributes`, made through the API; `run` marks what the test makes.
 */
async function vendorProject(
  signedIn: (username: string) => Promise<{ ctx: Parameters<typeof api>[0] }>,
  name: string,
  attributes: Record<string, unknown>[],
) {
  test.setTimeout(90_000);
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const project = await calls.post<{ id: string; slug: string }>("/api/v1/projects", {
    name: `${name} ${run}`,
  });
  const vendor = await calls.post<{ id: string }>("/api/v1/objects", {
    project_id: project.id,
    name: "Vendor",
    plural_name: "Vendors",
    slug: "vendor",
  });
  for (const attribute of attributes)
    await calls.post("/api/v1/attributes", { object_id: vendor.id, ...attribute });
  return { admin, project, run };
}

test("an administrator imports vendors from a CSV file, reads the plan, imports, and undoes it", async ({
  page,
  signedIn,
}) => {
  const { admin, project, run } = await vendorProject(signedIn, "Imports", [
    { name: "Name", slug: "name", type: "text", is_required: true },
    { name: "Code", slug: "code", type: "text", is_unique: true },
  ]);
  try {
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

test("an administrator fixes a value the file names that the attribute lacks, in place, and the plan counts it", async ({
  page,
  signedIn,
}) => {
  const { admin, project, run } = await vendorProject(signedIn, "Review", [
    { name: "Name", slug: "name", type: "text" },
    {
      name: "Tier",
      slug: "tier",
      type: "select",
      config: {
        options: [
          { id: "gold", label: "Gold" },
          { id: "silver", label: "Silver" },
        ],
      },
    },
  ]);
  try {
    await page.goto(`/projects/${project.slug}/objects/vendor/import`);
    await page.getByLabel("CSV file", { exact: true }).setInputFiles({
      name: "tiers.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`Name,Tier\nAcme ${run},Gold\nBeta ${run},Bronze\nCedar ${run},Bronze\n`),
    });
    await expect(
      page.getByText("1 vendor will be created · 2 will be skipped", { exact: true }),
    ).toBeVisible();
    const values = page.getByRole("region", { name: "Values" });
    await expect(values.getByText("2 rows")).toBeVisible();
    await values.getByRole("button", { name: "Choose" }).first().click();
    // Chosen in a popover beside Choose, over the page (wave 7, CT-2).
    const form = page.getByRole("form", { name: "What Bronze imports as" });
    await form.getByRole("combobox").selectOption("silver");
    expect(await axe(page)).toEqual([]);
    await form.getByRole("button", { name: "Import as this" }).click();
    await expect(values.getByText("Imports as Silver")).toBeVisible();
    await expect(page.getByText("3 vendors will be created", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Import 3 vendors" }).click();
    await expect(page.getByRole("button", { name: "Undo import" })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});
