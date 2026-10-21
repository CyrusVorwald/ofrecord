import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { openSidebar, phone } from "./support/page.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";

/**
 * Wave 7, SA-1 and SET-X1: on Members, j then Enter twice revokes nothing, since Enter opens the
 * row's menu and never a control in the row; Shift with F10 opens the current row's menu too.
 */
test("Enter on a member opens its menu and never revokes", async ({ page, signedIn }) => {
  test.skip(phone(page), "A phone has no keys to press.");
  await signedIn("admin");
  // Other tests grant and revoke at once, so what this page sends is what is counted.
  const revokes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/role-grants")) revokes.push(r.url());
  });
  await page.goto("/settings/members");
  const lines = page.locator('li[id^="member-"] > :first-child');
  await lines.first().focus();
  await page.keyboard.press("j");
  await expect(lines.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(500);
  expect(revokes).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await lines.nth(1).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Grant a role" })).toBeVisible();
  await page.keyboard.press("Escape");
});

/**
 * Wave 7, SA-6: a member plans a delegation ahead, which waits; one in force today makes them away,
 * said under their name and in their menu, and End now revokes it, with Undo.
 */
test("a delegation planned ahead waits, and one in force today sets the reader away", async ({
  page,
  person,
  signedIn,
}) => {
  const run = marker();
  const admin = await person("admin");
  const projectName = `Away ${run}`;
  const project = await projectWithTemplate(admin.ctx, projectName);
  let ahead: string | undefined;
  try {
    await grantRole(admin.ctx, "requester@example.com", "Approver", project.id);
    await grantRole(admin.ctx, "reviewer@example.com", "Finance", project.id);
    await signedIn("requester");
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

    const delegate = async (starts: string | undefined, until: string) => {
      await page.goto("/settings/delegations");
      await page.getByRole("button", { name: "Delegate", expanded: false }).click();
      const form = page.getByRole("form", { name: "Delegate decisions" });
      const projects = form.getByRole("combobox", { name: "Project" });
      if (await projects.count()) await projects.selectOption({ label: projectName });
      await form.getByRole("combobox", { name: "To" }).selectOption({ label: "Rowan Reviewer" });
      await form.getByRole("checkbox", { name: "Approvals" }).check();
      if (starts) await form.getByLabel("Starting").fill(starts);
      await form.getByLabel("Until").fill(until);
      await form.getByRole("textbox", { name: "Reason (optional)" }).fill("Leave");
      const [answer] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith("/delegations") && r.request().method() === "POST",
        ),
        form.getByRole("button", { name: "Delegate" }).click(),
      ]);
      expect(answer.status()).toBe(201);
      return ((await answer.json()) as { id: string }).id;
    };

    ahead = await delegate(day(2), day(9));
    await expect(page.locator(`#delegation-${ahead}-row`)).toContainText(
      /^You delegated approvals to Rowan Reviewer from \d{1,2} \w+ \d{4} until/,
    );

    await delegate(undefined, day(5));
    await openSidebar(page);
    const menu = page.getByRole("button", { name: /Riley Requester/ });
    await expect(menu).toContainText("Away until");
    await menu.click();
    await expect(page.getByText(/Away until .*\. Rowan Reviewer decides for you\./)).toBeVisible();
    await page.getByRole("menuitem", { name: "End now" }).click();
    await expect(page.getByText("You are back. Your delegations ended.")).toBeVisible();
    await expect(menu).not.toContainText("Away until");
  } finally {
    // The one planned ahead would start in a later run's days; it ends with the test.
    if (ahead)
      await api(admin.ctx).post(`/api/v1/projects/${project.id}/delegations/${ahead}/revoke`, {});
    await cleanUp(admin.ctx, undefined, project.slug);
  }
});
