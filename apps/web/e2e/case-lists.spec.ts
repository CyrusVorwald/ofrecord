import type { CaseListItem } from "@ofrecord/schemas";
import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, marker, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, modifier, openView, phone, toast } from "./support/page.ts";
import { driveToReviews, startPurchase } from "./support/purchase.ts";
import { subawardIntake, subawardProject } from "./support/subaward.ts";

// Wave 7, case lists, against the running app: a case no one can act on, the cases a person started
// and follows, a View's bare link, the keys, acts on rows and on the rows selected, and each open
// requirement on one line. Each test reads only its own cases by searching for its marker.

const list = "/projects/purchasing/cases";
const rowOf = (page: Page, caseNumber: number) =>
  page
    .getByRole("link")
    .filter({ hasText: new RegExp(`^(Unread comments )?Case ${caseNumber}\\D`) });

test("a case no one can act on is marked, says why, and has its own View and filter value (CL-1)", async ({
  signedIn,
}) => {
  const run = marker();
  const admin = await signedIn("admin");
  // Started by the Admin, the requester's pool asks no requester: no one can act on its documents.
  const stuck = await startPurchase({ requester: admin.ctx, marker: run });
  const { page } = admin;
  await page.goto(`${list}?q=${run}`);
  const row = rowOf(page, stuck.caseNumber);
  await expect(row.getByText("No one can act").filter({ visible: true })).toHaveCount(1);
  await expect(row).toContainText("No one");
  // Why, in the engine's words as the admin's list answer carries them for Quote.
  const listed = await api(admin.ctx).get<{ items: CaseListItem[] }>(
    `/api/v1/projects/${stuck.projectId}/cases?q=${run}`,
  );
  const quote = listed.items
    .find((c) => c.id === stuck.caseId)
    ?.summary.open_requirements.find((r) => r.id === "documents");
  expect(quote?.no_one_able_reason, "the list says why no one can act on Quote").toContain(
    "Requester role",
  );
  await expect(row).toContainText(quote?.no_one_able_reason as string);
  // The View shows while the Project holds such a case, and lists it.
  await openView(page, "No one can act");
  await expect(page).toHaveURL(/view=no-one/);
  await expect(page).toHaveURL(/no_one_able=true/);
  await page.goto(`${list}?view=no-one&no_one_able=true&final_state=active&q=${run}`);
  await expect(rowOf(page, stuck.caseNumber)).toBeVisible();
  if (!phone(page)) {
    // "No one" is the last value of Waiting on, with its count.
    await page.goto(`${list}?q=${run}`);
    await page.getByRole("combobox", { name: "Filter", exact: true }).click();
    await page.getByRole("combobox", { name: "Filter by" }).fill("No one");
    const option = page.getByRole("option", { name: "No one", exact: true });
    await expect(option).toHaveAccessibleDescription(/1 case/);
    await option.click();
    await expect(page).toHaveURL(/no_one_able=true/);
    await expect(rowOf(page, stuck.caseNumber)).toBeVisible();
  }
  await expectNoAxeViolations(page);
});

test("a requester lists the cases they started, and a bare View link opens its own list (CMP-1, CL-7)", async ({
  signedIn,
  person,
}) => {
  const run = marker();
  const requester = await signedIn("requester");
  const mine = await startPurchase({ requester: requester.ctx, marker: run });
  const theirs = await startPurchase({ requester: (await person("admin")).ctx, marker: run });
  const { page } = requester;
  await page.goto(`${list}?view=active&final_state=active&q=${run}`);
  await openView(page, "Started by me");
  await expect(page).toHaveURL(/started_by=me/);
  await expect(rowOf(page, mine.caseNumber)).toBeVisible();
  await expect(rowOf(page, theirs.caseNumber)).toHaveCount(0);
  // A link naming the View alone opens the View's list, not every case under its name.
  await page.goto(`${list}?view=mine&q=${run}`);
  await expect(page).toHaveURL(/assignee_actor_id=me/);
  await expect(page).toHaveURL(/final_state=active/);
  await expect(rowOf(page, mine.caseNumber)).toBeVisible();
  await expect(rowOf(page, theirs.caseNumber)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
  if (phone(page)) return;
  // C opens New case, as Linear's C opens a new issue.
  await page.keyboard.press("c");
  await expect(page).toHaveURL(/\/cases\/new/);
});

test("rows selected are named in the palette, and Follow and Mark as read undo (CL-3)", {
  tag: "@desktop",
}, async ({ page, signedIn, person }) => {
  // The palette's keys are a desktop's.
  const run = marker();
  const requester = await signedIn("requester");
  const first = await startPurchase({ requester: requester.ctx, marker: run });
  const second = await startPurchase({ requester: requester.ctx, marker: run });
  // A comment by someone else is unread to the requester, who follows the case they started.
  const admin = await person("admin");
  const commented = await admin.ctx.post("/api/v1/comments", {
    data: { case_id: first.caseId, body: `About ${run}.` },
  });
  expect(commented.ok()).toBe(true);
  await page.goto(`${list}?q=${run}`);
  await expect(rowOf(page, first.caseNumber)).toBeVisible();
  await expect(rowOf(page, first.caseNumber)).toHaveAccessibleName(/^Unread comments/);
  // Select both, and the palette opens on them.
  await page.keyboard.press("j");
  await page.keyboard.press("x");
  await page.keyboard.press("Shift+J");
  await expect(page.getByRole("region", { name: "Selected rows" })).toContainText("2 selected");
  await page.keyboard.press(`${await modifier(page)}+k`);
  const palette = page.getByRole("dialog", { name: "Search or go to" });
  await expect(palette.getByText("2 cases", { exact: true })).toBeVisible();
  await expect(palette.getByRole("option", { name: /^Inbox/ })).toHaveCount(0);
  await palette.getByRole("option", { name: /^Unfollow 2 cases/ }).click();
  await expect(toast(page, "Unfollowed 2 cases.")).toBeVisible();
  await toast(page, "Unfollowed 2 cases.").getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, "Undone: Unfollowed 2 cases.")).toBeVisible();
  await page.keyboard.press("Escape");
  // Mark as read from the row's menu clears its dot; Undo brings it back.
  await rowOf(page, first.caseNumber).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  await expect(rowOf(page, first.caseNumber)).not.toHaveAccessibleName(/^Unread comments/);
  await toast(page, "Marked 1 case as read.").getByRole("button", { name: "Undo" }).click();
  await expect(rowOf(page, first.caseNumber)).toHaveAccessibleName(/^Unread comments/);
  void second;
});

test("the requester reminds whom a requirement waits on, recorded on the case, once a day (CL-3)", {
  tag: "@desktop",
}, async ({ page, signedIn, origin }) => {
  // A right press is a desktop's.
  const run = marker();
  const requester = await signedIn("requester");
  const atReviews = await driveToReviews({
    requester: requester.ctx,
    marker: run,
    baseURL: origin,
  });
  await page.goto(`${list}?q=${run}`);
  await rowOf(page, atReviews.caseNumber).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Remind about Budget review/ }).click();
  const dialog = page.getByRole("dialog", { name: "Remind about Budget review" });
  // The server's dry run names whom it reminds, the pool by its Role, before anything is sent.
  const { confirmation } = await api(requester.ctx).post<{ confirmation: string }>(
    `${atReviews.casePath}/remind?dry_run=true`,
    { requirement_id: "budget" },
  );
  expect(confirmation).toContain("the Finance role");
  await expect(dialog).toContainText(confirmation);
  await expect(dialog).toContainText("A notice cannot be unsent, so there is no undo.");
  await dialog.getByRole("button", { name: "Remind" }).click();
  await expect(dialog).toContainText("Reminded about 1 of 1 step.");
  await dialog.getByRole("button", { name: "Done" }).click();
  // Recorded on the case.
  await page.goto(`${list}/${atReviews.caseId}?tab=history`);
  // The pool is named by its Role, never by who holds it.
  await expect(
    page.getByText(/^You reminded the Finance role about Budget review\.$/),
  ).toBeVisible();
  // A second today is refused, in the server's words.
  await page.goto(`${list}?q=${run}`);
  await rowOf(page, atReviews.caseNumber).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Remind about Budget review/ }).click();
  await expect(page.getByRole("dialog")).toContainText(
    "You reminded about Budget review less than a day ago.",
  );
});

/** Each shown step line of a row: how tall against its line, and whether any of its parts is cut. */
const stepLines = (row: ReturnType<typeof rowOf>) =>
  row.evaluate((link) =>
    [...link.querySelectorAll<HTMLElement>("[data-slot=tooltip-trigger]")]
      .filter((line) => line.checkVisibility())
      .map((line) => ({
        height: line.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(line).lineHeight),
        // Whom it waits on, and its deadline or overdue mark, each whole (CL-X1).
        cut: [...line.querySelectorAll<HTMLElement>("span")]
          .filter((part) => part.checkVisibility() && !part.classList.contains("sr-only"))
          // A step's name gives way by design, cut with its ellipsis; whom and when never are.
          .filter((part) => !part.classList.contains("truncate"))
          .filter((part) => part.scrollWidth > part.clientWidth + 1)
          .map((part) => part.textContent),
      })),
  );

test("each open requirement keeps to one line, and a phone's row says whom it waits on (CL-5, CL-X1)", async ({
  signedIn,
  person,
  origin,
}) => {
  const run = marker();
  const reviewer = await signedIn("reviewer");
  const atReviews = await driveToReviews({
    requester: (await person("requester")).ctx,
    marker: run,
    baseURL: origin,
  });
  const { page } = reviewer;
  await page.goto(`${list}?q=${run}`);
  const row = rowOf(page, atReviews.caseNumber);
  await expect(row).toBeVisible();
  const lines = await stepLines(row);
  // Budget review and Legal review on a desktop, the first alone on a phone; none wraps, and whom
  // each waits on and its deadline or overdue mark are whole (CL-X1).
  expect(lines.length).toBe(phone(page) ? 1 : 2);
  for (const line of lines) {
    expect(line.height).toBeLessThanOrEqual(line.lineHeight * 1.5);
    expect(line.cut).toEqual([]);
  }
  if (phone(page)) await expect(row.getByText("+1", { exact: true })).toBeVisible();
  // The engine's full sentence stays the row's to a screen reader.
  await expect(row).toContainText("waiting on you or anyone else with the Finance role");
  await expect(row).toContainText("Finance role");
});

test("a subaward's steps keep to one line each at 1440 in Subrecipients, and at 390 its first says whom and when (CL-5, CL-X1)", async ({
  page,
  person,
  signedIn,
}) => {
  test.setTimeout(180_000);
  const run = marker();
  const project = await subawardProject(person, `Lines ${run}`);
  await project.enable();
  const party = await project.partyNamed(`Ferncliff ${run}`);
  // Started and not yet determined, it waits on the Grants manager role, the longest pool name.
  const award = (
    await project.calls.post<{ case: { number: number } }>(
      `/api/v1/projects/${project.project.id}/cases`,
      { process_id: await project.processId(), intake_values: subawardIntake(party.id) },
    )
  ).case;
  await signedIn("reviewer");
  if (!phone(page)) await page.setViewportSize({ width: 1440, height: 900 });
  // The project is the run's own, so its list holds this case alone.
  await page.goto(`/projects/${project.project.slug}/cases`);
  const row = page
    .getByRole("link")
    .filter({ hasText: new RegExp(`Case ${award.number}\\D`) })
    .first();
  await expect(row).toBeVisible();
  const lines = await stepLines(row);
  expect(lines.length).toBeGreaterThan(0);
  if (phone(page)) expect(lines.length).toBe(1);
  for (const line of lines) {
    expect(line.height).toBeLessThanOrEqual(line.lineHeight * 1.5);
    expect(line.cut).toEqual([]);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()?.width ?? 0,
  );
});

test("the list groups by whom a case waits on, a case waiting on two roles in both groups, no one last (CL-4)", async ({
  signedIn,
  person,
  origin,
}) => {
  const run = marker();
  const admin = await signedIn("admin");
  const requester = await person("requester");
  // At 30,000 the reviews ask the Finance role and the Legal role at once.
  await driveToReviews({ requester: requester.ctx, marker: run, baseURL: origin });
  // Started by the Admin, the requester's pool asks no requester: no one can act on it.
  await startPurchase({ requester: admin.ctx, marker: run });
  const { page } = admin;
  await page.goto(`${list}?q=${run}&group=waiting_on`);
  const headings = page.getByRole("heading", { level: 2 });
  await expect(headings.filter({ hasText: "Finance role" })).toBeVisible();
  await expect(headings.filter({ hasText: "Legal role" })).toBeVisible();
  await expect(headings.filter({ hasText: "No one can act" })).toBeVisible();
  const names = await headings.allInnerTexts();
  const at = (name: string) => names.findIndex((n) => n.includes(name));
  expect(at("Finance role")).toBeLessThan(at("No one can act"));
  expect(at("Legal role")).toBeLessThan(at("No one can act"));
  await expect(page.getByText("1 also in another group").first()).toBeVisible();
  await expectNoAxeViolations(page);
});
