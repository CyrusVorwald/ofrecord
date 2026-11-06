import type { CaseDetail } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { measureCls } from "./support/cls.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { dropFiles, expectPresses } from "./support/presses.ts";
import { cleanUp, grantRole, projectId, projectWithTemplate } from "./support/projects.ts";
import { reviewerJoined } from "./support/purchase.ts";
import { expectStill } from "./support/stability.ts";

// The core loop's requester, from the purchase list to "Sent to ... for Budget review." (wave 7, core-loop
// slice 2; docs/interaction-standard.md, EF-2): one New case, the quote dropped or chosen into the
// form, its total and its vendor each offered under their fields and taken with Use, which moves
// focus on, why typed, one Submit. The budget is 5 presses by drop and 7 by the chooser (owner, 24
// October); the only typed fields are Item and Why, since a value a Check compares is never filled.

const mod = process.platform === "darwin" ? "Meta" : "Control";

/** A quote whose words the fixture model reads: its vendor and its total. */
const quote = (run: string) => ({
  name: `quote-${run}.txt`,
  mimeType: "text/plain",
  text: `Acme Desks ${run}. Quote Q-1022. Four standing desks. Total 1,050.00 USD.`,
});

/**
 * Opens New case from the purchase list as a person does: C on a desktop, the list's New case on
 * a phone. Off a Project, New case lists the processes first when there are several, as the e2e
 * database's many Projects make it; a requester with one process goes to its form from anywhere.
 */
async function openNewCase(page: Page) {
  if (phone(page)) {
    await page.locator("#main header").getByRole("link", { name: "New case", exact: true }).click();
  } else await page.keyboard.press("c");
  const item = page.getByRole("textbox", { name: "Item" });
  await expect(item).toBeFocused();
  return item;
}

/**
 * Uses what the quote says under Amount, then under Vendor, each Use moving focus to the next empty
 * field, types why where focus lands, and sends with the keys.
 */
async function finish(page: Page, run: string) {
  await page
    .getByRole("button", { name: /^Use what the file says: The quote says 1,050\.00 USD/ })
    .click();
  await expect(page.getByRole("textbox", { name: "Amount" })).toHaveValue("1,050.00");
  const vendor = page.getByRole("textbox", { name: "Vendor" });
  await expect(vendor).toBeFocused();
  await page
    .getByRole("button", { name: /^Use what the file says: The quote says Acme Desks/ })
    .click();
  await expect(vendor).toHaveValue(`Acme Desks ${run}`);
  const why = page.getByRole("textbox", { name: "Reason for the purchase" });
  await expect(why).toBeFocused();
  await page.keyboard.type(`The team stands at work ${run}.`);
  await page.keyboard.press(`${mod}+Enter`);
  await expect(page.getByText(/^Sent to .+ for Budget review\.$/).first()).toBeVisible({
    timeout: 30_000,
  });
}

/** The requester signed in on the purchase list, and this run's marker. */
async function onTheList(
  page: Page,
  signedIn: (who: string) => Promise<unknown>,
  person: (who: string) => Promise<unknown>,
) {
  await reviewerJoined(person);
  await signedIn("requester");
  await page.goto("/projects/purchasing/cases");
  await expect(page.locator("#main h1", { hasText: /^Cases$/ })).toBeAttached();
  return marker();
}

/** The case the requester just started, by its marker, as the API reads it. */
async function started(ctx: Parameters<typeof api>[0], run: string) {
  const project = await projectId(ctx, "purchasing");
  const found = await api(ctx).get<ListPage<{ id: string }>>(
    `/api/v1/projects/${project}/cases?q=${run}&limit=5`,
  );
  const id = found.items[0]?.id;
  expect(id, "the case started").toBeTruthy();
  return api(ctx).get<CaseDetail>(`/api/v1/projects/${project}/cases/${id}`);
}

test("a requester asks for a purchase from the purchase list, the quote dropped into the form, in 5 presses, and the reviewer reads where each came from", async ({
  page,
  signedIn,
  person,
}) => {
  await reviewerJoined(person);
  const requester = await signedIn("requester");
  const run = marker();
  await page.goto("/projects/purchasing/cases");
  await expect(page.locator("#main h1", { hasText: /^Cases$/ })).toBeAttached();
  const counted = await expectPresses(
    page,
    async () => {
      const item = await openNewCase(page);
      // A dialog over the list on a desktop, at New case's own address; the page on a phone.
      await expect(page).toHaveURL(/\/projects\/purchasing\/cases\/new/);
      if (!phone(page))
        await expect(page.getByRole("dialog", { name: "New purchase request" })).toBeVisible();
      await item.fill(`Standing desks ${run}`);
      // Dropped anywhere on the form: the one file is the quote by rule, read where it lands.
      await dropFiles(item, [quote(run)]);
      await expect(
        page.getByRole("button", { name: `Quote Type of quote-${run}.txt` }),
      ).toBeVisible({
        timeout: 30_000,
      });
      await expectNoAxeViolations(page);
      await finish(page, run);
    },
    5,
  );
  test.info().annotations.push({
    type: "presses",
    description: `drop: ${counted.pointer} pointer, ${counted.keys} keys`,
  });
  // One command made the case, bound the quote by rule, and submitted it.
  const detail = await started(requester.ctx, run);
  expect(detail.evaluation.requirements.find((r) => r.id === "documents")?.status).toBe(
    "satisfied",
  );
  const bound = detail.evidence.find((e) => e.kind === "document");
  expect(bound).toMatchObject({ original_name: `quote-${run}.txt`, type_source: "only_type" });
  // The reviewer reads, on the case page, where Amount and Vendor came from beside each fact, how
  // the quote's type was set, and the Checks run at the submit beside the quote (review B2, B3).
  const reviewer = await person("reviewer");
  await page.context().clearCookies();
  await page.context().addCookies((await reviewer.ctx.storageState()).cookies);
  await page.goto(`/projects/purchasing/cases/${detail.case.id}?requirement=budget`);
  await expect(
    page.getByText("from the quote, accepted by Riley Requester").filter({ visible: true }).first(),
  ).toBeVisible({
    timeout: 30_000,
  });
  await page.goto(`/projects/purchasing/cases/${detail.case.id}?tab=evidence`);
  await expect(page.getByText("Type set by rule.").filter({ visible: true }).first()).toBeVisible();
  await expect(
    page.getByText("Amount was taken from the quote.").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Vendor was taken from the quote.").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("The checks found no concern.")).toHaveCount(0);
  await expectNoAxeViolations(page);
});

test("a justification dropped first is proposed as one, never filed as the quote; two dropped together are each read by name", async ({
  page,
  signedIn,
  person,
}) => {
  const run = await onTheList(page, signedIn, person);
  const item = await openNewCase(page);
  await item.fill(`Standing desks ${run}`);
  const justification = {
    name: `Standing desk justification ${run}.txt`,
    mimeType: "text/plain",
    text: `Why we need desks in FY2026 ${run}.`,
  };
  await dropFiles(item, [justification]);
  await expect(
    page.getByRole("button", { name: `Justification? Type of ${justification.name}` }),
  ).toBeVisible({ timeout: 30_000 });
  // No amount is offered from it: the quote's Checks read only a quote.
  await expect(
    page.getByRole("button", { name: /^Use what the file says: The quote says/ }),
  ).toHaveCount(0);
  await dropFiles(item, [quote(run)]);
  await expect(page.getByRole("button", { name: `Quote Type of quote-${run}.txt` })).toBeVisible({
    timeout: 30_000,
  });
  // Both removed, then dropped together: each is a proposal read from its name.
  for (const name of [justification.name, `quote-${run}.txt`]) {
    await page.getByRole("button", { name: `More for ${name}` }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
  }
  await dropFiles(item, [justification, quote(run)]);
  await expect(
    page.getByRole("button", { name: `Justification? Type of ${justification.name}` }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: `Quote? Type of quote-${run}.txt` })).toBeVisible();
});

test.describe("the footer stays in view", () => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 390, height: 500 },
  ])
    test(`Choose files and Submit are in view at ${size.width}x${size.height}`, async ({
      page,
      signedIn,
    }) => {
      await signedIn("requester");
      const run = marker();
      await page.setViewportSize(size);
      await page.goto(
        size.width < 768 ? "/projects/purchasing/cases/new" : "/projects/purchasing/cases",
      );
      if (size.width >= 768) {
        await expect(page.locator("#main h1", { hasText: /^Cases$/ })).toBeAttached();
        await page.keyboard.press("c");
      }
      const item = page.getByRole("textbox", { name: "Item" });
      await expect(item).toBeFocused();
      await item.fill(`Standing desks ${run}`);
      await dropFiles(item, [
        quote(run),
        { name: `notes-${run}.txt`, mimeType: "text/plain", text: "Notes." },
      ]);
      await expect(
        page.getByRole("button", { name: `Quote? Type of quote-${run}.txt` }),
      ).toBeAttached({
        timeout: 30_000,
      });
      // With focus deep in the form, the footer still shows both.
      await page.getByRole("textbox", { name: "Reason for the purchase" }).focus();
      await expect(page.getByRole("button", { name: "Choose files" })).toBeInViewport();
      await expect(page.getByRole("button", { name: "Submit request" })).toBeInViewport();
      await expect(page.getByRole("textbox", { name: "Reason for the purchase" })).toBeInViewport();
    });
});

test("the same purchase with the quote chosen in the system's chooser, in 7 presses", async ({
  page,
  signedIn,
  person,
}) => {
  const run = await onTheList(page, signedIn, person);
  await expectPresses(
    page,
    async () => {
      const item = await openNewCase(page);
      await item.fill(`Standing desks ${run}`);
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "Choose files" }).click();
      const { name, mimeType, text } = quote(run);
      await (await chooser).setFiles({ name, mimeType, buffer: Buffer.from(text) });
      await expect(
        page.getByRole("button", { name: `Quote Type of quote-${run}.txt` }),
      ).toBeVisible({
        timeout: 30_000,
      });
      await finish(page, run);
    },
    7,
  );
});

test("New case's page loads within its layout shift budget, and its file controls move nothing under the pointer", async ({
  page,
  signedIn,
}) => {
  await signedIn("requester");
  const run = marker();
  const shift = await measureCls(page, () =>
    page.goto("/projects/purchasing/cases/new").then(() => undefined),
  );
  expect(shift, "New case's layout shift (ST-4)").toBeLessThanOrEqual(0.02);
  const item = page.getByRole("textbox", { name: "Item" });
  await item.fill(`Standing desks ${run}`);
  await dropFiles(item, [quote(run)]);
  const chip = page.getByRole("button", { name: `Quote Type of quote-${run}.txt` });
  const use = page.getByRole("button", { name: /^Use what the file says: The quote says 1,050/ });
  await expect(use).toBeVisible({ timeout: 30_000 });
  // Hover and focus on each control the files brought move nothing (ST-1), at both widths.
  for (const control of [
    chip,
    use,
    page.getByRole("button", { name: "Choose files" }),
    page.getByRole("button", { name: "Submit request" }),
  ]) {
    await expectStill(page, control, "hover");
    await expectStill(page, control, "focus");
  }
  // Use takes the value into Amount and its line keeps its room, so nothing below it moves.
  const vendor = page.getByRole("textbox", { name: "Vendor" });
  const before = await vendor.boundingBox();
  await use.first().click();
  await expect(page.getByRole("textbox", { name: "Amount" })).toHaveValue("1,050.00");
  expect((await vendor.boundingBox())?.y).toBeCloseTo(before?.y ?? 0, 0);
  await expectNoAxeViolations(page);
});

test.describe("New case is one address", () => {
  test.use({ keepIntake: true });

  // A project of the test's own: a kept draft is the requester's for one process, and every case
  // another worker starts as the requester in Purchasing spends theirs there.
  test("opens over the list as a dialog with Expand, keeps its draft when closed, and opens as the page on a reload", async ({
    page,
    person,
    signedIn,
  }) => {
    test.skip(phone(page), "A phone opens the page itself.");
    const admin = await person("admin");
    const run = marker();
    const project = await projectWithTemplate(admin.ctx, `Kept form ${run}`);
    try {
      await grantRole(admin.ctx, "requester@example.com", "Requester", project.id);
      await signedIn("requester");
      await keptForm(page, run, project.slug);
    } finally {
      await cleanUp(admin.ctx, undefined, project.slug);
    }
  });
});

/** New case over the list of the project `slug`, as the requester signed in on `page`. */
async function keptForm(page: Page, run: string, slug: string) {
  await page.goto(`/projects/${slug}/cases`);
  const newCase = page.locator("#main header").getByRole("link", { name: "New case", exact: true });
  await newCase.click();
  const dialog = page.getByRole("dialog", { name: "New purchase request" });
  await expect(dialog).toBeVisible();
  // Masked: the address bar shows New case's address, the list still under it.
  await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases/new$`));
  // Under the modal dialog, the page is out of the accessibility tree but still there.
  await expect(page.locator("#main h1", { hasText: /^Cases$/ })).toBeAttached();
  // Its top between 10% and 15% of the height (CT-3).
  const box = await dialog.boundingBox();
  const height = page.viewportSize()?.height ?? 900;
  expect((box?.y ?? 0) / height).toBeGreaterThanOrEqual(0.1);
  expect((box?.y ?? 0) / height).toBeLessThanOrEqual(0.15);
  const item = dialog.getByRole("textbox", { name: "Item" });
  await expect(item).toBeFocused();
  await item.fill(`Kept ${run}`);
  // Expand widens the same form, keeping what was typed and focus.
  const narrow = (await dialog.boundingBox())?.width ?? 0;
  await page.keyboard.press("Control+Shift+F");
  await expect(dialog.getByRole("button", { name: "Collapse" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await dialog.boundingBox())?.width ?? 0).toBeGreaterThan(narrow);
  await expect(item).toHaveValue(`Kept ${run}`);
  await expect(item).toBeFocused();
  await expectNoAxeViolations(page);
  // Escape closes it, back to the list's own address, focus back on New case; the draft stays.
  await expect(dialog.getByText("Draft kept")).toBeVisible({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/projects/${slug}/cases(\\?|$)`));
  await newCase.click();
  await expect(
    page
      .getByRole("dialog", { name: "New purchase request" })
      .getByRole("textbox", { name: "Item" }),
  ).toHaveValue(`Kept ${run}`);
  // A reload opens New case's address as the page, with the draft.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "New case" })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Item" })).toHaveValue(`Kept ${run}`);
}
