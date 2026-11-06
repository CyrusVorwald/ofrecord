import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { grantRole, projectId } from "./support/projects.ts";
import { projectWithTwoCases } from "./support/purchase.ts";

// Exporting is a permission of its own (owner, 27 October; records-lists part 2): an administrator
// takes it from a role in Settings › Roles, a box that waits for the server, and a person whose
// role lost it is offered no Export CSV, and is refused by the API in a sentence. A role no other
// test grants (Program officer), in a project of the test's own, so nothing another worker reads moves.

const ROLE = "Program officer";

type Role = { id: string; name: string; permissions: string[] };

test("an administrator takes export from a role, and its holder is offered no Export CSV", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // Settings › Roles is checked at the desktop; the menus are the same.
  const admin = await signedIn("admin");
  const run = marker();
  const { slug, removeAll } = await projectWithTwoCases(admin.ctx, "Export rights", run);
  const calls = api(admin.ctx);
  const own = (await projectId(admin.ctx, slug)) as string;
  // The role comes with the Subaward monitoring template, which a database seeded without the
  // demo has only once some project enables it: this project does.
  await calls.post(`/api/v1/projects/${own}/enable-template`, { template: "subaward-monitoring" });
  const roles = await calls.get<{ items: Role[] }>("/api/v1/roles?limit=200");
  const role = roles.items.find((r) => r.name === ROLE) as Role;
  try {
    await grantRole(admin.ctx, "reviewer@example.com", ROLE, own);

    await page.goto("/settings/roles");
    await page.getByText(ROLE, { exact: true }).click();
    const box = page.getByRole("checkbox", { name: /Export lists as CSV/ });
    await expect(box).toBeChecked();
    await box.click();
    // Not painted before the answer, then as the server answered it (FB-2).
    await expect(box).not.toBeChecked();
    await expect(box).toHaveAccessibleDescription(/audit packages of several cases/);
    await expectNoAxeViolations(page);

    // The page now as the reviewer, whose session cookie replaces the admin's.
    const reviewer = await signedIn("reviewer");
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
    await page.keyboard.press("Escape");
    // Nor do the records list's menu or Insights' menu (review N3).
    await page.goto(`/projects/${slug}/objects/purchase-request`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("button", { name: /list actions$/ })).toHaveCount(0);
    await page.goto(`/projects/${slug}/cases?view=all&insights=open`);
    const insights = page.getByRole("complementary", { name: "Insights" });
    await insights.getByRole("button", { name: "Insights options" }).click();
    await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Export CSV" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    // The API says why.
    const refused = await reviewer.ctx.post(`/api/v1/projects/${own}/case-export`, {
      data: {},
    });
    expect(refused.status()).toBe(403);
    // Refused for export in particular; the service's test pins its sentence.
    expect((await refused.json()).error).toMatchObject({
      code: "not_permitted",
      message: expect.stringContaining("export this list"),
    });
  } finally {
    await calls.patch(`/api/v1/roles/${role.id}`, { permissions: { "project.export": true } });
    await removeAll();
  }
});
