import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { APIRequestContext, Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { openDecision, sendOf } from "./support/decide.ts";
import { expect, test } from "./support/fixtures.ts";
import { axe, isDecide } from "./support/page.ts";
import { addFile } from "./support/purchase.ts";

// The case page against the running app: the reader's own `get-case` sentences, deciding, and a case that moves.

const casePage = (caseId: string, requirement?: string) =>
  `/projects/purchasing/cases/${caseId}${requirement ? `?requirement=${requirement}` : ""}`;
const decideAnswer = (page: Page) => page.waitForResponse((r) => isDecide(r.url()));
/** A requirement's row in the list, which a phone hides while a requirement is open. */
const row = (page: Page, requirement: string) =>
  page.locator(`a[href$="requirement=${requirement}"]`).last();
/** The satisfying Outcome, once the server's confirmation is read with it. */
async function confirmed(page: Page, outcome: string) {
  const button = page.getByRole("button", { name: outcome, exact: true });
  await expect(button).toHaveAccessibleDescription(/\S/);
  return button;
}
/** Opens the case and presses d, which opens Approval on its decision. */
async function dToApproval(page: Page, caseId: string) {
  await page.goto(casePage(caseId));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("d");
  await expect(page).toHaveURL(/requirement=approval/);
}
const read = (ctx: APIRequestContext, driven: { projectId: string; caseId: string }) =>
  api(ctx).get<CaseDetail>(`/api/v1/projects/${driven.projectId}/cases/${driven.caseId}`);
const history = async (ctx: APIRequestContext, driven: { projectId: string; caseId: string }) =>
  (
    await api(ctx).get<ListPage<HistoryEntryPublic>>(
      `/api/v1/projects/${driven.projectId}/cases/${driven.caseId}/history?limit=200`,
    )
  ).items;

test("shows the evaluation's sentences", async ({ page, atApproval }) => {
  const { evaluation, title } = await read(atApproval.approver.ctx, atApproval);
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  const shown = [
    evaluation.headline as string,
    ...evaluation.stages.filter((s) => s.status !== "complete").map((s) => s.explanation),
    ...evaluation.requirements.map((r) => r.explanation),
  ];
  expect(shown.length).toBeGreaterThan(4);
  for (const sentence of shown) {
    await expect(page.getByText(sentence, { exact: true }).first()).toBeVisible();
  }
  for (const milestone of evaluation.milestones) {
    await expect(page.getByText(milestone.explanation, { exact: true }).first()).toBeAttached();
  }
});

test("deciding shows Sending until the server confirms", async ({ page, atApproval }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/decide$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(casePage(atApproval.caseId, "approval"));
  const approve = await confirmed(page, "Approve");
  const answered = decideAnswer(page);
  await approve.click();
  const sending = page.getByRole("button", { name: "Sending" });
  await expect(sending).toHaveAttribute("aria-busy", "true");
  await expect(sending).toHaveAttribute("aria-disabled", "true");
  release();
  await answered;

  const after = await read(atApproval.approver.ctx, atApproval);
  const approval = after.evaluation.requirements.find((r) => r.id === "approval");
  await expect(
    page.getByRole("status").filter({ hasText: approval?.explanation as string }),
  ).toBeAttached();
  // The case's standing is also kept, hidden, for the one-column view of the requirement.
  await expect(
    page
      .getByText(after.evaluation.blockers[0] as string, { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  const entries = await history(atApproval.approver.ctx, atApproval);
  expect(entries.filter((e) => e.command === "decide" && e.requirement_id === "approval")).toEqual([
    expect.objectContaining({ channel: "web", actor_id: atApproval.approver.actorId }),
  ]);
});

test("a missing reason is refused at the field and the text is kept", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId, "approval"));
  await confirmed(page, "Approve");
  const layer = await openDecision(page, "Reject");
  const reason = layer.getByRole("textbox", { name: "Reason" });
  // Its dry run answers without the reason, whose words change nothing it reports. (A blank reason
  // kept unsent is forgotten once saved, so it is written just before the press.)
  const reject = await sendOf(layer, "Reject");
  await reason.fill("  ");
  const answered = decideAnswer(page);
  await reject.click();
  expect((await answered).status()).toBe(422);
  await expect(reason).toHaveAttribute("aria-invalid", "true");
  await expect(reason).toHaveValue("  ");
  await expect(reason).toHaveAccessibleDescription(/Reject on Approval needs a reason\./);
  const entries = await history(atApproval.approver.ctx, atApproval);
  expect(entries.filter((e) => e.requirement_id === "approval")).toEqual([]);
});

test("Return without a reason is refused at the reason, which takes focus", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId, "approval"));
  await confirmed(page, "Approve");
  const layer = await openDecision(page, "Return");
  const back = await sendOf(layer, "Return");
  const answered = decideAnswer(page);
  await back.click();
  expect((await answered).status()).toBe(422);
  const reason = layer.getByRole("textbox", { name: "Reason" });
  await expect(reason).toBeFocused();
  await expect(reason).toHaveAttribute("aria-invalid", "true");
  await expect(reason).toHaveAccessibleDescription(/needs a reason\./);
  const entries = await history(atApproval.approver.ctx, atApproval);
  expect(entries.filter((e) => e.requirement_id === "approval")).toEqual([]);
});

test("d goes to the decision's Approve, and 3 opens Reject's layer, sending nothing", async ({
  page,
  atApproval,
}) => {
  const decided: string[] = [];
  page.on("request", (r) => {
    if (isDecide(r.url())) {
      decided.push(r.url());
    }
  });
  await dToApproval(page, atApproval.caseId);
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeFocused();
  await page.keyboard.press("3");
  await expect(page.getByRole("dialog", { name: "Reject" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Reject", exact: true })).toBeFocused();
  await page.locator("#requirement-heading").focus();
  await page.keyboard.press("d");
  await expect(approve).toBeFocused();
  expect(decided).toEqual([]);
});

test("after d the decision and its confirmation are in view, and what waits next is one key away", async ({
  page,
  person,
  atApproval,
}) => {
  if (test.info().project.name === "desktop")
    await page.setViewportSize({ width: 1440, height: 900 });
  const admin = await person("admin");
  const name = `Expedited sign-off ${atApproval.run}`;
  await api(admin.ctx).post(`${atApproval.casePath}/add-requirement`, {
    reason: `The vendor holds this price until Friday ${atApproval.run}.`,
    requirement: {
      id: "expedited-sign-off",
      name,
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Approver" },
    },
  });
  await dToApproval(page, atApproval.caseId);
  const approve = await confirmed(page, "Approve");
  await expect(approve).toBeFocused();
  // The confirmation, which stands in for a confirm dialog, shows with the button.
  const line = page.locator("#decision [id$='-confirm']").first();
  await expect(line).toHaveText(/\S/);
  await expect(line).toBeInViewport();
  await expect(approve).toBeInViewport({ ratio: 1 });

  const answered = decideAnswer(page);
  await approve.click();
  await answered;
  const next = page.getByRole("button", { name, exact: true });
  await expect(next).toBeVisible();
  await expect(page.getByText("Next:", { exact: true })).toBeVisible();
  await page.keyboard.press("d");
  await expect(page).toHaveURL(/requirement=expedited-sign-off/);
  await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toBeFocused();
});

test("a requirement no one can act on offers its manager Reassign, which opens the reassign form", async ({
  page,
  person,
  atApproval,
}) => {
  const admin = await person("admin");
  const name = `Site report ${atApproval.run}`;
  // Asked of an App the organization has not installed, so no one is able to act on it.
  await api(admin.ctx).post(`${atApproval.casePath}/add-requirement`, {
    reason: `The vendor sends a site report first ${atApproval.run}.`,
    requirement: {
      id: "site-report",
      name,
      kind: "submission",
      satisfiedBy: { any: true },
      assignment: { app: `absent-${atApproval.run}` },
    },
  });
  // The approver may not reassign: the page says who may.
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByText(`No one is currently able to act on ${name}.`).first()).toBeVisible();
  await expect(
    page.getByText(`Someone who manages assignments in Purchasing can reassign ${name}.`),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: `Reassign ${name}` })).toHaveCount(0);

  // The administrator is offered the fix beside the sentence.
  await page.context().clearCookies();
  await page.context().addCookies((await admin.ctx.storageState()).cookies);
  await page.reload();
  const reassign = page.getByRole("button", { name: `Reassign ${name}`, exact: true });
  await reassign.click();
  await expect(page.getByRole("group", { name: "Reassign" })).toBeVisible();
});

test("a concurrent decision says what changed and asks again", async ({ page, atReviews }) => {
  // The page hears nothing from the event stream, so it still shows the case as it was.
  await page.route(/\/events\/stream/, (route) => route.abort());
  await page.goto(casePage(atReviews.caseId, "budget"));
  await confirmed(page, "Approve");
  const layer = await openDecision(page, "Add a note", page, "Approve");
  const reason = layer.getByRole("textbox", { name: "Reason" });
  await reason.fill("Within budget.");
  const approve = await sendOf(layer, "Approve");
  await api(atReviews.reviewer.ctx).post(`${atReviews.casePath}/decide`, {
    requirement_id: "legal",
    outcome: "Approve",
  });

  const conflict = decideAnswer(page);
  await approve.click();
  expect((await conflict).status()).toBe(409);
  const notice = layer
    .getByRole("status")
    .filter({ hasText: "The case changed since you last saw it." });
  await expect(notice).toContainText("Legal review");
  await expect(reason).toHaveValue("Within budget.");

  // The confirmation is asked for again over the case as it now stands, then the press sends.
  const again = await sendOf(layer, "Approve");
  const recorded = decideAnswer(page);
  await again.click();
  expect((await recorded).status()).toBe(200);
  const entries = await history(atReviews.reviewer.ctx, atReviews);
  expect(
    entries.filter((e) => e.command === "decide" && e.requirement_id === "budget"),
  ).toHaveLength(1);
});

test("a decision made elsewhere appears without a reload", async ({
  page,
  atReviews,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The list beside the panel is a wide screen's.");
  await page.goto(casePage(atReviews.caseId, "budget"));
  const layer = await openDecision(page, "Return");
  const reason = layer.getByRole("textbox", { name: "Reason" });
  await reason.fill("Still thinking");
  await expect(row(page, "legal")).toContainText("Waiting on you");
  await api(atReviews.reviewer.ctx).post(`${atReviews.casePath}/decide`, {
    requirement_id: "legal",
    outcome: "Approve",
  });
  await expect(row(page, "legal")).toContainText("Satisfied");
  await expect(reason).toHaveValue("Still thinking");
});

test("the header opens the decision with focus on Approve", async ({ page, atApproval }) => {
  await page.goto(casePage(atApproval.caseId));
  // In the header from 768 px, and on a phone in the bar at the bottom of the screen.
  const decide = page.getByRole("button", { name: "Decide on Approval" });
  await expect(decide).toBeVisible();
  await expect(decide).toBeInViewport();
  const decided: string[] = [];
  page.on("request", (r) => {
    if (isDecide(r.url())) {
      decided.push(r.url());
    }
  });
  await decide.click();
  await expect(page).toHaveURL(/requirement=approval/);
  await expect(await confirmed(page, "Approve")).toBeFocused();
  await expect(decide).toHaveCount(0);
  // It opens the decision and sends none.
  expect(decided).toEqual([]);
});

test("an assignment can be completed with the keyboard alone", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Keyboard use is judged on the desktop.");
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const tabTo = async (matches: () => Promise<boolean>) => {
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press("Tab");
      if (await matches()) return;
    }
    throw new Error("Tab never reached the control.");
  };
  // What the focused control reads, not the labels a steady button keeps hidden for its width.
  const focusedText = () =>
    page.evaluate(() => (document.activeElement as HTMLElement | null)?.innerText ?? "");
  await tabTo(async () => (await focusedText()).startsWith("Quote and justification"));
  await page.keyboard.press("End");
  await expect(page.getByRole("link", { name: /^Approval/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/requirement=approval/);
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeFocused();
  await confirmed(page, "Approve");
  await tabTo(async () => (await focusedText()) === "Approve");
  const answered = decideAnswer(page);
  await page.keyboard.press("Enter");
  expect((await answered).status()).toBe(200);
  await expect(page.getByRole("heading", { level: 2, name: "Approval" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/requirement=/);
  await expect(page.getByRole("link", { name: /^Approval/ })).toBeFocused();
});

test("j moves through the requirements from the page as it loads", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Keyboard use is judged on the desktop.");
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const rows = page.locator('a[id^="requirement-"]');
  await page.keyboard.press("j");
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("j");
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press("k");
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("link", { name: /^Approval/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/requirement=approval/);
});

test("passes an accessibility scan with a requirement open", async ({ page, atApproval }) => {
  await page.goto(casePage(atApproval.caseId, "approval"));
  await confirmed(page, "Approve");
  expect(await axe(page)).toEqual([]);
});

test("the case's crumb closes the requirement onto its row", async ({ page, atReviews }) => {
  await page.goto(casePage(atReviews.caseId, "budget"));
  await confirmed(page, "Approve");
  const crumb = page.getByRole("link", { name: `Case ${atReviews.caseNumber}`, exact: true });
  await crumb.focus();
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(/requirement=/);
  await expect(page.locator("#requirement-budget")).toBeFocused();
});

test("a decision whose document changed is reconfirmed in one press, its confirmation shown first", async ({
  page,
  signedIn,
  atReviews,
  origin,
}) => {
  const requester = await signedIn("requester");
  // A second version of the submitted quote, added toward the submission, asks it to reconfirm.
  const evidence = await api(requester.ctx).get<
    ListPage<{ document_id: string | null; document_type_slug: string | null }>
  >(`${atReviews.casePath}/evidence?limit=200`);
  const quote = evidence.items.find((e) => e.document_type_slug === "quote");
  await addFile({
    ...atReviews,
    requester: requester.ctx,
    baseURL: origin,
    type: "quote",
    name: "Quote",
    fileName: `quote-${atReviews.run}-2.txt`,
    contentType: "text/plain",
    bytes: Buffer.from(`The quote's second version ${atReviews.run}.\n`),
    requirementId: "documents",
    documentId: quote?.document_id ?? "",
  });

  await page.goto(casePage(atReviews.caseId, "documents"));
  const reconfirm = page.getByRole("button", { name: "Reconfirm", exact: true });
  await expect(reconfirm).toHaveAccessibleDescription(/\S/);
  const answer = page.waitForResponse(
    (r) => /\/reconfirm$/.test(new URL(r.url()).pathname) && !r.url().includes("dry_run"),
  );
  await reconfirm.click();
  expect((await answer).status()).toBe(200);
  await expect(page.getByRole("button", { name: "Reconfirm", exact: true })).toHaveCount(0);
  const entries = await history(requester.ctx, atReviews);
  expect(entries.filter((e) => e.command === "reconfirm")).toHaveLength(1);
});

test("on a phone the tab strip starts at its first tab and the Decide bar hides no row that has focus", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "phone", "The strip and the bar are a phone's.");
  await page.goto(casePage(atApproval.caseId));
  // The first tab whole inside the screen, the rest past a faded edge (CP-8).
  const first = await page.getByRole("tab", { name: "Requirements" }).boundingBox();
  expect(first?.x).toBeGreaterThanOrEqual(0);
  await expect(page.getByRole("tablist")).toHaveAttribute("data-more-after", "true");
  // The last requirement row at the foot of the screen, under the bar, then given focus: it is
  // scrolled above the bar (WCAG 2.2, 2.4.11; CAS-X2).
  const bar = page.locator("[data-sticky-bar]");
  await expect(bar).toBeVisible();
  const last = page.locator(`main a[href*="requirement="]`).last();
  const at = await last.boundingBox();
  await page.setViewportSize({
    width: 390,
    height: Math.ceil((at?.y ?? 0) + (at?.height ?? 0)) + 4,
  });
  await last.evaluate((a) => {
    window.scrollTo(0, 0);
    (a as HTMLElement).focus();
  });
  const [focused, held] = [await last.boundingBox(), await bar.boundingBox()];
  expect((focused?.y ?? 0) + (focused?.height ?? 0)).toBeLessThanOrEqual(held?.y ?? 0);
});
