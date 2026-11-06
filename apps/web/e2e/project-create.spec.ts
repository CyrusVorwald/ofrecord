import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";

/**
 * The admin walkthrough's project dialog (wave 7, slice D, 5.1 and 5.2): New project picks what it
 * starts from, and the project is made with its process in one act, landing on its cases: 3 presses
 * and the name (New project, the template, Create project).
 */
test("a project made from a template lands on its cases in 3 presses", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const name = `Housing grants ${marker()}`;
  let projectId: string | undefined;
  try {
    await page.goto("/settings/projects");
    await expectPresses(
      page,
      async () => {
        await page.getByRole("button", { name: "New project" }).click();
        const dialog = page.getByRole("dialog", { name: "New project" });
        await dialog.getByRole("textbox", { name: "Name" }).fill(name);
        // Blank is the default; the address follows the name under More.
        await expect(dialog.getByRole("radio", { name: /^Blank/ })).toBeChecked();
        await dialog.getByRole("radio", { name: /^Purchase request/ }).click();
        await expectNoAxeViolations(page);
        await dialog.getByRole("button", { name: "Create project" }).click();
        // The template installs after the project is made; under load that takes a while.
        await expect(page).toHaveURL(/\/projects\/housing-grants-[a-z0-9-]+\/cases$/, {
          timeout: 20_000,
        });
      },
      3,
    );
    const projects = await api(admin.ctx).get<{ items: { id: string; name: string }[] }>(
      "/api/v1/projects",
    );
    projectId = projects.items.find((p) => p.name === name)?.id;
    const processes = await api(admin.ctx).get<{ items: unknown[] }>(
      `/api/v1/projects/${projectId}/processes`,
    );
    expect(processes.items).toHaveLength(1);
  } finally {
    if (projectId) await api(admin.ctx).post(`/api/v1/projects/${projectId}/archive`);
  }
});
