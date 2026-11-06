import { expect, test } from "./support/fixtures.ts";
import { vendorProject } from "./support/imports.ts";
import { expectNoAxeViolations, toast } from "./support/page.ts";
import { cleanUp } from "./support/projects.ts";

// Importing an object's records from a spreadsheet (wave 7, OR-7), in a project of the test's own:
// the empty list offers Import; the file is read and its columns matched; the plan names the row it
// skips and why; Import writes the rest; Undo takes them back as one batch.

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
    await expectNoAxeViolations(page);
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
    await expectNoAxeViolations(page);

    await page.getByRole("button", { name: "Import 2 vendors" }).click();
    await expect(toast(page, "Imported 2 vendors")).toBeVisible();
    await expect(page.getByText(/confirmed it/)).toBeVisible();
    const undo = page.getByRole("button", { name: "Undo import" });
    await expect(undo).toBeVisible();
    await expectNoAxeViolations(page);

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

test("an administrator fixes a value the file names that the attribute lacks, in place, and the plan says it", async ({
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
    // An option the optional Tier lacks keeps its row, Tier left empty and said (clarity critique).
    await expect(page.getByText("3 vendors will be created", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("region", { name: "2 rows have a value left empty" }),
    ).toContainText("Tier has no option Bronze.");
    const values = page.getByRole("region", { name: "Values" });
    await expect(values.getByText("2 rows")).toBeVisible();
    await values.getByRole("button", { name: "Choose" }).first().click();
    // Chosen in a popover beside Choose, over the page (wave 7, CT-2).
    const form = page.getByRole("form", { name: "What Bronze imports as" });
    await form.getByRole("combobox").selectOption("silver");
    await expectNoAxeViolations(page);
    await form.getByRole("button", { name: "Import as this" }).click();
    await expect(values.getByText("Imports as Silver")).toBeVisible();
    await expect(page.getByText("3 vendors will be created", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: /value left empty/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Import 3 vendors" }).click();
    await expect(page.getByRole("button", { name: "Undo import" })).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});
