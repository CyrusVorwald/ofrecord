import type { Page } from "@playwright/test";
import type { api } from "./support/api.ts";
import { measureCls } from "./support/cls.ts";
import { expect, test } from "./support/fixtures.ts";
import { vendorProject } from "./support/imports.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp } from "./support/projects.ts";
import { expectStill } from "./support/stability.ts";

// Records-lists part 4 (walkthrough task 6, S5): a spreadsheet whose headers are not spelled as the
// attributes maps by itself, a row whose name a vendor already has is skipped by default, a bad
// email is skipped with the server's sentence, and the import is undone later from the Import page.

/** A project of the test's own with a Vendor object shaped as a Party, and one vendor already there. */
async function vendors(
  signedIn: (username: string) => Promise<{ ctx: Parameters<typeof api>[0] }>,
) {
  const attributes = [
    { name: "Name", slug: "name", type: "text", is_required: true },
    {
      name: "Kind",
      slug: "kind",
      type: "select",
      config: { options: [{ id: "organization", label: "Organization" }] },
    },
    { name: "Email", slug: "email", type: "email", is_multi_value: true },
    { name: "Phone", slug: "phone", type: "phone", is_multi_value: true },
    { name: "Address", slug: "address", type: "location" },
  ];
  const { admin, project, run, vendorId, calls } = await vendorProject(
    signedIn,
    "Matching",
    attributes,
  );
  await calls.post("/api/v1/records", {
    object_id: vendorId,
    values: { name: `Brindle Creek ${run}`, address: { line1: "12 Mill Road" } },
  });
  const file = {
    name: "vendors.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      [
        "Organization name,Type,E-mail,Phone number,City",
        `Juniper Ridge ${run},Organization,info@juniper.example.org,+1 202 555 0143,Arlington`,
        `Bad Mail ${run},Organization,not-an-email,202 555 0144,Reston`,
        `Brindle Creek ${run},Organization,hello@brindle.example.org,202-555-0145,Fairfax`,
      ].join("\n"),
    ),
  };
  return { admin, project, run, file };
}

/** The file uploaded on the Import page, its draft's page open. */
async function draftOf(
  page: Page,
  projectSlug: string,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  await page.goto(`/projects/${projectSlug}/objects/vendor/import`);
  await page.getByLabel("CSV file", { exact: true }).setInputFiles(file);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(file.name);
}

test("a spreadsheet maps by itself, skips a duplicate and a bad email, imports in four presses, and is undone later in two", async ({
  page,
  signedIn,
}) => {
  const { admin, project, run, file } = await vendors(signedIn);
  try {
    await page.goto(`/projects/${project.slug}/objects/vendor`);
    await expect(page.getByText(`Brindle Creek ${run}`)).toBeVisible();
    // Import, the file chooser (2), and Import 1 vendor: the walkthrough's target is 5.
    await expectPresses(
      page,
      async () => {
        await page.getByRole("link", { name: "Import vendors" }).click();
        const chooser = page.waitForEvent("filechooser");
        await page.getByRole("button", { name: "Choose a CSV file" }).click();
        await (await chooser).setFiles(file);
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("vendors.csv");
        for (const [header, key] of [
          ["Organization name", "name"],
          ["Type", "kind"],
          ["E-mail", "email"],
          ["Phone number", "phone"],
          ["City", "address.city"],
        ] as const) {
          await expect(page.getByRole("combobox", { name: `Attribute for ${header}` })).toHaveValue(
            key,
          );
        }
        await expect(page.getByText("Matched by name: 5 of 5 columns.")).toBeVisible();
        // No sideways scroll, measured against the width set: a phone's layout viewport widens to
        // fit content, so innerWidth alone would hide it.
        const width = page.viewportSize()?.width ?? 0;
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await expect(
          page.getByText("1 vendor will be created · 2 will be skipped", { exact: true }),
        ).toBeVisible();
        const duplicates = page.getByRole("group", {
          name: `1 row matches a vendor already here by name: Brindle Creek ${run}.`,
        });
        await expect(duplicates.getByRole("radio", { name: "Skip it" })).toBeChecked();
        await expect(page.getByText(/Email must be an email address/).first()).toBeVisible();
        await expectNoAxeViolations(page);
        await page.getByRole("button", { name: "Import 1 vendor" }).click();
        await expect(page.getByText(/confirmed it/)).toBeVisible();
      },
      5,
    );

    // Leave; the Import page lists the import with its Undo.
    await page.goto(`/projects/${project.slug}/objects/vendor`);
    await expect(page.getByText(`Juniper Ridge ${run}`)).toBeVisible();
    await expectPresses(
      page,
      async () => {
        await page.getByRole("link", { name: "Import vendors" }).click();
        const past = page.getByRole("region", { name: "Past imports" });
        await expect(past.getByText(/^1 created · 2 skipped · 3 rows · /)).toBeVisible();
        await expectNoAxeViolations(page);
        await past.getByRole("button", { name: "Undo import" }).click();
        await expect(past.getByText(/^Undone: 1 created taken back · 3 rows · /)).toBeVisible();
      },
      2,
    );
    await page.goto(`/projects/${project.slug}/objects/vendor/imports`);
    await expect(
      page.getByRole("navigation", { name: "Vendors" }).getByRole("link", { name: "Imports" }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(/^Undone: /)).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("each mapping change plans again with no second press, a duplicate may update its vendor, and the controls move nothing", async ({
  page,
  signedIn,
}) => {
  const { admin, project, run, file } = await vendors(signedIn);
  try {
    await draftOf(page, project.slug, file);
    const email = page.getByRole("combobox", { name: "Attribute for E-mail" });
    for (const act of ["hover", "focus"] as const) await expectStill(page, email, act);
    const importButton = page.getByRole("button", { name: "Import 1 vendor" });
    for (const act of ["hover", "focus"] as const) await expectStill(page, importButton, act);

    // Dropping the email column: the bad row imports, with no Update preview to press.
    await email.selectOption("");
    await expect(
      page.getByText("2 vendors will be created · 1 will be skipped", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Update preview" })).toHaveCount(0);

    // The duplicate updates the vendor it names, laying the city over its address.
    await page.getByRole("radio", { name: "Update the vendor" }).check();
    await expect(
      page.getByText("2 vendors will be created · 1 will be updated", { exact: true }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole("button", { name: "Import 3 vendors" }).click();
    await expect(page.getByText(/confirmed it/)).toBeVisible();
    await page.goto(`/projects/${project.slug}/objects/vendor`);
    await page
      .getByRole("link", { name: `Brindle Creek ${run}` })
      .first()
      .click();
    await expect(page.getByText("12 Mill Road, Fairfax")).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("the Import page with its past imports, and an import's page, load within the layout shift budget", async ({
  page,
  signedIn,
}) => {
  const { admin, project, file } = await vendors(signedIn);
  try {
    const upload = await measureCls(page, () =>
      page.goto(`/projects/${project.slug}/objects/vendor/import`).then(() => undefined),
    );
    expect(upload).toBeLessThanOrEqual(0.02);
    await page.getByLabel("CSV file", { exact: true }).setInputFiles(file);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("vendors.csv");
    const job = page.url();
    const planned = await measureCls(page, () => page.goto(job).then(() => undefined));
    expect(planned).toBeLessThanOrEqual(0.02);
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("a draft left at its mapping is discarded from Past imports in one press and brought back from the toast in one", async ({
  page,
  signedIn,
}) => {
  const { admin, project, file } = await vendors(signedIn);
  try {
    await draftOf(page, project.slug, file);
    await page.goto(`/projects/${project.slug}/objects/vendor/import`);
    const past = page.getByRole("region", { name: "Past imports" });
    await expect(past.getByText(/^Not imported · 3 rows · /)).toBeVisible();
    await expectPresses(
      page,
      async () => {
        await past.getByRole("button", { name: "Discard vendors.csv" }).click();
        await expect(past.getByRole("link", { name: "vendors.csv" })).toHaveCount(0);
        const toast = page
          .getByRole("region", { name: "Notifications" })
          .getByRole("dialog", { name: "Discarded vendors.csv" });
        await toast.getByRole("button", { name: "Undo" }).click();
        await expect(past.getByRole("link", { name: "vendors.csv" })).toBeVisible();
      },
      2,
    );
    await expectNoAxeViolations(page);
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test("an import of more than 2,000 values is applied in the background, followed in a toast to its result, and told in the Inbox", async ({
  page,
  signedIn,
}) => {
  const { admin, project, run } = await vendors(signedIn);
  try {
    const names = Array.from({ length: 2010 }, (_, i) => `Bulk ${run} ${i + 1}`);
    await draftOf(page, project.slug, {
      name: "bulk.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(["Organization name", ...names].join("\n")),
    });
    await page.getByRole("button", { name: "Import 2,010 vendors" }).click();
    const toasts = page.getByRole("region", { name: "Notifications" });
    await expect(toasts.getByText("Importing 2,010 vendors…")).toBeVisible();
    await expect(page.getByText("Importing 2,010 vendors", { exact: true })).toBeVisible();
    await expectNoAxeViolations(page);
    await expect(toasts.getByText("Imported 2,010 vendors")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText(/confirmed it/)).toBeVisible({ timeout: 10_000 });
    // Its Undo is as large, so it is made in the background too, followed in a toast to its end
    // (final review C10).
    await page.getByRole("button", { name: "Undo import" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Undo import" }).click();
    await expect(toasts.getByText("Undoing the import…")).toBeVisible();
    await expect(page.getByText("Undoing it. Your Inbox says when it is done.")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("import-undoing.png") });
    await expect(toasts.getByText("Undone the import")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("Undone", { exact: true })).toBeVisible({ timeout: 10_000 });
    await page.screenshot({ path: test.info().outputPath("import-undone.png") });
    await page.goto("/inbox");
    await expect(
      page.getByText(/Your import of bulk\.csv is done: 2,010 created/).first(),
    ).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});
