import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";

type Rules = { rules: { rule_id: string; name: string }[] };

/**
 * An administrator makes a permission rule where the rules are read (ADR 0013, section 9; the
 * Permissions page in docs/client-architecture.md): Add rule with an operation found by typing, the
 * example following it; the rule reads as a sentence; the check names it by its name; then Remove.
 * The rule refuses Delete view through API clients, which no other run calls.
 */
test("an administrator adds a permission rule, checks an operation against it, and removes it", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const name = `No API client deletes views ${marker()}`;
  try {
    await page.goto("/settings/permissions");
    await expect(page.getByRole("heading", { name: "Permissions", level: 1 })).toBeAttached();
    await page.getByRole("button", { name: "Add rule" }).first().click();
    const form = page.getByRole("form", { name: "Add a rule" });
    await form.getByRole("textbox", { name: "Name" }).fill(name);
    await form.getByRole("combobox", { name: "Where" }).selectOption("organization");
    await form.getByRole("combobox", { name: "Operations" }).fill("delete vi");
    await page.getByRole("option", { name: "Delete view" }).click();
    await form.getByRole("combobox", { name: /^Through, or any client/ }).fill("any api");
    await page.getByRole("option", { name: "Any API client" }).click();
    await expect(form.getByRole("combobox", { name: "Example 1" })).toHaveValue("delete-view");
    await expect(form.getByRole("combobox", { name: "Should" })).toHaveValue("deny");
    await form.getByRole("button", { name: "Add rule" }).click();

    const rules = page.getByRole("list", { name: "Rules" });
    await expect(
      rules.getByText("Refuses Delete view through any API client · Organization"),
    ).toBeVisible();

    const check = page.getByRole("region", { name: "Check an operation" });
    await check.getByRole("combobox", { name: "Operation" }).fill("delete vi");
    await page.getByRole("option", { name: "Delete view" }).click();
    await check.getByRole("combobox", { name: "Through" }).selectOption("api");
    await expect(check.getByRole("status")).toHaveText(
      `Delete view is refused, under the rule ${name}.`,
    );
    await axe(page);

    await rules.getByRole("button", { name: `Actions for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await rules.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(rules.getByText(name)).toHaveCount(0);
  } finally {
    const calls = api(admin.ctx);
    const left = (await calls.get<Rules>("/api/v1/permission-rules")).rules.find(
      (r) => r.name === name,
    );
    if (left) await calls.post(`/api/v1/permission-rules/${left.rule_id}/remove`);
  }
});

/** On a phone, every settings tab is on screen: the tabs wrap rather than run off its edge. */
test("the settings tabs fit a phone's width", async ({ page, signedIn }) => {
  test.skip(test.info().project.name !== "phone", "A phone's width only.");
  await signedIn("admin");
  await page.goto("/settings/permissions");
  const tabs = page.getByRole("navigation", { name: "Settings" }).getByRole("link");
  const width = page.viewportSize()?.width ?? 390;
  for (const tab of await tabs.all()) {
    const box = await tab.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= width).toBe(true);
  }
});
