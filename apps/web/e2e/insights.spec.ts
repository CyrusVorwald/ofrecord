import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone, stepTwoRows } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { expectStill } from "./support/stability.ts";

// Insights beside the case list, and the Decisions list a drill lands on (wave 6), against the
// running app. Each test reads only its own case by searching for its marker.

const list = "/projects/purchasing/cases";
const reading = (r: object) => Buffer.from(JSON.stringify(r)).toString("base64url");

/** A Decisions or Requirements list's filter to the cases whose title holds `run`, for its address. */
const ofRun = (run: string) =>
  encodeURIComponent(
    JSON.stringify({
      field: "case",
      op: "matches",
      value: { field: "title", op: "contains", value: run },
    }),
  );

/** The pane: a column beside the list on a desktop, a sheet over it on a phone. */
const pane = (page: Page) =>
  phone(page) ? page.getByRole("dialog") : page.getByRole("complementary", { name: "Insights" });

test("the pane reads the list's own cases: time to decide by requirement, a drill, and a kept run replayed", async ({
  page,
  atApproval,
}) => {
  await page.goto(`${list}?q=${atApproval.run}&insights=${reading({ measure: "time_to_decide" })}`);
  const insights = pane(page);
  await expect(insights.getByRole("heading", { name: "Insights" })).toBeVisible();
  await expect(insights.getByLabel("Measure")).toHaveValue("time_to_decide");
  // The reviewer approved Budget review and Legal review on the one case the search keeps.
  await expect(insights.getByText("Counted over 2 decisions you can read now.")).toBeVisible();
  await expect(insights.getByRole("rowheader", { name: "Budget review" })).toBeVisible();
  await expect(insights.getByRole("rowheader", { name: "Legal review" })).toBeVisible();
  await expectNoAxeViolations(page);

  // A lane drills into its decision, which links to its case.
  await insights.getByRole("button", { name: /^Budget review/ }).click();
  await expect(insights.getByText("Budget review: 1 decision")).toBeVisible();
  await expect(
    insights.getByRole("link", { name: new RegExp(`Case ${atApproval.caseNumber}`) }),
  ).toBeVisible();

  // Keep this run, then replay it: the same rows and numbers.
  await insights.getByRole("button", { name: "Insights options" }).click();
  await page.getByRole("menuitem", { name: "Keep this run" }).click();
  await expect(insights.getByText(/Kept · computed .* over 2 rows/)).toBeVisible();
  await insights.getByRole("button", { name: "Replay" }).click();
  await expect(insights.getByText("Replayed: same 2 decisions, same numbers.")).toBeVisible();
});

test("a count's bar filters the list at once, as a chip of its own, again clears it, and a link carries it (RL-11)", async ({
  page,
  atApproval,
}) => {
  await page.goto(
    `${list}?q=${atApproval.run}&insights=${reading({ measure: "cases", slice: "process" })}`,
  );
  const insights = pane(page);
  const bar = insights.getByRole("button", { name: /^Purchase request/ }).first();
  // One press: no second list in the pane, no Show in the list (Linear's).
  await expectPresses(page, () => bar.click(), 1);
  await expect(page).toHaveURL(/drill=/);
  const chip = page.getByText(/^Process is Purchase request$/);
  if (phone(page)) {
    // On a phone the pane, a sheet over the list, closes, so the narrowed list shows (review S5),
    // and the drill is a chip with its clear above the list, as on a desktop (RL-17).
    await expect(pane(page)).toHaveCount(0);
    await expect(page.getByRole("link").filter({ hasText: atApproval.run }).first()).toBeVisible();
    await expect(chip).toBeVisible();
    await page.getByRole("button", { name: "Clear the insight's filter" }).click();
    await expect(page).not.toHaveURL(/drill=/);
    return;
  }
  await expect(chip).toBeVisible();
  await expect(bar).toHaveAttribute("aria-pressed", "true");
  // A link with the drill shows the same chip and list, named from its condition alone (S3).
  const linked = page.url();
  await page.goto(linked);
  await expect(chip).toBeVisible();
  await expect(page.getByRole("link").filter({ hasText: atApproval.run }).first()).toBeVisible();
  // Pressed again, the bar clears it (N3).
  await pane(page)
    .getByRole("button", { name: /^Purchase request/ })
    .first()
    .click();
  await expect(page).not.toHaveURL(/drill=/);
  await expect(chip).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(pane(page)).toHaveCount(0);
  await expect(page).not.toHaveURL(/insights=/);
});

test("time in stage reads the stages chosen, a dot per case, and a stage ticked joins them (CMP-9)", async ({
  page,
  atApproval,
}) => {
  await page.goto(
    `${list}?q=${atApproval.run}&insights=${reading({ measure: "time_in_stage", stages: ["review"] })}`,
  );
  const insights = pane(page);
  await expect(insights.getByLabel("Measure")).toHaveValue("time_in_stage");
  const stages = insights.getByRole("button", { name: "Stages Review" });
  await expect(stages).toBeVisible();
  // The one case the search keeps went through Review on its way to Approval.
  await expect(insights.getByText(/^Counted over 1 case you can read now/)).toBeVisible();
  await expectNoAxeViolations(page);
  // The Stages button holds still under hover, focus, and a press, which opens its menu over the pane.
  for (const act of ["hover", "focus", "press"] as const) await expectStill(page, stages, act);
  await page.getByRole("menuitemcheckbox", { name: "Decision" }).click();
  await page.keyboard.press("Escape");
  await expect(insights.getByRole("button", { name: "Stages Review, Decision" })).toBeVisible();
  await expect(page).toHaveURL(/insights=/);
});

test("a Decisions list whose filter names a field that no longer exists says it could not be read, and Clear filters shows the list", async ({
  page,
  atApproval,
}) => {
  expect(atApproval.caseId).toBeTruthy();
  const gone = encodeURIComponent(
    JSON.stringify({ field: "no_such_field", op: "contains", value: "x" }),
  );
  await page.goto(`/projects/purchasing/decisions?filter=${gone}`);
  await expect(page.getByText("The decisions could not be loaded")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(page).not.toHaveURL(/filter=/);
  await expect(page.getByRole("list", { name: "Decisions" })).toBeVisible();
});

test("the Decisions list shows how each decision was made, filtered by evidence opened", async ({
  page,
  atApproval,
}) => {
  const ofCase = ofRun(atApproval.run);
  await page.goto(`/projects/purchasing/decisions?filter=${ofCase}`);
  const rows = page.getByRole("link", { name: new RegExp(`Case ${atApproval.caseNumber}`) });
  // The requester's submission and the reviewer's two approvals.
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: /Budget review.*Approve by Rowan Reviewer/ })).toBeVisible();
  await expect(page.getByText(/Counted over 3 decisions you can read now/)).toBeVisible();
  // Evidence opened is one of the fields of the list's Filter menu (wave 7, CL-6).
  await page.getByRole("combobox", { name: "Filter" }).click();
  await page.getByRole("combobox", { name: "Filter by" }).fill("No evidence");
  await page.getByRole("option", { name: "No evidence named" }).click();
  await expect(page).toHaveURL(/evidence/);
  await expectNoAxeViolations(page);
});

test("a requirements bar opens the Requirements list, and the pane goes fullscreen and back", async ({
  page,
  atApproval,
}) => {
  await page.goto(
    `${list}?q=${atApproval.run}&insights=${reading({ measure: "requirements", slice: "requirement", segment: "none" })}`,
  );
  const insights = pane(page);
  await insights.getByRole("button", { name: /^Budget review/ }).click();
  await insights.getByRole("button", { name: "Open in steps" }).click();
  await expect(page).toHaveURL(/\/requirements\?/);
  const rows = page.getByRole("link", { name: new RegExp(`Case ${atApproval.caseNumber}`) });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Budget review");
  await expectNoAxeViolations(page);
  if (phone(page)) return;
  await page.goto(`${list}?q=${atApproval.run}&insights=${reading({ measure: "time_to_decide" })}`);
  await pane(page).getByRole("button", { name: "Insights options" }).click();
  await page.getByRole("menuitem", { name: "Fullscreen" }).click();
  // Fullscreen hides the list; Escape brings it back before it closes the pane.
  await expect(page.getByRole("searchbox", { name: "Search cases" })).toBeHidden();
  // The menu that took the click is still closing; its own Escape would take this one.
  await expect(page.getByRole("menu")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("searchbox", { name: "Search cases" })).toBeVisible();
  await expect(pane(page)).toBeVisible();
});

test("the Requirements and Decisions lists answer the keys from load and open the requirement (CL-2)", async ({
  page,
  atApproval,
}) => {
  const ofCase = ofRun(atApproval.run);
  // Each requirement's name as the case's own explanation gives it, by the id the address names.
  const explained = await api(atApproval.approver.ctx).get<{
    requirements: { id: string; name: string }[];
  }>(`${atApproval.casePath}/explain`);
  const nameOf = (id: string | null) => explained.requirements.find((r) => r.id === id)?.name;
  for (const subject of ["requirements", "decisions"]) {
    await page.goto(`/projects/purchasing/${subject}?filter=${ofCase}`);
    const rows = page.getByRole("link", { name: new RegExp(`Case ${atApproval.caseNumber}`) });
    await expect(rows.first()).toBeVisible();
    // j from load puts focus on the first row, and on the next.
    await stepTwoRows(page, rows);
    // Enter opens the case with the requirement open; Back returns to the row it left.
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/cases\/[^?]+\?requirement=/);
    const name = nameOf(new URL(page.url()).searchParams.get("requirement"));
    if (!name) throw new Error(`The case has no requirement ${page.url()} names.`);
    await expect(page.getByRole("heading", { name, exact: true }).first()).toBeVisible();
    await page.goBack();
    await expect(rows.nth(1)).toBeFocused();
  }
  // A row's menu opens from the keys, with Open and Copy link.
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("cases by stage beside the list, whose rows stay one line at 1440 (RL-11)", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // On a phone the pane is a sheet over the list.
  await page.setViewportSize({ width: 1440, height: 900 });
  // The reading the pane opens on when the reader chose none is `firstReading` (unit-tested): the
  // people every worker signs in as are shared, so their own reading is not relied on here.
  await page.goto(
    `${list}?q=${atApproval.run}&insights=${reading({ measure: "cases", slice: "stage" })}`,
  );
  const row = page
    .getByRole("link")
    .filter({ hasText: new RegExp(`^Case ${atApproval.caseNumber}\\D`) });
  await expect(row).toBeVisible();
  const insights = pane(page);
  await expect(insights.getByLabel("Slice")).toHaveValue("stage");
  const height = (await row.boundingBox())?.height ?? 0;
  expect(height).toBeLessThanOrEqual(44);
  await expectNoAxeViolations(page);
});
