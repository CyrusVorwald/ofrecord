import { expect, onlyWorkOn, test } from "./support/fixtures.ts";
import { inboxRow } from "./support/work.ts";

/**
 * Two people decide the same Approval at once (exploratory X-S2). The tab that loses gets 409 and
 * the server's conflict (docs/client-architecture.md: a conflict shows the server's message and its
 * changes over the case as it now stands), and is told so even though the case it brings back no
 * longer asks it, so the decision panel has gone.
 */
test("the tab that loses a race is told its decision was not sent", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The split pane is a desktop layout.");
  const other = await page.context().newPage();
  for (const p of [page, other]) {
    await onlyWorkOn(p, atApproval.caseId);
    await p.goto("/work");
    await inboxRow(p, atApproval.caseNumber).click();
    const approve = p.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toHaveAccessibleDescription(/\S/);
  }
  // The other tab wins; this one, not yet told by the stream, presses at once.
  await page.route(/events\/stream/, (route) => route.abort());
  await other.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(other.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
  const lost = page.waitForResponse((r) => /\/decide$/.test(r.url()));
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  expect((await lost).status()).toBe(409);
  const told = page.getByRole("status").filter({ hasText: "Your Approve was not sent." });
  await expect(told).toBeVisible();
  await expect(told).toContainText("changed since you last saw it");
});
