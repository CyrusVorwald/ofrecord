import type { Page, TestInfo } from "@playwright/test";
import { api } from "./support/api.ts";
import { processIdOf, untilKept } from "./support/drafts.ts";
import { openCard, opened, toStack } from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations } from "./support/page.ts";
import { cleanUp, projectId, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import type { SignedIn } from "./support/session.ts";

// A process's lifecycle against the running app (wave 7, AU-1, AU-3, AU-4, AU-8): restore and
// compare versions, rename, archive with Undo, duplicate, who is asked, and Try it. Each test in a
// project of its own, so the shared Purchasing process never changes under parallel workers.

/**
 * Waits for a write's answer and then the list read it sets off, both registered before `act`, so
 * the page is asserted on once it has the server's state, however slow the machine.
 */
async function written(page: Page, write: RegExp, act: () => Promise<void>) {
  const answered = page.waitForResponse(
    (r) => r.request().method() !== "GET" && write.test(r.url()),
  );
  const listed = page.waitForResponse(
    (r) => r.request().method() === "GET" && /\/processes(\?|$)/.test(r.url()),
  );
  await act();
  await answered;
  await listed;
}

/** Runs `walk` as the admin in a project of its own with the purchase request, on the desktop. */
async function inOwnProject(
  signedIn: (username: string) => Promise<SignedIn>,
  testInfo: TestInfo,
  name: string,
  walk: (admin: SignedIn, slug: string) => Promise<void>,
) {
  test.skip(testInfo.project.name !== "desktop", "The authoring pages are walked on the desktop.");
  // Each walks several pages and writes, as the editor's own specs do.
  test.slow();
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await walk(admin, slug);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
}

/** Saves a second version of the purchase request in `slug`, its description changed; answers the process's id. */
async function secondVersion(admin: SignedIn, slug: string) {
  const project = await projectId(admin.ctx, slug);
  const processId = await processIdOf(admin.ctx, slug);
  const calls = api(admin.ctx);
  const versions = `/api/v1/projects/${project}/processes/${processId}/versions`;
  const [v1] = (await calls.get<{ items: { definition: Record<string, unknown> }[] }>(versions))
    .items;
  await calls.post(versions, {
    definition: { ...v1?.definition, description: "A second version." },
  });
  return processId;
}

test.describe("a process's lifecycle", () => {
  test("an earlier version is compared with the current one and restored as a new version", async ({
    page,
    signedIn,
  }, testInfo) => {
    const run = marker();
    await inOwnProject(signedIn, testInfo, `Restore ${run}`, async (admin, slug) => {
      await secondVersion(admin, slug);

      await page.goto(`/projects/${slug}/processes/purchase-request/versions/1`);
      const compare = page.getByRole("region", { name: "Compare" });
      await expect(
        compare.getByRole("combobox", { name: "Compare with" }).locator("option:checked"),
      ).toHaveText("Version 2 (current)");
      await expect(compare).toContainText("From version 1 to version 2");
      await expect(compare).toContainText("The description of the process changed.");
      await expectNoAxeViolations(page);

      await page.getByRole("button", { name: "Edit from this version" }).click();
      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/edit`);
      await expect(page.getByText("Restored from version 1.")).toBeVisible();
      const save = page.getByRole("button", { name: "Publish version 3" });
      await expect(save).not.toHaveAttribute("aria-disabled", "true");
      await written(page, /\/processes\/[^/]+\/versions$/, () => save.click());
      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
      await page
        .getByRole("navigation", { name: "Process" })
        .getByRole("link", { name: "Versions" })
        .click();
      await expect(page.getByRole("main")).toContainText("Restored from version 1.");
    });
  });

  test("a process is renamed, archived and brought back with Undo, archived again and restored, and duplicated", async ({
    page,
    signedIn,
  }, testInfo) => {
    const run = marker();
    await inOwnProject(signedIn, testInfo, `Lifecycle ${run}`, async (_admin, slug) => {
      await page.goto(`/projects/${slug}/processes/purchase-request`);
      const more = page.getByRole("button", { name: /^More actions for / });

      await more.click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      // The heading turns into its field, at its size; Enter sends it.
      const name = page.getByRole("textbox", { name: "Name" });
      await name.fill(`Purchases ${run}`);
      await name.press("Enter");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Purchases ${run}`);

      await more.click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: /^Archived by Avery Admin on .*No new case starts under it/ }),
      ).toBeVisible();
      // The archive's own toast, beside the rename's, each with its Undo.
      await written(page, /\/restore$/, () =>
        page
          .getByText(`Archived Purchases ${run}`, { exact: true })
          .locator("xpath=ancestor::*[.//button[normalize-space()='Undo']][1]")
          .getByRole("button", { name: "Undo" })
          .click(),
      );
      await expect(page.getByRole("status").filter({ hasText: /^Archived by / })).toHaveCount(0);

      await more.click();
      await page.getByRole("menuitem", { name: "Archive" }).click();
      await expect(page.getByRole("link", { name: "Edit" })).toBeHidden();
      await page.goto(`/settings/projects/${slug}`);
      const processes = page.getByRole("region", { name: "Processes" });
      await processes.getByRole("button", { name: "Archived (1)" }).click();
      await processes.getByRole("link", { name: new RegExp(`Purchases ${run}`) }).click();
      // The banner's own Restore: the sidebar's projects are buttons too, and a run's project may
      // be named "Restore …", so the name alone could match one before the banner has loaded.
      const banner = page.getByRole("status").filter({ hasText: /^Archived by / });
      await written(page, /\/restore$/, () =>
        banner.getByRole("button", { name: "Restore", exact: true }).click(),
      );
      await expect(page.getByRole("link", { name: "Edit", exact: true })).toBeVisible();

      await page.getByRole("button", { name: /^More actions for / }).click();
      await page.getByRole("menuitem", { name: "Duplicate" }).click();
      const form = page.getByRole("form", { name: /^Duplicate / });
      await form.getByRole("textbox", { name: "Name" }).fill(`Travel ${run}`);
      await written(page, /\/duplicate$/, () =>
        form.getByRole("button", { name: "Duplicate" }).click(),
      );
      await expect(page).toHaveURL(`/projects/${slug}/processes/travel-${run}`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Travel ${run}`);
      await expect(page.getByRole("region", { name: "Version 1" })).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });

  test("who is asked counts each role's people, and Try it runs the draft on sample facts without saving", async ({
    page,
    signedIn,
  }, testInfo) => {
    const run = marker();
    await inOwnProject(signedIn, testInfo, `Try ${run}`, async (_admin, slug) => {
      await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
      await openCard(page, "Legal review");
      const asked = opened(page, "Legal review").getByRole("combobox", { name: "Who is asked" });
      await expect(asked.locator("option:checked")).toHaveText(
        /^Legal · (no one|\d+ (person|people))$/,
      );
      await expect(opened(page, "Legal review").getByText(/^Asked now:/)).toBeVisible();
      // Try it is in the rail, under the open card's panel: a press away.
      await toStack(page);

      const tryIt = page.getByRole("region", { name: "Try it" });
      await tryIt.getByRole("textbox", { name: /^Amount/ }).fill("30000");
      await tryIt.getByRole("button", { name: "Try" }).click();
      await expect(tryIt).toContainText("Nothing was saved or sent.");
      await expect(tryIt).toContainText("Legal review applies when Amount is at least 25,000");
      await tryIt.getByRole("textbox", { name: /^Amount/ }).fill("900");
      await tryIt.getByRole("button", { name: "Try" }).click();
      await expect(tryIt).toContainText("Legal review does not apply because Amount is 900");
      // Past cases: the project has none closed yet, and the replay says so.
      await tryIt.getByRole("radio", { name: "Past cases" }).check();
      await tryIt.getByRole("button", { name: "Replay" }).click();
      await expect(tryIt).toContainText("This process has no closed case to replay.");
      await expectNoAxeViolations(page);
      // Nothing was saved: the process is still on version 1, and Save has nothing to save.
      await expect(page.getByRole("button", { name: "Publish version 2" })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    });
  });

  test("Try it runs the draft on a real open case and replays it over the closed ones (final review AU-1)", async ({
    page,
    signedIn,
  }, testInfo) => {
    const run = marker();
    await inOwnProject(signedIn, testInfo, `Real ${run}`, async (admin, slug) => {
      const open = await startPurchase({
        requester: admin.ctx,
        marker: run,
        projectSlug: slug,
        vendor: `Open ${run}`,
      });
      const closed = await startPurchase({
        requester: admin.ctx,
        marker: run,
        projectSlug: slug,
        vendor: `Closed ${run}`,
        amount: "900.00",
      });
      const calls = api(admin.ctx);
      await calls.post(`${closed.casePath}/close-case`, { reason: "Closed to replay." });
      try {
        await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
        await toStack(page);
        const tryIt = page.getByRole("region", { name: "Try it" });
        await tryIt.getByRole("radio", { name: "A case" }).check();
        await tryIt
          .getByRole("combobox", { name: "Case" })
          .selectOption({ label: `Case ${open.caseNumber}: Open ${run}` });
        await tryIt.getByRole("button", { name: "Try" }).click();
        await expect(tryIt).toContainText("Nothing was saved or sent.");
        await expect(tryIt).toContainText("Legal review applies when Amount is at least 25,000");
        await expectNoAxeViolations(page);

        await tryIt.getByRole("radio", { name: "Past cases" }).check();
        await tryIt.getByRole("button", { name: "Replay" }).click();
        await expect(
          tryIt.getByText(/^Over the last 1 closed case, this draft would have changed nothing\./),
        ).toBeVisible();
        await expect(tryIt).not.toContainText("This process has no closed case to replay.");
        await expectNoAxeViolations(page);
      } finally {
        await calls.post(`${open.casePath}/close-case`, { reason: "E2E cleanup" }).catch(() => {});
      }
    });
  });

  test("an earlier version's Edit from this version asks before it replaces a kept draft", async ({
    page,
    signedIn,
  }, testInfo) => {
    const run = marker();
    await inOwnProject(signedIn, testInfo, `Replace ${run}`, async (admin, slug) => {
      const processId = await secondVersion(admin, slug);
      // A draft kept on the server.
      await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
      await page.getByRole("textbox", { name: "Description" }).fill("Kept, not saved.");
      await untilKept(admin.ctx, `process_id=${processId}`);

      await page.goto(`/projects/${slug}/processes/purchase-request/versions/1`);
      const edit = page.getByRole("button", { name: "Edit from this version" });
      await expect(edit).toBeEnabled();
      await edit.click();
      await expect(
        page.getByText(
          "Your draft will be replaced with version 1. Its unsaved changes will be lost.",
        ),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
      await page.getByRole("button", { name: "Replace draft" }).click();
      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/edit`);
      await expect(page.getByText("Restored from version 1.")).toBeVisible();
      await expect(page.getByRole("textbox", { name: "Description" })).not.toHaveValue(
        "Kept, not saved.",
      );
    });
  });
});

test("a step every case would skip blocks the save once the intake form no longer fills its condition, and Try it says what a case you start lacks (authoring B2)", async ({
  page,
  signedIn,
}, testInfo) => {
  const run = marker();
  await inOwnProject(signedIn, testInfo, `Skip ${run}`, async (admin, slug) => {
    // A form whose one field saves nowhere, as the walkthrough's Equipment loan request did.
    await api(admin.ctx).post("/api/v1/forms", {
      project_id: await projectId(admin.ctx, slug),
      name: "Equipment loan request",
      slug: "equipment-loan-request",
      schema: { schemaVersion: 1, fields: [{ slug: "item", label: "Item", type: "text" }] },
    });
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await page.getByRole("button", { name: /^Intake: / }).click();
    const intake = page.getByRole("combobox", { name: "Intake form" });
    const report = page.getByRole("region", { name: "Verification report" });
    const tryIt = page.getByRole("region", { name: "Try it" });
    const skipped = report.getByRole("button", {
      name: "Legal review applies when Amount is at least 25,000, but no case starts with Amount: Equipment loan request does not save an answer to it, and it has no default. So every case skips Legal review unless someone sets Amount by hand.",
    });
    await expect(tryIt.getByRole("textbox", { name: /^Amount/ })).toBeVisible();

    await intake.selectOption("equipment-loan-request");
    // The report is in the rail, under the open card's panel: a press away.
    await toStack(page);
    await expect(skipped).toBeVisible();
    await expect(report.getByRole("heading", { name: "Blocks saving" })).toBeVisible();
    await expect(report).not.toContainText("You can publish now.");
    await expect(page.getByRole("button", { name: "Publish version 2" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // Try it offers Amount, which no case started from that form has, apart, as set during the case.
    const later = tryIt.getByRole("group", { name: "Set during the case" });
    await expect(later.getByRole("textbox", { name: /^Amount/ })).toBeVisible();
    await tryIt.getByRole("button", { name: "Try" }).click();
    const legal = tryIt.getByRole("listitem").filter({ hasText: /^Legal review does not apply/ });
    await expect(legal).toContainText("So every case skips Legal review");
    await expectNoAxeViolations(page);
    // The finding is a way to the step.
    await skipped.click();
    await expect(opened(page, "Legal review").getByRole("textbox", { name: "Name" })).toBeFocused();

    // Back on the purchase request form, which saves Amount, nothing blocks.
    await toStack(page);
    await page.getByRole("button", { name: /^Intake: / }).click();
    await intake.selectOption("purchase-request");
    await toStack(page);
    await expect(skipped).toHaveCount(0);
    await expect(later).toHaveCount(0);
    await expect(tryIt.getByRole("textbox", { name: /^Amount/ })).toBeVisible();
  });
});
