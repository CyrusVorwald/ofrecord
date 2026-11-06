import { readFileSync } from "node:fs";
import type { Download, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";
import { projectWithTwoCases } from "./support/purchase.ts";
import { expectStill } from "./support/stability.ts";

// A list exported as CSV from its menu (wave 7, RL-1), against the running app, in a project of
// the test's own: the case list in 2 presses, as Attio's "Export view as CSV" is, the file the
// list as shown, and the list never moving; a records list the same; and the list as of a date,
// asked beside the menu (the walkthrough's 3.3).

/** The rows of a downloaded CSV, the header first, its byte order mark left out. */
function lines(download: Download): Promise<string[]> {
  return download
    .path()
    .then((path) => readFileSync(path, "utf8").replace(/^﻿/, "").trim().split("\r\n"));
}

/** The list's menu, then Export CSV: its two presses. */
async function pressExport(page: Page, menu: string) {
  await page.getByRole("button", { name: menu }).click();
  await page.getByRole("menuitem", { name: "Export CSV" }).click();
}

/** Presses the list's menu and then Export CSV, counting the presses, and answers the download. */
async function exportFrom(page: Page, menu: string) {
  const saved = page.waitForEvent("download");
  await expectPresses(page, () => pressExport(page, menu), 2);
  return saved;
}

test("the case list exports what it shows as CSV in 2 presses, and nothing moves", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const { slug, removeAll } = await projectWithTwoCases(admin.ctx, "Exports", run);
  try {
    await page.goto(`/projects/${slug}/cases?view=active&final_state=active`);
    await expect(page.getByRole("link").filter({ hasText: /^Case 2\D/ })).toBeVisible();
    const menu = page.getByRole("button", { name: "Case list actions" });
    await expectStill(page, menu, "hover");
    await expectStill(page, menu, "press");
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();

    const download = await exportFrom(page, "Case list actions");
    expect(download.suggestedFilename()).toMatch(
      new RegExp(`^${slug}-active-\\d{4}-\\d{2}-\\d{2}\\.csv$`),
    );
    const [header, ...rows] = await lines(download);
    expect(header).toMatch(
      /^Case,Title,Process,State,Stages,Waiting on,Due,Overdue,Started,Last changed/,
    );
    expect(rows).toHaveLength(2);
    await expect(page.getByText("Exported 2 cases")).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expectNoAxeViolations(page);
  } finally {
    await removeAll();
  }
});

test("a records list exports its records as CSV from its menu", async ({ page, signedIn }) => {
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Record exports ${run}`);
  try {
    await page.goto(`/projects/${slug}/objects/party`);
    await expect(page.getByRole("heading", { level: 1, name: "Parties" })).toBeAttached();
    const download = await exportFrom(page, "Parties list actions");
    expect(download.suggestedFilename()).toMatch(/^parties-\d{4}-\d{2}-\d{2}\.csv$/);
    const [header] = await lines(download);
    expect(header).toMatch(/^Record ID,Name,.*Created$/);
    await expect(page.getByText(/^Exported \d+ part(y|ies)$/)).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the list as of a date is asked beside the menu and shown until Back to now", async ({
  page,
  signedIn,
}) => {
  await signedIn("admin");
  await page.goto("/projects/purchasing/cases");
  const menu = page.getByRole("button", { name: "Case list actions" });
  await menu.click();
  await page.getByRole("menuitem", { name: "See this list as of a date…" }).click();
  const field = page.getByLabel("Date and time");
  await expect(field).toBeFocused();
  await field.fill("2026-01-05T09:00");
  await expectNoAxeViolations(page);
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page).toHaveURL(/as_of=/);
  // The list says what it counts and as of when, with the way back (as before the move).
  await expect(page.getByRole("status").filter({ hasText: "as of 5 January 2026" })).toBeVisible();
  await expect(menu).toBeFocused();
  await page.getByRole("button", { name: "Back to now" }).click();
  await expect(page).not.toHaveURL(/as_of=/);
});

test("a picked few cases export alone, in 2 presses", async ({ page, signedIn }) => {
  // A phone has no row checkboxes, so no selection, and so no selection's export (parity.md).
  test.skip(
    phone(page),
    "Rows are picked by their checkbox from 768 px; a phone picks with the keys.",
  );
  const admin = await signedIn("admin");
  const run = marker();
  const { slug, removeAll } = await projectWithTwoCases(admin.ctx, "Picked", run);
  try {
    await page.goto(`/projects/${slug}/cases?view=active&final_state=active`);
    await page.getByRole("checkbox", { name: /^Select Case 2$/ }).click();
    const saved = page.waitForEvent("download");
    await expectPresses(
      page,
      async () => {
        await page.getByRole("button", { name: "Case list actions" }).click();
        await page.getByRole("menuitem", { name: "Export 1 case as CSV" }).click();
      },
      2,
    );
    const [, ...rows] = await lines(await saved);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatch(/^2,/);
  } finally {
    await removeAll();
  }
});

/** A records list longer than the server answers at once: an object of 2,001 seats, imported. */
async function seats(ctx: Parameters<typeof api>[0], projectId: string, run: string) {
  const calls = api(ctx);
  const object = await calls.post<{ id: string; slug: string }>("/api/v1/objects", {
    project_id: projectId,
    name: `Seat ${run}`,
    plural_name: `Seats ${run}`,
    slug: `seat-${run}`.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
  });
  await calls.post("/api/v1/attributes", {
    object_id: object.id,
    name: "Name",
    slug: "name",
    type: "text",
  });
  const text = ["Name", ...Array.from({ length: 2001 }, (_, i) => `Seat ${i + 1}`)].join("\n");
  const job = await calls.post<{
    id: string;
    plan_version: number;
    counts: { create: number; update: number; skip: number };
  }>("/api/v1/imports", { object_id: object.id, file_name: "seats.csv", text });
  await calls.post(`/api/v1/imports/${job.id}/apply`, {
    expected: job.counts,
    plan_version: job.plan_version,
  });
  // 2,001 rows are applied in the background (records-lists R2-S4): the seats are there once it is.
  await expect
    .poll(async () => (await calls.get<{ status: string }>(`/api/v1/imports/${job.id}`)).status, {
      timeout: 120_000,
    })
    .toBe("applied");
  return object;
}

/** No sideways scroll, the page's name in view, and nothing axe finds (phone-layout's checks). */
async function expectLaidOut(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over, "sideways scroll").toBeLessThanOrEqual(1);
  await expect(page.getByText("Export", { exact: true }).first()).toBeInViewport();
  await expectNoAxeViolations(page);
}

test("a long list is built in the background: Download in its toast, 3 presses, and again from the Inbox in 3", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(420_000);
  // One background export at a time per person, so the phone, run beside the desktop, exports as
  // another person who reads the project (second review N1).
  const admin = await signedIn("admin");
  const run = marker();
  const { id: projectId, slug } = await projectWithTemplate(admin.ctx, `Long ${run}`);
  try {
    const object = await seats(admin.ctx, projectId, run);
    if (phone(page)) {
      await grantRole(admin.ctx, "reviewer@example.com", "Viewer", projectId);
      await signedIn("reviewer");
    }
    await page.goto(`/projects/${slug}/objects/${object.slug}`);
    const menu = `Seats ${run} list actions`;
    await expect(page.getByRole("button", { name: menu })).toBeVisible();
    // In the app: the toast follows it to Download.
    const saved = page.waitForEvent("download", { timeout: 120_000 });
    const asked = page.waitForResponse((r) => r.url().endsWith("/api/v1/record-export"));
    await expectPresses(
      page,
      async () => {
        await pressExport(page, menu);
        // Saying it is exporting, or already that it is ready, as a fast build may be.
        await expect(page.getByText(/^(Exporting 2,001 |Export ready)/).first()).toBeVisible();
        await page.getByRole("button", { name: "Download" }).click({ timeout: 120_000 });
      },
      3,
    );
    const download = await saved;
    const exportId = ((await (await asked).json()) as { export: { id: string } }).export.id;
    expect(download.suggestedFilename()).toMatch(/\.csv$/);
    expect(await lines(download)).toHaveLength(2002);
    await expectNoAxeViolations(page);

    // Having left: the Inbox row downloads it, the export's two presses then one.
    await page.goto(`/projects/${slug}/objects/${object.slug}`);
    await expectPresses(
      page,
      async () => {
        await pressExport(page, menu);
        await expect(page.getByText(/^Export ready/)).toBeVisible({ timeout: 120_000 });
        // The Inbox's exports alone, so other tests' notices do not move its rows.
        await page.goto("/inbox?kind=export_ready");
        const again = page.waitForEvent("download");
        const rowDownload = page
          .getByRole("button", { name: new RegExp(`^Download seats-${run}`, "i") })
          .first();
        await rowDownload.click();
        await again;
      },
      3,
    );
    await expectNoAxeViolations(page);

    // Its own page, as its email leads there: Download, laid out at the width (phone-layout leaves
    // this page to here, inline-reveal-2 R2-N3), and clean to axe.
    await page.goto(`/exports/${exportId}`);
    await expect(page.getByRole("button", { name: /^Download/ })).toBeVisible();
    await expectLaidOut(page);

    // An auditor reads another's export on its page, without its Download (second review N8).
    if (phone(page)) {
      await signedIn("admin");
      await page.goto(`/exports/${exportId}`);
      await expect(page.getByText(/Only the person who asked for it downloads it\./)).toBeVisible();
      await expect(page.getByRole("button", { name: /^Download/ })).toHaveCount(0);
      await expectLaidOut(page);
    }
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
