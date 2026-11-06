import type { Locator, Page } from "@playwright/test";
import type { Page as Listed } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { openCard, opened } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { expectStill } from "./support/stability.ts";

/** Types into `field` and asserts each of `held` keeps its place while the check runs and after. */
async function expectHeldThroughEdit(page: Page, field: Locator, held: Locator[]) {
  // Where each sits in the document, so a scroll of the page is not taken for a move.
  const boxes = async () =>
    Promise.all(
      held.map((l) =>
        l.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return { x: r.x + window.scrollX, y: r.y + window.scrollY, w: r.width, h: r.height };
        }),
      ),
    );
  const before = await boxes();
  // The caret to the end without the End key, which on macOS scrolls the page instead.
  await field.evaluate((el: HTMLInputElement) => {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  });
  await page.keyboard.type(" x");
  for (const wait of [100, 300, 700, 1500]) {
    await page.waitForTimeout(wait);
    expect(await boxes()).toEqual(before);
  }
}

// The editor's frame and what each version records (wave 7 p2-authoring: AU-7, AU-10, AU-13,
// AUT-X4, authoring A20), in a project of the test's own.

test("the editor keeps intake first and settings last, says what changes beside the open card without moving it, and publishes with why", async ({
  page,
  signedIn,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The editor is walked on the desktop.");
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Frame ${marker()}`);
  try {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    const intake = page.getByRole("button", { name: /^Intake: Starts from / });
    await expect(intake).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: /^Process settings: Reminders: the organization's default/,
      }),
    ).toBeVisible();
    // Nothing moves when the cards are hovered or focused (ST-1).
    await expectStill(page, intake, "hover");
    await expectStill(page, intake, "focus");

    // An open card does not move as What changes appears beside it (A20).
    await openCard(page, "Budget review");
    const name = opened(page, "Budget review").getByRole("textbox", { name: "Name" });
    await expect(name).toBeFocused();
    const before = await name.boundingBox();
    await name.fill("Budget check");
    const changes = page.getByRole("region", { name: "What changes" });
    await expect(changes).toContainText("Budget review renamed to Budget check.");
    const after = await opened(page, "Budget check")
      .getByRole("textbox", { name: "Name" })
      .boundingBox();
    expect(after?.y).toBe(before?.y);
    // Each later edit is checked again; the rail's report and the header's Discard hold still
    // through the check, as its answer is kept, muted, while the next is read (review S3).
    await expectHeldThroughEdit(
      page,
      opened(page, "Budget check").getByRole("textbox", { name: "Name" }),
      [
        page.getByRole("heading", { name: "Verification report" }),
        page.getByRole("button", { name: "Discard changes" }),
      ],
    );

    await page
      .getByRole("textbox", { name: "Why this version (optional)" })
      .fill("Finance asked for the new name.");
    const publish = page.getByRole("button", { name: "Publish version 2" });
    await expect(publish).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await expectNoAxeViolations(page);
    await publish.click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
    await page.goto(`/projects/${slug}/processes/purchase-request/versions/2`);
    const version = page.getByRole("region", { name: "Version 2" });
    await expect(version.getByRole("term").first()).toHaveText("Why");
    await expect(version.getByText("Finance asked for the new name.")).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("on a phone the report's count sits beside Publish and takes the reader to the report", async ({
  page,
  signedIn,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "The count is the phone's way to the report.");
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Count ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    // A change, so the report is checked again; the template's warnings stay (fallbacks unnamed).
    await page.getByRole("textbox", { name: "Description" }).fill("A reason to check.");
    const count = page.getByRole("button", { name: /go to the verification report$/ });
    await expect(count).toBeVisible({ timeout: 15_000 });
    // The count stays, and Discard with it, while the next check is read (review S3).
    await expectHeldThroughEdit(page, page.getByRole("textbox", { name: "Description" }), [
      count,
      page.getByRole("button", { name: "Discard changes" }),
    ]);
    await count.click();
    await expect(page.getByRole("heading", { name: "Verification report" })).toBeFocused();
    await expect(page.getByRole("heading", { name: "Verification report" })).toBeInViewport();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("a form's version says what it changed and why, compares with another, and names the process that uses it", async ({
  page,
  signedIn,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The form's pages are walked on the desktop.");
  test.slow();
  const admin = await signedIn("admin");
  const { id: project, slug } = await projectWithTemplate(admin.ctx, `Form versions ${marker()}`);
  const calls = api(admin.ctx);
  try {
    const form = (
      await calls.get<Listed<{ id: string; slug: string; project_id: string | null }>>(
        `/api/v1/forms?project_id=${project}`,
      )
    ).items.find((f) => f.slug === "purchase-request" && f.project_id === project);
    const { current_version } = await calls.get<{
      current_version: { schema: { fields: { slug: string; required?: boolean }[] } };
    }>(`/api/v1/forms/${form?.id}`);

    // The editor's rail says what publishing changes as the draft changes (AU-10).
    await page.goto(`/projects/${slug}/forms/purchase-request/edit`);
    await page.getByRole("list", { name: "Fields" }).getByRole("button").last().click();
    await page.getByRole("checkbox", { name: "Required", exact: true }).click();
    await expect(page.getByRole("region", { name: "What changes" })).toContainText(
      /Reason for the purchase is (now|no longer) required\./,
      { timeout: 15_000 },
    );
    await page.getByRole("button", { name: "Discard changes" }).click();
    await page.getByRole("button", { name: "Discard changes" }).last().click();

    await calls.post(`/api/v1/forms/${form?.id}/versions`, {
      schema: {
        ...current_version.schema,
        fields: [...current_version.schema.fields, { slug: "notes", label: "Notes", type: "text" }],
      },
      reason: "Ask for notes.",
    });
    await page.goto(`/projects/${slug}/forms/purchase-request`);
    await expect(
      // The Used by line's link, not the breadcrumb's current page.
      page.locator("a", { hasText: /^Purchase request$/ }),
    ).toHaveAttribute("href", `/projects/${slug}/processes/purchase-request`);
    await page.goto(`/projects/${slug}/forms/purchase-request/versions/2`);
    await expect(page.getByRole("region", { name: "What changed" })).toContainText(
      "Notes added, text.",
    );
    await expect(page.getByText("Ask for notes.")).toBeVisible();
    const compare = page.getByRole("region", { name: "Compare" });
    await expect(compare.getByText("From version 1 to version 2")).toBeVisible();
    await expect(compare).toContainText("Notes added, text.");
    await expectNoAxeViolations(page);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
