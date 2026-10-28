import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe, phone } from "./support/page.ts";
import { grantRole, projectId } from "./support/projects.ts";
import { projectWithTwoCases } from "./support/purchase.ts";

// Exporting is a permission of its own (owner, 27 October; records-lists part 2): an administrator
// takes it from a role in Settings › Roles, a box that waits for the server, and a person whose
// role lost it is offered no Export CSV, and is refused by the API in a sentence. A role no other
// test grants (Program officer), in a project of the test's own, so nothing another worker reads moves.

const ROLE = "Program officer";

type Role = { id: string; name: string; permissions: string[] };

test("an administrator takes export from a role, and its holder is offered no Export CSV", async ({
  page,
  signedIn,
  person,
}) => {
  test.skip(phone(page), "Settings › Roles is checked at the desktop; the menus are the same.");
  const admin = await signedIn("admin");
  const run = marker();
  const { slug, removeAll } = await projectWithTwoCases(admin.ctx, "Export rights", run);
  const calls = api(admin.ctx);
  const roles = await calls.get<{ items: Role[] }>("/api/v1/roles?limit=200");
  const role = roles.items.find((r) => r.name === ROLE) as Role;
  try {
    await grantRole(
      admin.ctx,
      "reviewer@example.com",
      ROLE,
      (await projectId(admin.ctx, slug)) as string,
    );

    await page.goto("/settings/roles");
    await page.getByText(ROLE, { exact: true }).click();
    const box = page.getByRole("checkbox", { name: /Export lists as CSV/ });
    await expect(box).toBeChecked();
    await box.click();
    // Not painted before the answer, then as the server answered it (FB-2).
    await expect(box).not.toBeChecked();
    await expect(box).toHaveAccessibleDescription(/Cases, records, and insights/);
    expect(await axe(page)).toEqual([]);

    const reviewer = await person("reviewer");
    await page.context().clearCookies();
    await page.context().addCookies((await reviewer.ctx.storageState()).cookies);
    await page.goto(`/projects/${slug}/cases?view=all`);
    await expect(page.getByRole("link").filter({ hasText: /^Case 2\D/ })).toBeVisible();
    await page.getByRole("button", { name: "Case list actions" }).click();
    await expect(page.getByRole("menuitem", { name: "See this list as of a date…" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Export CSV" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    // The selection bar offers none either.
    await page.getByRole("checkbox", { name: /^Select Case 1$/ }).click();
    const bar = page.getByRole("region", { name: "Selected rows" });
    await expect(bar).toBeVisible();
    await expect(bar.getByRole("button", { name: "Export CSV" })).toHaveCount(0);
    // The API says why.
    const project = (await projectId(admin.ctx, slug)) as string;
    const refused = await reviewer.ctx.post(`/api/v1/projects/${project}/case-export`, {
      data: {},
    });
    expect(refused.status()).toBe(403);
    expect((await refused.json()).error.message).toBe(
      "Your role does not let you export this list. Ask an administrator.",
    );
  } finally {
    await calls.patch(`/api/v1/roles/${role.id}`, { permissions: { "project.export": true } });
    await removeAll();
  }
});
