import type { Page } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { keptDraft } from "./support/drafts.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";

// A form's editor against the running app, in a project of the test's own, so the shared
// Purchasing form never gains a field under parallel workers.

test("an administrator adds a required field, moves it above the last, keeps the draft across a reload, and saves version 2, which the new case page asks and version 1 does not", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { id: project, slug } = await projectWithTemplate(admin.ctx, `Forms ${marker()}`);
  // The project's own purchase request form, whose kept draft the reload reads.
  const formIdOf = async () =>
    (
      await api(admin.ctx).get<Page<{ id: string; slug: string; project_id: string | null }>>(
        `/api/v1/forms?project_id=${project}`,
      )
    ).items.find((f) => f.slug === "purchase-request" && f.project_id === project)?.id;
  try {
    await page.goto(`/settings/projects/${slug}`);
    await page
      .getByRole("list", { name: "Forms" })
      .getByRole("link", { name: /^Purchase request/ })
      .click();
    await expect(page).toHaveURL(`/projects/${slug}/forms/purchase-request`);
    await expect(page.getByRole("heading", { level: 1, name: "Purchase request" })).toBeVisible();
    await page.getByRole("link", { name: "Edit" }).press("Enter");
    await expect(page).toHaveURL(`/projects/${slug}/forms/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeFocused();

    const cards = page.getByRole("list", { name: "Fields" });
    const card = (name: string) => cards.getByRole("button", { name: new RegExp(`^${name}`) });
    await page.getByRole("button", { name: "Add field" }).click();
    await page.getByRole("menuitem", { name: "Short answer" }).click();
    await expect(page.getByRole("textbox", { name: "Label" })).toBeFocused();
    await page.keyboard.type("Cost centre");
    await page.getByRole("checkbox", { name: "Required", exact: true }).check();
    const preview = page.getByRole("region", { name: "Preview" });
    await expect(preview.getByRole("textbox", { name: "Cost centre", exact: true })).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByRole("textbox", { name: "Label" }).press("Escape");
    await expect(card("Cost centre")).toBeFocused();
    await page.keyboard.press("Alt+ArrowUp");
    // The purchase request asks its Item first (intake-signup, OWN-4).
    await expect(cards.getByRole("button")).toHaveText([
      /^Item/,
      /^Amount/,
      /^Vendor/,
      /^Urgent/,
      /^Category/,
      /^Cost centre/,
      /^Reason for the purchase/,
    ]);
    await expect(card("Cost centre")).toBeFocused();

    // The draft is kept on the server for its writer (AU-11), so a cleared browser loses nothing.
    await expect(page.getByRole("button", { name: "Discard changes" })).toBeVisible();
    await expect
      .poll(async () => !!(await keptDraft(admin.ctx, `form_id=${await formIdOf()}`)), {
        timeout: 15_000,
      })
      .toBe(true);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(card("Cost centre")).toHaveText(
      "Cost centre · Short answer · Required · Only on this form",
    );
    await expect(cards.getByRole("button").nth(5)).toHaveText(/^Cost centre/);

    await page.getByRole("button", { name: "Publish version 2" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/forms/purchase-request`);
    await expect(page.getByRole("heading", { level: 1, name: "Purchase request" })).toBeFocused();
    await expect(page.getByRole("heading", { level: 2, name: "Version 2" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit" })).toBeVisible();
    await expectNoAxeViolations(page);

    await page.goto(`/projects/${slug}/cases/new`);
    await expect(page.getByRole("textbox", { name: "Cost centre", exact: true })).toBeVisible();

    await page.goto(`/projects/${slug}/forms/purchase-request/versions/1`);
    await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Preview" })).toBeVisible();
    // Its fields and preview lack it; only Compare with version 2 names it (AU-10).
    await expect(page.getByRole("list", { name: "Fields" }).getByText("Cost centre")).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("region", { name: "Preview" }).getByText("Cost centre"),
    ).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Compare" })).toContainText("Cost centre added");
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
