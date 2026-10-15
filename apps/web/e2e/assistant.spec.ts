import { expect, test } from "./support/fixtures.ts";
import { axe } from "./support/page.ts";

/**
 * The assistant (ADR 0013, section 2; docs/client-architecture.md, The assistant) against the
 * running app, served by the committed replies (`fixture`): asked on a case, it answers with what
 * it cites by id, the coverage note the server wrote, and its folded work log; "Draft my reason"
 * comes back as the reader's own Draft of the decision, prefilled in the panel and labelled, and
 * nothing is decided until the reader sends it.
 */
const casePage = (caseId: string, requirement?: string) =>
  `/projects/purchasing/cases/${caseId}${requirement ? `?requirement=${requirement}` : ""}`;

test("asks about a case and reads a cited answer, its coverage, and its work log", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId));
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const panel = page.getByRole("dialog", { name: `Ask about Case ${atApproval.caseNumber}` });
  await panel
    .getByRole("textbox", { name: "Ask the assistant" })
    .fill("What does this case still need?");
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  const answer = panel.getByRole("article", { name: "Answer from the assistant" });
  await expect(answer).toContainText("Here is what I read.");
  await expect(answer.getByText(/^Based on Case \d+ at version \d+: /)).toBeVisible();
  await expect(answer.getByRole("link", { name: /^Evidence: Quote .+, version 1$/ })).toBeVisible();
  await answer.getByRole("button", { name: /^Worked for/ }).click();
  await expect(
    answer.getByText(`Read Case ${atApproval.caseNumber}`, { exact: true }),
  ).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test("drafts my reason for the outcome I chose, prefilled in the decision and still mine to send", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId, "approval"));
  const approval = page.getByRole("region", { name: "Approval" });
  await approval.getByRole("button", { name: "Draft my reason" }).click();
  await page.getByRole("menuitem", { name: "For Approve" }).click();
  await expect(page).toHaveURL(/draft=/);
  await expect(approval.getByRole("textbox", { name: "Reason" })).toHaveValue(
    /The evidence on file supports this outcome\./,
  );
  await expect(approval.getByText(/Drafted by the assistant/).first()).toBeVisible();
  // Nothing was decided: the Approval still waits on the reader.
  await expect(approval.getByRole("button", { name: "Approve" })).toBeVisible();
});
