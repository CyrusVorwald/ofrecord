import type { Locator, Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { organizationSlug } from "./support/env.ts";
import { test as base, expect, marker, onlyWorkOn } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone, toast } from "./support/page.ts";
import { type DrivenCase, driveToApproval, poolProject } from "./support/purchase.ts";
import { type SignedIn, signIn } from "./support/session.ts";
import { inboxRow } from "./support/work.ts";

// Selecting rows of My work and acting on all of them at once (docs/client-architecture.md,
// Selection and bulk actions): rows selected as one tinted block with no checkbox, a take and a
// release in one toast each, and N separate decisions confirmed in one panel, one of them refused
// for a change underneath and left selected.

/**
 * How long a step waits on the server's answers: three confirmations read, three takes, or three
 * decisions at once take seconds on a loaded machine, past the default five.
 */
const SERVER_MS = 15_000;

/** How long driving three cases may take, apart from the test's own timeout. */
const SETUP_MS = 120_000;

/**
 * Three purchase requests at their Approval for each test, from a worker's own supply: the
 * requester and reviewer sign in once per worker, and the next three cases are driven while a test
 * runs, so a loaded machine's seconds of uploads, document checks,
 * and reviews never come out of a test's own budget.
 */
interface Supply {
  take(): Promise<DrivenCase[]>;
}

const test = base.extend<
  { threeAtApproval: { approver: SignedIn; cases: DrivenCase[] } },
  { supply: Supply }
>({
  supply: [
    async ({ playwright }, use, workerInfo) => {
      const origin = workerInfo.project.use.baseURL;
      if (!origin) throw new Error("The e2e projects set a baseURL.");
      const [requester, reviewer, admin] = await Promise.all(
        ["requester", "reviewer", "admin"].map((who) =>
          signIn(playwright, origin, organizationSlug(), who),
        ),
      );
      // A pool of two decides their Approval, so taking them changes who is asked (only-you).
      const projectSlug = await poolProject((admin as SignedIn).ctx, marker());
      // One case after another: three at once from each of four workers is load enough to make
      // the database cut waits short.
      const three = async () => {
        const cases: DrivenCase[] = [];
        for (let i = 0; i < 3; i++)
          cases.push(
            await driveToApproval({
              requester: (requester as SignedIn).ctx,
              reviewer: (reviewer as SignedIn).ctx,
              marker: marker(),
              baseURL: origin,
              projectSlug,
            }),
          );
        return cases;
      };
      let next = three();
      // A supply no test takes, or whose driving failed, is not this worker's failure until taken.
      next.catch(() => {});
      await use({
        take: async () => {
          const taken = await next;
          next = three();
          next.catch(() => {});
          return taken;
        },
      });
      await next.catch(() => {});
      await Promise.all([requester, reviewer].map((p) => p?.ctx.dispose()));
    },
    { scope: "worker", timeout: SETUP_MS },
  ],
  threeAtApproval: [
    async ({ supply, signedIn }, use) => {
      const approver = await signedIn("approver");
      await use({ approver, cases: await supply.take() });
    },
    { timeout: SETUP_MS },
  ],
});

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

/** My work showing these cases alone, each row visible. */
async function workOn(page: Page, cases: DrivenCase[]): Promise<Locator[]> {
  await onlyWorkOn(
    page,
    cases.map((c) => c.caseId),
  );
  await page.goto("/work");
  const rows = cases.map((c) => inboxRow(page, c.caseNumber));
  for (const row of rows) await expect(row).toBeVisible();
  return rows;
}

const bar = (page: Page) => page.getByRole("region", { name: "Selected rows" });

/**
 * Includes each case in the panel's batch by hand: the fixture model finds concerns on these
 * quotes, and a case with concerns is decided with the others only once included (clarity
 * critique, decider; Ramp's "needs review").
 */
async function includeFlagged(panel: Locator, cases: readonly DrivenCase[]) {
  const flagged = panel.getByRole("region", { name: `${cases.length} cases with concerns` });
  await expect(flagged).toBeVisible({ timeout: SERVER_MS });
  for (const c of cases)
    await flagged.getByRole("checkbox", { name: `Include Case ${c.caseNumber}` }).check();
}

test("a press with Shift extends the selection to a row, selects no text, and draws no checkbox", async ({
  page,
  threeAtApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "A phone selects by a long press.");
  const { cases } = threeAtApproval;
  const rows = await workOn(page, cases);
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
  await expectNoAxeViolations(page);
});

test("rows taken stay selected, as Linear's do, so Release can follow on the same rows", async ({
  page,
  threeAtApproval,
}) => {
  const { cases } = threeAtApproval;
  const rows = await workOn(page, cases);
  await select(page, rows);
  await bar(page)
    .getByRole("button", { name: /^Assign/ })
    .click();
  await expect(toast(page, "Assigned 3 cases to you.")).toBeVisible({ timeout: SERVER_MS });
  // Each row's assignment is new once taken; the selection holds the rows by what waits.
  await expect(page.getByRole("img", { name: "Assigned to you" })).toHaveCount(3);
  await expect(bar(page)).toContainText("3 selected");
  for (const row of rows) await expectSelected(row);
  await bar(page)
    .getByRole("button", { name: /^Unassign/ })
    .click();
  await expect(toast(page, "Unassigned you from 3 cases.")).toBeVisible({ timeout: SERVER_MS });
  await expect(bar(page)).toContainText("3 selected");
  await bar(page).getByRole("button", { name: "Clear the selection" }).click();
  await expect(bar(page)).toHaveCount(0);
});

test("Decide on 3 shows each confirmation, approves each case, and all three leave My work", async ({
  page,
  threeAtApproval,
}) => {
  const { approver, cases } = threeAtApproval;
  const rows = await workOn(page, cases);
  await select(page, rows);
  if (phone(page))
    await bar(page)
      .getByRole("button", { name: /^Decide on 3/ })
      .click();
  else await page.keyboard.press("d");

  const panel = page.getByRole("dialog", { name: "Decide on 3 cases" });
  await expect(panel).toBeVisible();
  await includeFlagged(panel, cases);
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
  const listed = panel.getByRole("listitem");
  for (const [index, c] of cases.entries()) {
    const item = listed.filter({ hasText: `Case ${c.caseNumber}` });
    await expect(item).toContainText(confirmations[index] as string, { timeout: SERVER_MS });
    await expect(item).toContainText("30,000.00 USD");
  }
  await expectNoAxeViolations(page);
  const approve = panel.getByRole("button", { name: "Approve 3 cases" });
  await expect(approve).toBeEnabled({ timeout: SERVER_MS });
  await approve.click();
  // Three decisions at once on a loaded server take seconds, as in the refused case below.
  await expect(panel.getByRole("status")).toHaveText("Chose Approve on 3.", { timeout: SERVER_MS });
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
  threeAtApproval,
}) => {
  const { cases } = threeAtApproval;
  // The page does not hear of the change, as when it lands between the look and the press.
  await page.route(/\/api\/v1\/(events\/stream|sync\/delta)/, (route) => route.abort());
  const rows = await workOn(page, cases);
  await select(page, rows);
  await bar(page)
    .getByRole("button", { name: /^Decide on 3/ })
    .click();
  const panel = page.getByRole("dialog", { name: "Decide on 3 cases" });
  await includeFlagged(panel, cases);
  const approve = panel.getByRole("button", { name: "Approve 3 cases" });
  await expect(approve).toBeEnabled({ timeout: SERVER_MS });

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
    { timeout: SERVER_MS },
  );
  const refused = panel.getByRole("listitem").filter({ hasText: `Case ${changed.caseNumber}` });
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
