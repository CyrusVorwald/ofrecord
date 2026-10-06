import type { CaseDetail, HistoryEntryPublic } from "@ofrecord/schemas";
import type { APIRequestContext, Page } from "@playwright/test";
import type { Page as ListPage } from "../src/lib/collections.ts";
import { api } from "./support/api.ts";
import { expect, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";

// The case page against the running app: the reader's own `get-case` sentences, deciding, and a case that moves.

const casePage = (caseId: string, requirement?: string) =>
  `/projects/purchasing/cases/${caseId}${requirement ? `?requirement=${requirement}` : ""}`;
const decideAnswer = (page: Page) =>
  page.waitForResponse(
    (r) => /\/decide$/.test(new URL(r.url()).pathname) && !r.url().includes("dry_run"),
  );
/** A requirement's row in the list, which a phone hides while a requirement is open. */
const row = (page: Page, requirement: string) =>
  page.locator(`a[href$="requirement=${requirement}"]`).last();
/** The satisfying Outcome, once the server's confirmation is read with it. */
async function confirmed(page: Page, outcome: string) {
  const button = page.getByRole("button", { name: outcome, exact: true });
  await expect(button).toHaveAccessibleDescription(/\S/);
  return button;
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
  await page.route(/\/decide$/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await page.goto(casePage(atApproval.caseId, "approval"));
  const approve = await confirmed(page, "Approve");
  const answered = decideAnswer(page);
  await approve.click();
  const sending = page.getByRole("button", { name: "Sending" });
  await expect(sending).toHaveAttribute("aria-busy", "true");
  await expect(sending).toHaveAttribute("aria-disabled", "true");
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
  const reason = page.getByRole("textbox", { name: "Reason" });
  await reason.fill("  ");
  const answered = decideAnswer(page);
  await page.getByRole("button", { name: "Reject" }).click();
  expect((await answered).status()).toBe(422);
  await expect(reason).toHaveAttribute("aria-invalid", "true");
  await expect(reason).toHaveValue("  ");
  await expect(reason).toHaveAccessibleDescription(/Reject on Approval needs a reason\./);
  const entries = await history(atApproval.approver.ctx, atApproval);
  expect(entries.filter((e) => e.requirement_id === "approval")).toEqual([]);
});

test("a concurrent decision says what changed and asks again", async ({ page, atReviews }) => {
  // The page hears nothing from the event stream, so it still shows the case as it was.
  await page.route(/\/events\/stream/, (route) => route.abort());
  await page.goto(casePage(atReviews.caseId, "budget"));
  const reason = page.getByRole("textbox", { name: "Reason" });
  await reason.fill("Within budget.");
  const approve = await confirmed(page, "Approve");
  await api(atReviews.reviewer.ctx).post(`${atReviews.casePath}/decide`, {
    requirement_id: "legal",
    outcome: "Approve",
  });

  const conflict = decideAnswer(page);
  await approve.click();
  expect((await conflict).status()).toBe(409);
  const notice = page.getByRole("status").filter({ hasText: "Check the case and decide again." });
  await expect(notice).toContainText("Legal review");
  await expect(reason).toHaveValue("Within budget.");

  const recorded = decideAnswer(page);
  await page.getByRole("button", { name: "Approve", exact: true }).click();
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
  const reason = page.getByRole("textbox", { name: "Reason" });
  await reason.fill("Still thinking");
  await expect(row(page, "legal")).toContainText("Waiting on you");
  await api(atReviews.reviewer.ctx).post(`${atReviews.casePath}/decide`, {
    requirement_id: "legal",
    outcome: "Approve",
  });
  await expect(row(page, "legal")).toContainText("Satisfied");
  await expect(reason).toHaveValue("Still thinking");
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
  const focusedText = () => page.evaluate(() => document.activeElement?.textContent ?? "");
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
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
});
