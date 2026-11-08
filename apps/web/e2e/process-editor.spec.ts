import type { Locator } from "@playwright/test";
import { api } from "./support/api.ts";
import { processIdOf, savedVersion, untilKept } from "./support/drafts.ts";
import {
  add,
  addRequirement,
  choose,
  closed,
  openCard,
  opened,
  processChecks,
  toStack,
  unfold,
} from "./support/editor.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, modifier, openPalette } from "./support/page.ts";
import { cleanUp, projectWithTemplate } from "./support/projects.ts";
import { startPurchase } from "./support/purchase.ts";

// The process editor against the running app, each test in a project of its own, so the shared
// Purchasing process never gains a version under parallel workers.

const holds = "Every approved case passes Legal review.";

test(
  "criterion 1: an administrator builds parallel reviews, a separation-of-duties rule, and a mandatory review, and the report names the milestone that bypasses it",
  { tag: "@desktop" },
  async ({ page, signedIn }, testInfo) => {
    // The editor's walk is on the desktop.
    const admin = await signedIn("admin");
    const run = marker();
    const { slug } = await projectWithTemplate(admin.ctx, `Criterion ${run}`);
    const checks = processChecks(page);
    try {
      await page.goto(`/settings/projects/${slug}`);
      await page.getByRole("button", { name: "New process" }).click();
      const form = page.getByRole("form", { name: "New process" });
      await form.getByRole("textbox", { name: "Name" }).fill(`Purchase approval ${run}`);
      // The address and what its cases are about wait under More (A6, A9).
      await form.getByRole("button", { name: "More" }).click();
      await expect(form.getByRole("textbox", { name: "Address" })).toHaveValue(
        `purchase-approval-${run}`,
      );
      await form
        .getByRole("combobox", { name: "Its cases are about" })
        .selectOption({ label: "Purchase request" });
      await form.getByRole("button", { name: "Create process" }).click();
      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-approval-${run}/edit`);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Purchase approval ${run}`);

      // The intake is the stack's first card (AU-7).
      await page.getByRole("button", { name: /^Intake: / }).click();
      await page.getByRole("combobox", { name: "Intake form" }).selectOption({
        label: "Purchase request",
      });
      await addRequirement(page, "Quote", "Submission", "Requester");
      // A step added runs after the one above it (A12): Budget review waits for the Quote.
      const budget = await addRequirement(page, "Budget review", "Review", "Finance");
      await expect(budget.getByRole("button", { name: "Remove Quote" })).toBeVisible();
      // Two reviews that wait only for the submission: the parallel reviews.
      const legal = await addRequirement(page, "Legal review", "Review", "Legal");
      await legal.getByRole("checkbox", { name: "Mandatory" }).check();
      await legal.getByRole("checkbox", { name: "At the same time as Budget review" }).check();
      await expect(legal.getByRole("button", { name: "Remove Quote" })).toBeVisible();

      // Legal review is left out of what Reviewed requires.
      const reviewed = await add(page, "Add milestone", "Unnamed milestone", "Reviewed");
      await choose(page, reviewed, "Requires", "Quote", "Budget review");
      // The separation-of-duties rule.
      const approval = await addRequirement(page, "Approval", "Approval", "Approver");
      // It waits for Reviewed alone, not the reviews above it.
      await approval.getByRole("button", { name: "Remove Budget review" }).click();
      await approval.getByRole("button", { name: "Remove Legal review" }).click();
      await choose(page, approval, "Waits for", "Reviewed");
      await choose(page, approval, "Different decider from", "Quote");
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
        ["Quote", "Review"],
        ["Budget review", "Review"],
        ["Legal review", "Review"],
        ["Approval", "Decision"],
      ] as const) {
        await openCard(page, name);
        await (await unfold(opened(page, name)))
          .getByRole("combobox", { name: "Stage" })
          .selectOption({
            label: stage,
          });
      }

      // The report is in the rail, under the open card's panel: a press away.
      await toStack(page);
      const report = page.getByRole("region", { name: "Verification report" });
      const save = page.getByRole("button", { name: "Publish version 1" });
      const bypass = await checks.finding("mandatory-bypass", "Legal review");
      await expect(report).toContainText(bypass);
      await expect(save).toHaveAttribute("aria-disabled", "true");
      await testInfo.attach("report", { body: await report.innerText() });

      await report.getByRole("button", { name: bypass }).click();
      await expect(
        opened(page, "Legal review").getByRole("textbox", { name: "Name" }),
      ).toBeFocused();

      await openCard(page, "Reviewed");
      await choose(page, opened(page, "Reviewed"), "Requires", "Legal review");
      await toStack(page);
      await expect(report).not.toContainText(bypass);
      await expect(save).not.toHaveAttribute("aria-disabled", "true");
      await save.click();

      await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-approval-${run}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
      const version = page.getByRole("region", { name: "Version 1" });
      await expect(version).toContainText(holds);
      // Separation of duties is counted against today's members, not left unverified (AU-8): each
      // separated review or approval is dated as too few to decide, or noted as naming no fallback.
      const saved = await savedVersion(admin.ctx, slug, `purchase-approval-${run}`);
      expect(saved.verification_report.findings.map((f) => f.code)).not.toContain("sod-unverified");
      await expect(version).toContainText(
        /As of \d+ \w+ \d{4}, .* may be left with no one to decide it|names no fallback: if /,
      );
    } finally {
      await cleanUp(admin.ctx, undefined, slug);
    }
  },
);

test("an administrator edits the purchase request, sees a bypass appear and survive a reload, fixes it, and saves version 2 while a case stays on version 1", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const calls = api(admin.ctx);
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Editing ${run}`);
  const checks = processChecks(page);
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
    await page.getByRole("link", { name: "Edit", exact: true }).press("Enter");
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeFocused();

    // Budget review's card says the engine's sentence for it, as version 1 was saved with it.
    const budgetBefore = (await savedVersion(admin.ctx, slug)).sentences.requirements
      .budget as string;
    expect(budgetBefore).toContain("due within 72 hours");
    await expect(page.getByRole("button", { name: budgetBefore, exact: true })).toBeVisible();
    const report = page.getByRole("region", { name: "Verification report" });
    const save = page.getByRole("button", { name: "Publish version 2" });
    await openCard(page, "Reviewed");
    await opened(page, "Reviewed").getByRole("button", { name: "Remove Legal review" }).click();
    await toStack(page);
    const bypass = await checks.finding("mandatory-bypass", "Legal review");
    await expect(report).toContainText(bypass);
    await expect(save).toHaveAttribute("aria-disabled", "true");

    // The draft is kept on the server for its writer (AU-11), not in this browser: once kept, a
    // cleared browser reloads it.
    await untilKept(admin.ctx, `process_id=${await processIdOf(admin.ctx, slug)}`);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(report).toContainText(bypass);
    await expect(page.getByRole("button", { name: "Discard changes" })).toBeVisible();

    await openCard(page, "Reviewed");
    await choose(page, opened(page, "Reviewed"), "Requires", "Legal review");
    await toStack(page);
    await expect(report).not.toContainText(bypass);

    await page.getByRole("button", { name: budgetBefore, exact: true }).click();
    const budget = opened(page, "Budget review");
    await budget.getByRole("spinbutton", { name: "Due within hours" }).fill("48");
    await budget.getByRole("spinbutton", { name: "Due within hours" }).press("Escape");
    const budgetAfter = await checks.until(
      ({ sentences }) =>
        [sentences.requirements.budget].find((said) => said?.includes("due within 48 hours")),
      "Budget review due within 48 hours",
    );
    await expect(page.getByRole("button", { name: budgetAfter, exact: true })).toBeFocused();
    await expect(page.getByRole("region", { name: "What changes" })).toHaveText(
      /Budget review is now due within 48 hours, not 72\.$/,
    );
    await expect(save).not.toHaveAttribute("aria-describedby");
    await save.click();

    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    // The page opens on the process (AU-6); what each version changed is under Versions.
    await expect(page.getByRole("region", { name: "Version 2" })).toBeVisible();
    await page
      .getByRole("navigation", { name: "Process" })
      .getByRole("link", { name: "Versions" })
      .click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/versions`);
    const list = page.getByRole("list", { name: "Versions" });
    await expect(list).toContainText("Budget review is now due within 48 hours, not 72.");
    const versions = list.locator(":scope > li");
    await expect(versions).toHaveCount(2);
    await expect(versions.nth(0)).toContainText("Version 2");
    await expect(versions.nth(0)).toContainText("Current");
    await expect(versions.nth(0)).toContainText("Open cases0");
    await expect(versions.nth(0)).toContainText(me.actor.display_name);
    await expect(versions.nth(1)).toContainText("Open cases1");

    await versions.nth(1).getByRole("link", { name: "Version 1" }).click();
    await expect(page.getByRole("region", { name: "Version 1" })).toContainText(budgetBefore);

    // The palette's Edit process lands on the editor's name, as the link does.
    await page.goBack();
    await expect(page.getByRole("list", { name: "Versions" })).toBeVisible();
    await openPalette(page);
    await page.getByRole("option", { name: "Edit process" }).click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeFocused();
  } finally {
    await cleanUp(admin.ctx, started?.casePath, slug);
  }
});

test("a read-only version page passes axe, its scrolling region reached by keyboard", {
  tag: "@desktop",
}, async ({ page, signedIn }) => {
  // The page scrolls in a region of its own from 768 px.
  await signedIn("requester");
  await page.goto("/projects/purchasing/processes/purchase-request/versions/1");
  await expect(page.getByRole("heading", { level: 2, name: "Version 1" })).toBeVisible();
  await expectNoAxeViolations(page);
});

test("criterion A1: an author attaches a check to a form, a document type, and a requirement, is told a check cannot decide a review, and sees what it sends", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const run = marker();
  const { slug } = await projectWithTemplate(admin.ctx, `Checks ${run}`);
  const checks = processChecks(page);
  /** Adds a check with Add check in `stack`, names it, asks `question`, and closes it. */
  const addCheck = async (stack: Locator, name: string, question: string) => {
    await stack.getByRole("button", { name: "Add check" }).click();
    const field = opened(page, "Unnamed check").getByRole("textbox", { name: "Name" });
    await expect(field).toBeFocused();
    await field.fill(name);
    const check = opened(page, name);
    await check.getByRole("textbox", { name: "Question" }).fill(question);
    return check;
  };
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    // The intake form's checks in the intake's card (AU-7), and a document type's under Documents.
    await page.getByRole("button", { name: /^Intake: / }).click();
    const intake = page.getByRole("group", { name: "Checks on the intake form" });
    await addCheck(intake, "Reason given", "Does the reason say why?");
    await page.keyboard.press("Escape");
    await expect(intake.getByRole("button", { name: /^Reason given Advise/ })).toBeFocused();
    await toStack(page);
    const quote = page
      .getByRole("region", { name: "Documents" })
      .getByRole("group", { name: "Quote", exact: true });
    await addCheck(quote, "Quote dated", "Is the quote dated?");
    await page.keyboard.press("Escape");
    await expect(quote.getByRole("button", { name: /^Quote dated Advise/ })).toBeFocused();

    await openCard(page, "Budget review");
    const check = await addCheck(
      await unfold(opened(page, "Budget review")),
      "Within budget",
      "Is the amount within budget?",
    );
    // The fact, named apart from the intake form's field of the same name.
    await choose(page, check, "Reads", "Amount (attribute)");
    await check.getByRole("combobox", { name: "Setting" }).selectOption({ label: "Decide" });

    // The engine's findings on the check, as the editor's check of the draft answers them.
    const decides = await checks.finding("check-decides-judgement", "Within budget");
    const sends = await checks.finding("check-reads", "Within budget");
    expect(sends).toContain("Amount");
    // The open card's findings follow its fields, ok ones included.
    const card = opened(page, "Budget review");
    await expect(card.getByText(decides)).toBeVisible();
    await expect(card.getByText(sends)).toBeVisible();
    // Under the card's sheet on a phone, so found hidden there.
    await expect(
      page.getByRole("button", { name: "Publish version 2", includeHidden: true }),
    ).toHaveAccessibleDescription(/Fix the blocking findings to publish\.$/);
    await expectNoAxeViolations(page);

    // Closed, the report reaches the check through its requirement, focus on its name.
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(closed(page, "Budget review")).toBeFocused();
    await page
      .getByRole("region", { name: "Verification report" })
      .getByRole("button", { name: decides })
      .click();
    await expect(
      opened(page, "Within budget").getByRole("textbox", { name: "Name" }),
    ).toBeFocused();

    await check.getByRole("combobox", { name: "Setting" }).selectOption({ label: "Advise" });
    await expect(card.getByText(decides)).toHaveCount(0);
    await expect(card.getByText(sends)).toBeVisible();

    await toStack(page);
    await page.getByRole("button", { name: "Discard changes" }).click();
    await page
      .getByRole("alertdialog", { name: "Discard changes?" })
      .getByRole("button", { name: "Discard changes" })
      .click();
    await expect(page).toHaveURL(`/projects/${slug}/processes/purchase-request`);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("the process page's Health tab shows each check's figures and the process's health once a case has run", async ({
  page,
  // For its effect alone: a case that ran, whose checks the Health tab scores.
  atApproval: _ran,
}) => {
  // The figures are the Health tab's (AU-6).
  await page.goto("/projects/purchasing/processes/purchase-request/health");
  // The reviews reached Reviewed, which accepts the quote's submission, so its checks are scored.
  const checks = page.getByRole("region", { name: "Check accuracy" }).getByRole("list", {
    name: "Checks",
  });
  const quote = checks.getByRole("listitem").filter({
    has: page.getByRole("heading", { name: "Vendor on quote" }),
  });
  await expect(quote.getByText("Accuracy", { exact: true }).locator("xpath=..")).toContainText(
    /\d+%/,
  );
  const health = page.getByRole("region", { name: "Process health" });
  const decisions = page.getByRole("region", { name: "How decisions are going" });
  await expect(
    decisions.getByRole("rowheader", { name: "Review and approval decisions" }),
  ).toBeVisible();
  await expect(
    health.getByRole("list", { name: "Steps" }).getByRole("heading", { name: "Quote" }),
  ).toBeVisible();
  await expectNoAxeViolations(page);
});

test("the editor's Remove is said with Undo, which brings the requirement back so nothing is left to save, Cmd or Ctrl with Z and Shift undo and redo, and \"?\" lists the stack's keys", async ({
  page,
  signedIn,
}) => {
  const admin = await signedIn("admin");
  const { slug } = await projectWithTemplate(admin.ctx, `Undo ${marker()}`);
  try {
    await page.goto(`/projects/${slug}/processes/purchase-request/edit`);
    await expect(page.locator("#editor-heading")).toBeVisible();
    // Under the card's sheet on a phone, so found hidden there.
    const save = page.getByRole("button", { name: "Publish version 2", includeHidden: true });
    const legal = page.getByRole("button", { name: /^Legal review: / });
    await legal.click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(legal).toHaveCount(0);
    const toast = page.getByRole("dialog", { name: "Removed Legal review" });
    await toast.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByRole("dialog", { name: "Undone: Removed Legal review" })).toBeVisible();
    // Its row comes back, focused; its card closed as it was removed.
    await expect(legal).toBeFocused();
    await expect(save).toHaveAccessibleDescription(/No changes to publish\.$/);
    // The keys: undo and redo outside a field, as Linear's are.
    await legal.click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(legal).toHaveCount(0);
    await page.locator("#editor-heading").focus();
    const mod = await modifier(page);
    await page.keyboard.press(`${mod}+z`);
    await expect(legal).toBeVisible();
    await page.locator("#editor-heading").focus();
    await page.keyboard.press(`${mod}+Shift+z`);
    await expect(legal).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: "Redone: Removed Legal review" })).toBeVisible();
    // The help lists the stack's own keys and the draft's undo under On this page; nothing is
    // left to redo, so Redo is not listed, as the help lists the keys that work now.
    await page.locator("#editor-heading").focus();
    await page.keyboard.press("?");
    const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(help.getByText("Redo", { exact: true })).toHaveCount(0);
    for (const line of ["Open card", "Close card", "Move up", "Move down", "Undo"])
      await expect(help.getByText(line, { exact: true }).first()).toBeVisible();
    await expectNoAxeViolations(page);
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});
