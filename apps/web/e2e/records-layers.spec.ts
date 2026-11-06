import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { archiveParties, partyObjectId } from "./support/records.ts";

// The layers of a list and a record that take a phone's history (re-check R2-N4, CT-7): Back
// closes each and leaves the page where it was; and an address edited beside its value, where
// nothing below it moves (R2-N5).

/** Where the page stands now: its address and how many entries its history holds. */
const at = async (page: Page) => ({
  url: page.url(),
  entries: await page.evaluate(() => window.history.length),
});

test('on a phone, Back closes a list\'s "…" and its as-of form, and Show moves the address one entry', async ({
  page,
  signedIn,
}) => {
  test.skip(!phone(page), "The history entry is a phone's sheet's.");
  await signedIn("admin");
  await page.goto("/projects/purchasing/cases?view=all");
  const before = await at(page);
  const menu = page.getByRole("button", { name: "Case list actions" });
  await menu.click();
  await expect(page.getByRole("menuitem", { name: "Export CSV" })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("menuitem", { name: "Export CSV" })).toHaveCount(0);
  expect(page.url()).toBe(before.url);

  await menu.click();
  await page.getByRole("menuitem", { name: "See this list as of a date…" }).click();
  const form = page.getByRole("form", { name: "See this list as of a date" });
  await expect(form).toBeVisible();
  await expectNoAxeViolations(page);
  await page.goBack();
  await expect(form).toHaveCount(0);
  expect(page.url()).toBe(before.url);

  await menu.click();
  await page.getByRole("menuitem", { name: "See this list as of a date…" }).click();
  await form.getByLabel("Date and time").fill("2026-10-01T09:00");
  await form.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(/as_of=/);
  // One Back returns to the list as it was, never to a closed layer's entry.
  await page.goBack();
  await expect(page).not.toHaveURL(/as_of=/);
});

test("on a phone, Back closes the value a records list's Filter opens, and Apply filters in one entry", async ({
  page,
  signedIn,
}) => {
  test.skip(!phone(page), "The history entry is a phone's sheet's.");
  await signedIn("admin");
  await page.goto("/projects/purchasing/objects/purchase-request");
  const before = await at(page);
  const openEditor = async () => {
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("Vendor");
    await page
      .getByRole("option", { name: /^Vendor/ })
      .first()
      .click();
    const editor = page.getByRole("form", { name: /^Filter by Vendor/ });
    await expect(editor).toBeVisible();
    return editor;
  };
  let editor = await openEditor();
  await page.goBack();
  await expect(editor).toHaveCount(0);
  expect(page.url()).toBe(before.url);
  editor = await openEditor();
  await editor.getByRole("textbox", { name: "Value" }).fill("Harbor");
  await editor.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/filter=/);
  await page.goBack();
  await expect(page).not.toHaveURL(/filter=/);
});

test("an address opens beside its value, a sheet on a phone, and nothing below it moves", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  // A Party of the test's own, with an address: the browser tests' database is seeded without the
  // demo's, and another test's Party is there only while that test runs.
  const run = marker();
  const parties = await partyObjectId(admin.ctx);
  const party = await api(admin.ctx).post<{ id: string }>("/api/v1/records", {
    object_id: parties,
    values: { name: `Address party ${run}`, address: { line1: "12 Mill Road" } },
  });
  try {
    await page.goto(`/projects/purchasing/objects/party/records/${party.id}`);
    await addressInPlace(page);
  } finally {
    await archiveParties(admin.ctx, parties, run);
  }
});

/** The record's Address opens beside its value, a sheet on a phone, and nothing below it moves. */
async function addressInPlace(page: Page) {
  // By its label, which a phone's sheet leaves out of the accessible page while it is open.
  const below = page.getByText("External id", { exact: true });
  // Against the record's name, so a scroll that brings the layer into view is not a move.
  const top = page.getByText("Kind", { exact: true });
  const y = async () => ((await below.boundingBox())?.y ?? 0) - ((await top.boundingBox())?.y ?? 0);
  // The record's page, not the list it was opened from, whose header names the same columns.
  await expect(page.getByRole("region", { name: /^History/ })).toBeVisible();
  await expect(below).toBeVisible();
  const was = await y();
  await page.getByRole("button", { name: /^Address: / }).click();
  const layer = page.getByRole("form", { name: "Edit Address" });
  await expect(layer).toBeVisible();
  expect(await y()).toBe(was);
  await expectNoAxeViolations(page);
  if (phone(page)) {
    await page.goBack();
    await expect(layer).toHaveCount(0);
  } else {
    await page.keyboard.press("Escape");
    await expect(layer).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Address: / })).toBeFocused();
  }
  expect(await y()).toBe(was);
}
