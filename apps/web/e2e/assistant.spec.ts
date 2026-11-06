import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { openDecision, sendOf } from "./support/decide.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone } from "./support/page.ts";
import { countPresses } from "./support/presses.ts";
import { expectStill } from "./support/stability.ts";

/**
 * The assistant (ADR 0013, section 2; docs/client/assistant.md, The assistant) against the
 * running app, served by the committed replies (`fixture`): asked on a case, it answers with what
 * it cites by id, the coverage note the server wrote, and its folded work log; "Draft my reason"
 * comes back as the reader's own Draft of the decision, prefilled in the panel and labelled, and
 * nothing is decided until the reader sends it.
 */
const casePage = (caseId: string, requirement?: string) =>
  `/projects/purchasing/cases/${caseId}${requirement ? `?requirement=${requirement}` : ""}`;

/** Opens Ask on the page: a pane beside the case from 768 px, a sheet over it on a phone. */
async function openAsk(page: Page, caseNumber: number) {
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  const name = `Ask about Case ${caseNumber}`;
  return page.getByRole("complementary", { name }).or(page.getByRole("dialog", { name }));
}

test("asks about a case and reads a cited answer, its coverage, and its work log", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId));
  const panel = await openAsk(page, atApproval.caseNumber);
  // An empty conversation offers questions from the case (CMP-11); one press fills the box, held
  // still, and nothing is asked until Ask. The approval waits on this reader.
  const offered = panel.getByRole("list", { name: "Suggested questions" });
  await expect(offered.getByRole("button")).toHaveText([
    "Summarize this case.",
    "What should I check before I decide?",
    "What does this case still need?",
  ]);
  const starter = offered.getByRole("button", { name: "What does this case still need?" });
  // Held still once the case page around it has settled: its parts arrive on their own reads.
  for (const act of ["hover", "focus"] as const)
    await expect(async () => expectStill(page, starter, act)).toPass();
  await expectStill(page, starter, "press");
  const box = panel.getByRole("textbox", { name: "Ask the assistant" });
  await expect(box).toHaveValue("What does this case still need?");
  await expect(box).toBeFocused();
  await expect(panel.getByRole("article", { name: "Answer from the assistant" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  // Followed as it is written, then the stored answer with its citations.
  const answer = panel.getByRole("article", { name: "Answer from the assistant" });
  await expect(answer.getByText(/^Based on Case \d+ at version \d+: /)).toBeVisible();
  // It answers the question with what it is about, cited, never a list of what it read, and no
  // tool's name or id reaches the reader (clarity critique, shell).
  await expect(answer.getByRole("link").first()).toBeVisible();
  await expect(answer).not.toContainText("Here is what I read");
  await expect(answer).not.toContainText("get-rendition");
  await expect(answer).not.toContainText("document_version_id");
  await answer.getByRole("button", { name: /^Worked for/ }).click();
  await expect(
    answer.getByText(`Read Case ${atApproval.caseNumber}`, { exact: true }),
  ).toBeVisible();
  await expectNoAxeViolations(page);
});

test("Ask, a typed question and Enter: 2 presses and the typing, with focus in the field and names, not markup", async ({
  page,
  atApproval,
  person,
}) => {
  // A mention on the case, which the answer's sources read as a name (daily walkthrough D-18).
  const requester = await person("requester");
  await api(requester.ctx).post("/api/v1/comments", {
    case_id: atApproval.caseId,
    body: `@[Ada Approver](actor:${atApproval.approver.actorId}) is this the only quote?`,
  });
  await page.goto(casePage(atApproval.caseId));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const presses = await countPresses(page, async () => {
    const panel = await openAsk(page, atApproval.caseNumber);
    const box = panel.getByRole("textbox", { name: "Ask the assistant" });
    await expect(box).toBeFocused();
    await box.pressSequentially("What is missing?");
    // On a touch screen Enter adds a line and Ask sends, as Slack's phone app (review S9).
    if (phone(page)) await panel.getByRole("button", { name: "Ask", exact: true }).click();
    else await page.keyboard.press("Enter");
    await expect(panel.getByRole("article", { name: "Answer from the assistant" })).toBeVisible();
    await expect(panel).not.toContainText("actor:");
  });
  expect(presses.total).toBeLessThanOrEqual(2);
});

// Ask stays beside the reader within the case, as Granola's chat sits on every note: open on the
// case, it is still open on one of its pages, and the case's tabs beside it are never clipped.
test("the assistant stays open from the case to its page, and the tabs beside it stay whole", async ({
  page,
  atApproval,
  person,
}) => {
  test.skip(test.info().project.name !== "desktop", "The pane sits beside the case from 768 px.");
  const requester = await person("requester");
  const { id } = await api(requester.ctx).post<{ id: string }>(
    `/api/v1/projects/${atApproval.projectId}/cases/${atApproval.caseId}/pages`,
    { kind: "memo", title: "Memo" },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(casePage(atApproval.caseId));
  const panel = await openAsk(page, atApproval.caseNumber);
  await expect(panel).toBeVisible();
  // Every tab is whole beside the pane: the record folds under the case instead.
  const tabs = page.getByRole("tablist");
  const box = await tabs.boundingBox();
  for (const tab of await tabs.getByRole("tab").all()) {
    const t = await tab.boundingBox();
    expect(t && box && t.x >= box.x - 1 && t.x + t.width <= box.x + box.width + 1).toBe(true);
  }
  await page.goto(`${casePage(atApproval.caseId)}/pages/${id}`);
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "Ask", exact: true }).first().click();
  await expect(panel).toBeHidden();
});

test("drafts my reason for the outcome I chose, prefilled in the decision and still mine to send", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId, "approval"));
  const approval = page.getByRole("region", { name: "Approval" });
  await approval.getByRole("button", { name: "Draft my reason" }).click();
  await page.getByRole("menuitem", { name: "For Approve" }).click();
  // The reason streams in before the Draft is made, so this waits on the whole turn.
  await expect(page).toHaveURL(/draft=/, { timeout: 20_000 });
  await expect(approval.getByText(/Drafted by the assistant/).first()).toBeVisible();
  // Nothing was decided: the Approval still waits on the reader. The drafted reason is shown
  // before it is sent: Approve opens its layer with it.
  const layer = await openDecision(page, "Approve", approval);
  await expect(layer.getByRole("textbox", { name: "Reason" })).toHaveValue(
    /The evidence on file supports this outcome\./,
  );
  // Sent unedited, it is the Draft as the page showed it, never "changed since" (IN-3).
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET" && /\/drafts\//.test(r.url())) sent.push(`${r.method()} ${r.url()}`);
  });
  await (await sendOf(layer, "Approve")).click();
  await expect(page.getByText(/You chose Approve/).first()).toBeAttached();
  await expect(page.getByText("This draft changed since the page showed it.")).toHaveCount(0);
  // Unchanged, it was sent as the drafter's, with no edit stored first.
  expect(sent.filter((r) => r.startsWith("PATCH"))).toEqual([]);
});
