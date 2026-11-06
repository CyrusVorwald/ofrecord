import { api } from "./support/api.ts";
import { test as base, expect, marker } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone, typeInCombobox } from "./support/page.ts";

type Rules = { rules: { rule_id: string; name: string }[] };

/**
 * A run's own place for its rule: a project of its own, so a run on another project or worker, or
 * one an earlier run left behind, never decides the check this run reads. Its rule and project are
 * removed afterwards, even when the run fails or runs out of time.
 */
const test = base.extend<{ own: { name: string; project: string } }>({
  own: async ({ person }, use) => {
    const admin = await person("admin");
    const calls = api(admin.ctx);
    const run = marker();
    const project = `Permissions ${run}`;
    const { id } = await calls.post<{ id: string }>("/api/v1/projects", { name: project });
    const name = `No API client deletes views ${run}`;
    await use({ name, project });
    const left = (await calls.get<Rules>("/api/v1/permission-rules")).rules.filter(
      (r) => r.name === name,
    );
    for (const r of left) await calls.post(`/api/v1/permission-rules/${r.rule_id}/remove`);
    await calls.post(`/api/v1/projects/${id}/archive`).catch(() => {});
  },
});

/**
 * An administrator makes a permission rule where the rules are read (ADR 0013, section 9; the
 * Permissions page in docs/client-architecture.md): Add rule with an operation found by typing, the
 * example following it; the rule reads as a sentence; the check names it by its name; then Remove.
 * The rule refuses Delete view through API clients in the run's own project alone.
 */
test("an administrator adds a permission rule, checks an operation against it, and removes it", async ({
  page,
  signedIn,
  own,
}) => {
  const { name, project } = own;
  await signedIn("admin");
  await page.goto("/settings/permissions");
  await expect(page.getByRole("heading", { name: "Permissions", level: 1 })).toBeAttached();
  await page.getByRole("button", { name: "Add rule" }).first().click();
  const form = page.getByRole("form", { name: "Add a rule" });
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await form.getByRole("combobox", { name: "Where" }).selectOption({ label: project });
  await typeInCombobox(form.getByRole("combobox", { name: "Operations" }), "delete vi");
  await page.getByRole("option", { name: "Delete view" }).click();
  // A list that takes several stays open on a phone's sheet until it is closed.
  if (phone(page)) await page.keyboard.press("Escape");
  await typeInCombobox(form.getByRole("combobox", { name: /^Through, or any client/ }), "any api");
  // The open list's option, as the first list's sheet may still be closing on a phone.
  await page
    .getByRole("option", { name: "Any API client" })
    .filter({ visible: true })
    .last()
    .click();
  if (phone(page)) await page.keyboard.press("Escape");
  await expect(form.getByRole("combobox", { name: "Example 1" })).toHaveValue("delete-view");
  await expect(form.getByRole("combobox", { name: "Should" })).toHaveValue("deny");
  await form.getByRole("button", { name: "Add rule" }).click();

  const rules = page.getByRole("list", { name: "Rules" });
  const ours = rules.getByRole("listitem").filter({ hasText: name });
  await expect(
    ours.getByText(`Refuses Delete view through any API client · ${project}`),
  ).toBeVisible();

  const check = page.getByRole("region", { name: "Check an operation" });
  // Other runs' rules and projects arrive as events and draw the page again, which can close the
  // list of operations under the pointer; typing again opens it again.
  await expect(async () => {
    await typeInCombobox(check.getByRole("combobox", { name: "Operation" }), "delete vi");
    await page.getByRole("option", { name: "Delete view" }).click({ timeout: 3_000 });
  }).toPass();
  await check.getByRole("combobox", { name: "Through" }).selectOption("api");
  await check.getByRole("combobox", { name: "Project" }).selectOption({ label: project });
  await expect(check.getByRole("status")).toHaveText(
    `Delete view is refused, under the rule ${name}.`,
  );
  await expectNoAxeViolations(page);

  await rules.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: "Remove" }).click();
  const asked = page.getByRole("alertdialog");
  await asked.getByRole("button", { name: "Remove rule" }).click();
  // The list behind the question is hidden from the page while it is open, so it closes first.
  await expect(asked).toHaveCount(0);
  // The list goes with its last rule, as on a fresh run's seed, which holds no other.
  await expect(page.getByText(name)).toHaveCount(0);
});

/**
 * On a phone, `/settings` lists every section the reader sees, each within the screen's width, as
 * Linear's mobile settings open on their index (SET-X2).
 */
test("a phone opens the settings on a list of every section", async ({ page, signedIn }) => {
  test.skip(test.info().project.name !== "phone", "A phone's width only.");
  await signedIn("admin");
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  const width = page.viewportSize()?.width ?? 390;
  const rows = page.getByRole("list", { name: "Organization" }).getByRole("link");
  await expect(rows.first()).toBeVisible();
  for (const row of [
    ...(await rows.all()),
    ...(await page.getByRole("list", { name: "Your account" }).getByRole("link").all()),
  ]) {
    const box = await row.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width && box.height >= 44).toBe(true);
  }
  await page.getByRole("link", { name: /^Delegations/ }).click();
  await expect(page).toHaveURL(/\/settings\/delegations$/);
});
