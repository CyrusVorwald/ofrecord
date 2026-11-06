import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, openPalette } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp } from "./support/projects.ts";

// Starting a process and finding it again (wave 7 p2-authoring: AU-12, AU-5, authoring A1 to A11),
// each test in a project of its own, so nothing another worker reads changes.

// The authoring pages are walked on the desktop.

test(
  "from scratch a process takes a name, makes its own object and intake form, and opens on its first step",
  { tag: "@desktop" },
  async ({ page, signedIn }, testInfo) => {
    test.slow();
    const admin = await signedIn("admin");
    const name = `Equipment loan ${marker()}`;
    const project = await api(admin.ctx).post<{ id: string; slug: string }>("/api/v1/projects", {
      name: `Start ${marker()}`,
    });
    try {
      await page.goto(`/settings/projects/${project.slug}`);
      const processes = page.getByRole("region", { name: "Processes" });
      await expect(processes.getByText(/^No processes yet\./)).toBeVisible();
      const presses = await expectPresses(
        page,
        async () => {
          await processes.getByRole("button", { name: "New process" }).click();
          const dialog = page.getByRole("dialog", { name: "New process" });
          await expect(dialog.getByRole("textbox", { name: "Name" })).toBeFocused();
          await page.keyboard.type(name);
          await page.keyboard.press("Enter");
          // The editor, the intake taken in and one step to name, its name focused (A6).
          await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused({
            timeout: 15_000,
          });
        },
        3,
      );
      testInfo.annotations.push({
        type: "presses",
        description: `${presses.pointer} pointer, ${presses.keys} keys`,
      });
      await expect(page).toHaveURL(/\/processes\/equipment-loan-e2e[0-9a-f]+\/edit$/);
      await expect(
        page.getByRole("button", { name: /^Intake: Starts from .+ form\.$/ }),
      ).toBeVisible();
      await expect(
        page.getByText("Publishing makes version 1. New cases use it at once."),
      ).toBeVisible();
      await expectNoAxeViolations(page);
    } finally {
      await cleanUp(admin.ctx, undefined, project.slug);
    }
  },
);

test("a template is read before it is enabled, and enabling opens its process", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  test.slow();
  const admin = await signedIn("admin");
  const project = await api(admin.ctx).post<{ id: string; slug: string }>("/api/v1/projects", {
    name: `Template ${marker()}`,
  });
  try {
    await page.goto(`/settings/projects/${project.slug}`);
    await page.getByRole("button", { name: "New process" }).click();
    const dialog = page.getByRole("dialog", { name: "New process" });
    await dialog.getByRole("tab", { name: "From a template" }).click();
    const purchase = dialog.getByRole("listitem").filter({
      has: page.getByRole("heading", { name: "Purchase request", level: 3 }),
    });
    await purchase.getByRole("button", { name: "What it does" }).click();
    await expect(
      purchase.getByRole("list", { name: "The steps of Purchase request" }).getByRole("listitem"),
    ).not.toHaveCount(0);
    await expectNoAxeViolations(page);
    await purchase.getByRole("button", { name: "Enable" }).click();
    await expect(page).toHaveURL(`/projects/${project.slug}/processes/purchase-request`, {
      timeout: 20_000,
    });
    await expect(page.getByRole("heading", { name: "Purchase request", level: 1 })).toBeFocused();
    await expect(page.getByText(/^Version 1 is in use for new cases/)).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});

test(
  "the palette edits a process by name, and a project's processes address opens its settings",
  { tag: "@desktop" },
  async ({ page, signedIn }, testInfo) => {
    test.slow();
    const admin = await signedIn("admin");
    const calls = api(admin.ctx);
    const project = await calls.post<{ id: string; slug: string }>("/api/v1/projects", {
      name: `Palette ${marker()}`,
    });
    const name = `Loan ${marker()}`;
    const process = await calls.post<{ slug: string }>(`/api/v1/projects/${project.id}/processes`, {
      name,
      slug: name.toLowerCase().replaceAll(" ", "-"),
    });
    try {
      await page.goto("/inbox");
      const presses = await expectPresses(
        page,
        async () => {
          await openPalette(page);
          await page.keyboard.type(name);
          await expect(
            page.getByRole("option", { name: new RegExp(`^Edit ${name}`) }),
          ).toBeVisible();
          await page.keyboard.press("Enter");
          await expect(page).toHaveURL(`/projects/${project.slug}/processes/${process.slug}/edit`);
        },
        2,
      );
      testInfo.annotations.push({
        type: "presses",
        description: `${presses.pointer} pointer, ${presses.keys} keys`,
      });
      await page.goto(`/projects/${project.slug}/processes`);
      await expect(page).toHaveURL(`/settings/projects/${project.slug}#processes`);
      await expect(page.getByRole("region", { name: "Processes" })).toBeInViewport();
    } finally {
      await cleanUp(admin.ctx, undefined, project.slug);
    }
  },
);
