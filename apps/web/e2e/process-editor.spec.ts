import type { Locator, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";

// The process editor against the running app, each test in a project of its own, so the shared
// Purchasing process never gains a version under parallel workers.

const bypass =
  "A case can reach the Approved milestone without Legal review, which is marked as mandatory.";
const holds = "Every approved case passes Legal review.";
const unverified =
  "Separation-of-duties rules are enforced when each decision is made. Whether enough eligible people exist is not verified.";

/** A part's closed card, or a stage's heading, by the name its sentence opens with. */
const closed = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^${name}(:| requires|$)`) });
/** A part's open card, by its name. */
const opened = (page: Page, name: string) => page.getByRole("group", { name, exact: true });

/** Chooses each option in a card's chip list by its label, then closes the list. */
async function choose(page: Page, card: Locator, label: string, ...options: string[]) {
  const input = card.getByRole("combobox", { name: label, exact: true });
  for (const option of options) {
    await input.click();
    await page.getByRole("option", { name: option, exact: true }).click();
  }
  await input.press("Escape");
}

/** Adds an empty part with `button`, names it, and answers its open card. */
async function add(page: Page, button: string, unnamed: string, name: string) {
  await page.getByRole("button", { name: button, exact: true }).click();
  const field = opened(page, unnamed).getByRole("textbox", { name: "Name" });
  await expect(field).toBeFocused();
  await field.fill(name);
  return opened(page, name);
}

async function addRequirement(page: Page, name: string, kind: string, role: string) {
  const card = await add(page, "Add requirement", "Unnamed requirement", name);
  await card.getByRole("combobox", { name: "Kind" }).selectOption({ label: kind });
  await card.getByRole("combobox", { name: "Who is asked" }).selectOption(role);
  return card;
}

test("criterion 1: an administrator builds parallel reviews, a separation-of-duties rule, and a mandatory review, and the report names the milestone that bypasses it", async ({
  page,
  playwright,
  baseURL,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The editor's walk is on the desktop.");
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Criterion ${run}`);
  try {
    await page.goto(`/settings/projects/${slug}`);
    await page.getByRole("button", { name: "New process" }).click();
    const form = page.getByRole("form", { name: "New process" });
    await form.getByRole("textbox", { name: "Name" }).fill(`Purchase approval ${run}`);
    await expect(form.getByRole("textbox", { name: "Slug" })).toHaveValue(
      `purchase-approval-${run}`,
    );
    await expect(
      form.getByRole("combobox", { name: "Object" }).locator("option:checked"),
    ).toHaveText("Purchase request");
    await form.getByRole("button", { name: "Create process" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-approval-${run}/edit`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Purchase approval ${run}`);

    await page.getByRole("combobox", { name: "Intake form" }).selectOption({
      label: "Purchase request",
    });
    await addRequirement(page, "Quote and justification", "Submission", "Requester");
    const budget = await addRequirement(page, "Budget review", "Review", "Finance");
    await choose(page, budget, "Waits for", "Quote and justification");
    // Two reviews that wait only for the submission: the parallel reviews.
    const legal = await addRequirement(page, "Legal review", "Review", "Legal");
    await legal.getByRole("checkbox", { name: "Mandatory" }).check();
    await choose(page, legal, "Waits for", "Quote and justification");

    // Legal review is left out of what Reviewed requires.
    const reviewed = await add(page, "Add milestone", "Unnamed milestone", "Reviewed");
    await choose(page, reviewed, "Requires", "Quote and justification", "Budget review");
    // The separation-of-duties rule.
    const approval = await addRequirement(page, "Approval", "Approval", "Approver");
    await choose(page, approval, "Waits for", "Reviewed");
    await choose(page, approval, "Different decider from", "Quote and justification");
    const approved = await add(page, "Add milestone", "Unnamed milestone", "Approved");
    await choose(page, approved, "Requires", "Approval");
    await approved.getByRole("combobox", { name: "Ends the case" }).selectOption("approved");

    const review = await add(page, "Add stage", "Unnamed stage", "Review");
    await review
      .getByRole("combobox", { name: "Completes at" })
      .selectOption({ label: "Reviewed" });
    const decision = await add(page, "Add stage", "Unnamed stage", "Decision");
    await decision
      .getByRole("combobox", { name: "Entered at" })
      .selectOption({ label: "Reviewed" });
    await decision.getByRole("combobox", { name: "Completes at" }).selectOption({
      label: "Approved",
    });
    for (const [name, stage] of [
      ["Quote and justification", "Review"],
      ["Budget review", "Review"],
      ["Legal review", "Review"],
      ["Approval", "Decision"],
    ] as const) {
      await closed(page, name).click();
      await opened(page, name).getByRole("combobox", { name: "Stage" }).selectOption({
        label: stage,
      });
    }

    const report = page.getByRole("region", { name: "Verification report" });
    const save = page.getByRole("button", { name: "Save as version 1" });
    await expect(report).toContainText(bypass);
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await testInfo.attach("report", { body: await report.innerText() });

    await report.getByRole("button", { name: bypass }).click();
    await expect(opened(page, "Legal review").getByRole("textbox", { name: "Name" })).toBeFocused();

    await closed(page, "Reviewed").click();
    await choose(page, opened(page, "Reviewed"), "Requires", "Legal review");
    await expect(report).not.toContainText(bypass);
    await expect(save).not.toHaveAttribute("aria-disabled", "true");
    await save.click();

    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-approval-${run}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    const version = page.getByRole("region", { name: "Version 1" });
    await expect(version).toContainText(holds);
    await expect(version).toContainText(unverified);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("an administrator edits the purchase request, sees a bypass appear and survive a reload, fixes it, and saves version 2 while a case stays on version 1", async ({
  page,
  playwright,
  baseURL,
}) => {
  const admin = await signedInPage({ playwright, page, baseURL: baseURL as string }, "admin");
  const calls = api(admin.ctx);
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Editing ${run}`);
  let started: Awaited<ReturnType<typeof startPurchase>> | undefined;
  try {
    started = await startPurchase({ requester: admin.ctx, marker: run, projectSlug: slug });
    const me = await calls.get<{ actor: { display_name: string } }>("/api/v1/whoami");

    await page.goto(`/settings/projects/${slug}`);
    const row = page
      .getByRole("list", { name: "Processes" })
      .getByRole("link", { name: /Purchase request/ });
    await expect(row).toContainText("Version 1");
    await expect(row).toContainText("Open cases 1");
    await row.click();
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/edit`);

    const budgetBefore =
      "Budget review: a review by anyone with the Finance role, after Quote and justification, under Procurement policy, due within 72 hours.";
    await expect(page.getByRole("button", { name: budgetBefore, exact: true })).toBeVisible();
    const report = page.getByRole("region", { name: "Verification report" });
    const save = page.getByRole("button", { name: "Save as version 2" });
    await closed(page, "Reviewed").click();
    await opened(page, "Reviewed").getByRole("button", { name: "Remove Legal review" }).click();
    await expect(report).toContainText(bypass);
    await expect(save).toHaveAttribute("aria-disabled", "true");

    // The draft is kept in the browser.
    await page.reload();
    await expect(report).toContainText(bypass);
    await expect(page.getByRole("button", { name: "Discard changes" })).toBeVisible();

    await closed(page, "Reviewed").click();
    await choose(page, opened(page, "Reviewed"), "Requires", "Legal review");
    await expect(report).not.toContainText(bypass);

    await page.getByRole("button", { name: budgetBefore, exact: true }).click();
    const budget = opened(page, "Budget review");
    await budget.getByRole("spinbutton", { name: "Due within hours" }).fill("48");
    await budget.getByRole("spinbutton", { name: "Due within hours" }).press("Escape");
    await expect(
      page.getByRole("button", { name: budgetBefore.replace("72", "48"), exact: true }),
    ).toBeFocused();
    await expect(page.getByRole("region", { name: "What changes" })).toHaveText(
      /Budget review is now due within 48 hours, not 72\.$/,
    );
    await expect(save).toHaveAccessibleDescription(
      "Save a new version of the process. Cases in progress stay on their version until migrated.",
    );
    await save.click();

    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    const current = page.getByRole("region", { name: "Version 2" });
    await expect(current.getByRole("region", { name: "What changed" })).toContainText(
      "Budget review is now due within 48 hours, not 72.",
    );
    const versions = page.getByRole("list", { name: "Versions" }).getByRole("listitem");
    await expect(versions).toHaveCount(2);
    await expect(versions.nth(0)).toContainText("Version 2");
    await expect(versions.nth(0)).toContainText("Current");
    await expect(versions.nth(0)).toContainText("Open cases0");
    await expect(versions.nth(0)).toContainText(me.actor.display_name);
    await expect(versions.nth(1)).toContainText("Open cases1");

    await versions.nth(1).getByRole("link", { name: "Version 1" }).click();
    await expect(page.getByRole("region", { name: "Version 1" })).toContainText(budgetBefore);
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});
