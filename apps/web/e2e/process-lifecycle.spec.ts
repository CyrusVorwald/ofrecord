import { api } from "./support/api.ts";
import { processIdOf } from "./support/drafts.ts";
import { closed, opened } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";
import { cleanUp, projectId, projectWithTemplate } from "./support/projects.ts";

// A process's lifecycle against the running app (wave 7, AU-1, AU-3, AU-4, AU-8): restore and
// compare versions, rename, archive with Undo, duplicate, who is asked, and Try it. Each test in a
// project of its own, so the shared Purchasing process never changes under parallel workers.

test.describe("a process's lifecycle", () => {
  test("an earlier version is compared with the current one and restored as a new version", async ({
    page,
    signedIn,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "The authoring pages are walked on the desktop.",
    );
    const admin = await signedIn("admin");
    const { slug } = await projectWithTemplate(admin.ctx, `Restore ${marker()}`);
    try {
      const project = await projectId(admin.ctx, slug);
      const processId = await processIdOf(admin.ctx, slug);
      const calls = api(admin.ctx);
      const [v1] = (
        await calls.get<{ items: { id: string; definition: Record<string, unknown> }[] }>(
          `/api/v1/projects/${project}/processes/${processId}/versions`,
        )
      ).items;
      await calls.post(`/api/v1/projects/${project}/processes/${processId}/versions`, {
        definition: { ...v1?.definition, description: "A second version." },
      });

      await page.goto(`/projects/${slug}/processes/purchase-request/versions/1`);
      const compare = page.getByRole("region", { name: "Compare" });
      await expect(compare.getByRole("combobox", { name: "Compare with" })).toHaveValue(/.+/);
      await expect(compare).toContainText("From version 1 to version 2");
      await expect(compare).toContainText("The description of the process changed.");
      expect(await axe(page)).toEqual([]);

      await page.getByRole("button", { name: "Edit from this version" }).click();
      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/edit`);
      await expect(page.getByText("Restored from version 1.")).toBeVisible();
      const save = page.getByRole("button", { name: "Save as version 3" });
      await expect(save).not.toHaveAttribute("aria-disabled", "true");
      await save.click();
      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
      await page
        .getByRole("navigation", { name: "Process" })
        .getByRole("link", { name: "Versions" })
        .click();
      await expect(page.getByRole("main")).toContainText("Restored from version 1.");
    } finally {
      await cleanUp(admin.ctx, undefined, slug);
    }
  });

  test("a process is renamed, archived and brought back with Undo, archived again and restored, and duplicated", async ({
    page,
    signedIn,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "The authoring pages are walked on the desktop.",
    );
    const admin = await signedIn("admin");
    const run = marker();
    const { slug } = await projectWithTemplate(admin.ctx, `Lifecycle ${run}`);
    try {
      await page.goto(`/projects/${slug}/processes/purchase-request`);
      const more = page.getByRole("button", { name: /^More actions for / });

      await more.click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await page.getByRole("textbox", { name: "Name" }).fill(`Purchases ${run}`);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Purchases ${run}`);

      await more.click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(page.getByText(/^Archived on .*No new case starts under it/)).toBeVisible();
      // The archive's own toast, beside the rename's, each with its Undo.
      await page
        .getByText(`Archived Purchases ${run}`, { exact: true })
        .locator("xpath=ancestor::*[.//button[normalize-space()='Undo']][1]")
        .getByRole("button", { name: "Undo" })
        .click();
      await expect(page.getByText(/^Archived on /)).toBeHidden();

      await more.click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(page.getByRole("link", { name: "Edit" })).toBeHidden();
      await page.goto(`/settings/projects/${slug}`);
      const processes = page.getByRole("region", { name: "Processes" });
      await processes.getByRole("button", { name: "Archived (1)" }).click();
      await processes.getByRole("link", { name: new RegExp(`Purchases ${run}`) }).click();
      await page.getByRole("button", { name: "Restore" }).click();
      await expect(page.getByText(/^Archived on /)).toBeHidden();

      await page.getByRole("button", { name: /^More actions for / }).click();
      await page.getByRole("menuitem", { name: "Duplicate" }).click();
      const form = page.getByRole("form", { name: /^Duplicate / });
      await form.getByRole("textbox", { name: "Name" }).fill(`Travel ${run}`);
      await form.getByRole("button", { name: "Duplicate" }).click();
      await expect(page).toHaveURL(`/projects/${slug}/processes/travel-${run}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Travel ${run}`);
      await expect(page.getByRole("region", { name: "Version 1" })).toBeVisible();
      expect(await axe(page)).toEqual([]);
    } finally {
      await cleanUp(admin.ctx, undefined, slug);
    }
  });

  test("who is asked counts each role's people, and Try it runs the draft on sample facts without saving", async ({
    page,
    signedIn,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== "desktop",
      "The authoring pages are walked on the desktop.",
    );
    const admin = await signedIn("admin");
    const { slug } = await projectWithTemplate(admin.ctx, `Try ${marker()}`);
    try {
      await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
      await closed(page, "Legal review").click();
      const asked = opened(page, "Legal review").getByRole("combobox", { name: "Who is asked" });
      await expect(asked.locator("option:checked")).toHaveText(
        /^Legal · (no one|\d+ (person|people))$/,
      );
      await expect(opened(page, "Legal review").getByText(/^Asked now:/)).toBeVisible();

      const tryIt = page.getByRole("region", { name: "Try it" });
      await tryIt.getByRole("textbox", { name: /^Amount/ }).fill("30000");
      await tryIt.getByRole("button", { name: "Try" }).click();
      await expect(tryIt).toContainText("Nothing was saved or sent.");
      await expect(tryIt).toContainText("Legal review applies when Amount is at least 25,000");
      await tryIt.getByRole("textbox", { name: /^Amount/ }).fill("900");
      await tryIt.getByRole("button", { name: "Try" }).click();
      await expect(tryIt).toContainText("Legal review does not apply because Amount is 900");
      expect(await axe(page)).toEqual([]);
      // Nothing was saved: the process is still on version 1, and Save has nothing to save.
      await expect(page.getByRole("button", { name: "Save as version 2" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    } finally {
      await cleanUp(admin.ctx, undefined, slug);
    }
  });
});
