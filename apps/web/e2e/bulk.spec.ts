import type { Locator, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, onlyWorkOn, test } from "./support/fixtures.ts";
import { axe, phone, toast } from "./support/page.ts";
import { type DrivenCase, driveToApproval } from "./support/purchase.ts";
import type { SignedIn } from "./support/session.ts";
import { inboxRow } from "./support/work.ts";

// Selecting rows of My work and acting on all of them at once (docs/client-architecture.md,
// Selection and bulk actions): rows selected as one tinted block with no checkbox, a take and a
// release in one toast each, and N separate decisions confirmed in one panel, one of them refused
// for a change underneath and left selected.

interface Fixtures {
  person: (username: string) => Promise<SignedIn>;
  signedIn: (username: string) => Promise<SignedIn & { page: Page }>;
  origin: string;
}

/** Three purchase requests at their Approval, open to the approver, who reads the page. */
async function threeAtApproval({ person, signedIn, origin }: Fixtures) {
  const [requester, reviewer] = [await person("requester"), await person("reviewer")];
  const approver = await signedIn("approver");
  const cases: DrivenCase[] = [];
  for (let i = 0; i < 3; i++)
    cases.push(
      await driveToApproval({
        requester: requester.ctx,
        reviewer: reviewer.ctx,
        marker: marker(),
        baseURL: origin,
      }),
    );
  return { approver, cases };
}

/** Whether a row's link is drawn selected, in the tinted block. */
const expectSelected = (row: Locator) => expect(row).toHaveAttribute("data-selected", "true");

/**
 * Selects `rows`: with X on each in turn from the keyboard; on a phone, each from its menu by a
 * long press.
 */
async function select(page: Page, rows: Locator[]) {
  for (const row of rows) {
    if (phone(page)) {
      await row.click({ button: "right" });
      await page
        .getByRole("menu")
        .getByRole("menuitem", { name: /^Select/ })
        .click();
    } else {
      await row.focus();
      await page.keyboard.press("x");
    }
  }
  for (const row of rows) await expectSelected(row);
}

const bar = (page: Page) => page.getByRole("region", { name: "Selected rows" });

test("a press with Shift extends the selection to a row, selects no text, and draws no checkbox", async ({
  page,
  person,
  signedIn,
  origin,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "A phone selects by a long press.");
  const { cases } = await threeAtApproval({ person, signedIn, origin });
  await onlyWorkOn(
    page,
    cases.map((c) => c.caseId),
  );
  await page.goto("/work");
  const rows = cases.map((c) => inboxRow(page, c.caseNumber));
  for (const row of rows) await expect(row).toBeVisible();
  const [first, , last] = rows as [Locator, Locator, Locator];
  await first.focus();
  await page.keyboard.press("x");
  await expect(bar(page)).toHaveCount(0);
  await last.click({ modifiers: ["Shift"] });
  for (const row of rows) await expectSelected(row);
  await expect(bar(page)).toContainText("3 selected");
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  await expect(
    page.getByRole("region", { name: "Waiting on you" }).getByRole("checkbox"),
  ).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
});

test("rows taken stay selected, as Linear's do, so Release can follow on the same rows", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  const { cases } = await threeAtApproval({ person, signedIn, origin });
  await onlyWorkOn(
    page,
    cases.map((c) => c.caseId),
  );
  await page.goto("/work");
  const rows = cases.map((c) => inboxRow(page, c.caseNumber));
  for (const row of rows) await expect(row).toBeVisible();
  await select(page, rows);
  await bar(page).getByRole("button", { name: /^Take/ }).click();
  await expect(toast(page, "Took 3 cases.")).toBeVisible();
  // Each row's assignment is new once taken; the selection holds the rows by what waits.
  await expect(page.getByRole("img", { name: "Taken by you" })).toHaveCount(3);
  await expect(bar(page)).toContainText("3 selected");
  for (const row of rows) await expectSelected(row);
  await bar(page)
    .getByRole("button", { name: /^Release/ })
    .click();
  await expect(toast(page, "Released 3 cases.")).toBeVisible();
  await expect(bar(page)).toContainText("3 selected");
  await bar(page).getByRole("button", { name: "Clear the selection" }).click();
  await expect(bar(page)).toHaveCount(0);
});

test("Decide on 3 shows each confirmation, approves each case, and all three leave My work", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  const { approver, cases } = await threeAtApproval({ person, signedIn, origin });
  await onlyWorkOn(
    page,
    cases.map((c) => c.caseId),
  );
  await page.goto("/work");
  const rows = cases.map((c) => inboxRow(page, c.caseNumber));
  for (const row of rows) await expect(row).toBeVisible();
  await select(page, rows);
  if (phone(page))
    await bar(page)
      .getByRole("button", { name: /^Decide on 3/ })
      .click();
  else await page.keyboard.press("d");

  const panel = page.getByRole("dialog", { name: "Decide on 3 cases" });
  await expect(panel).toBeVisible();
  // The server's own confirmation of each case's decision, as it would send it.
  const confirmations = await Promise.all(
    cases.map(
      async (c) =>
        (
          await api(approver.ctx).post<{ confirmation: string }>(
            `${c.casePath}/decide?dry_run=true`,
            { requirement_id: "approval", outcome: "Approve" },
          )
        ).confirmation,
    ),
  );
  const listed = panel.getByRole("region", { name: "Cases to decide on" }).getByRole("listitem");
  for (const [index, c] of cases.entries()) {
    const item = listed.filter({ hasText: `Case ${c.caseNumber}` });
    await expect(item).toContainText(confirmations[index] as string);
    await expect(item).toContainText("30,000.00 USD");
  }
  expect(await axe(page)).toEqual([]);
  const approve = panel.getByRole("button", { name: "Approve 3 cases" });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(panel.getByRole("status")).toHaveText("Chose Approve on 3.");
  await panel.getByRole("button", { name: "Done" }).click();
  for (const row of rows) await expect(row).toHaveCount(0);
  await expect(page.getByText("Nothing is waiting on you")).toBeVisible();

  // Each is its own decision, recorded under the approver's name.
  for (const c of cases) {
    const detail = await api(approver.ctx).get<{
      evaluation: { requirements: { id: string; status: string }[] };
    }>(c.casePath);
    expect(detail.evaluation.requirements.find((r) => r.id === "approval")?.status).toBe(
      "satisfied",
    );
  }
});

test("a case changed underneath is refused with what changed, and stays selected", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  const { cases } = await threeAtApproval({ person, signedIn, origin });
  // The page does not hear of the change, as when it lands between the look and the press.
  await page.route(/\/api\/v1\/(events\/stream|sync\/delta)/, (route) => route.abort());
  await onlyWorkOn(
    page,
    cases.map((c) => c.caseId),
  );
  await page.goto("/work");
  const rows = cases.map((c) => inboxRow(page, c.caseNumber));
  for (const row of rows) await expect(row).toBeVisible();
  await select(page, rows);
  await bar(page)
    .getByRole("button", { name: /^Decide on 3/ })
    .click();
  const panel = page.getByRole("dialog", { name: "Decide on 3 cases" });
  const approve = panel.getByRole("button", { name: "Approve 3 cases" });
  await expect(approve).toBeEnabled();

  // The second case changes after its confirmation was shown: an administrator adds a requirement.
  const changed = cases[1] as DrivenCase;
  const admin = await person("admin");
  await api(admin.ctx).post(`${changed.casePath}/add-requirement`, {
    reason: `A second look ${marker()}.`,
    requirement: {
      id: "second-look",
      name: "Second look",
      kind: "review",
      satisfiedBy: { any: true },
      assignment: { role: "Finance" },
    },
  });
  await approve.click();
  // With the delta blocked, each decision settles only once its own change is given up on, two
  // seconds after its answer (ECHO_MS, src/lib/sync.ts); a loaded server takes seconds to answer
  // three decisions at once, so the default five seconds is not enough.
  await expect(panel.getByRole("status").filter({ hasText: /needs a look/ })).toHaveText(
    "Chose Approve on 2. 1 needs a look.",
    { timeout: 15_000 },
  );
  const refused = panel
    .getByRole("region", { name: "Cases to decide on" })
    .getByRole("listitem")
    .filter({ hasText: `Case ${changed.caseNumber}` });
  await expect(refused.getByRole("status")).toContainText(
    "The case changed since you last saw it.",
  );
  await expect(refused.getByRole("status")).toContainText("Second look");
  await panel.getByRole("button", { name: "Done" }).click();

  // The two approved leave My work; the one refused stays, still selected.
  await expect(rows[0] as Locator).toHaveCount(0);
  await expect(rows[2] as Locator).toHaveCount(0);
  await expect(rows[1] as Locator).toBeVisible();
  await expectSelected(rows[1] as Locator);
  // One row selected is only tinted: the bar shows from two.
  await expect(bar(page)).toHaveCount(0);
});
