import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { CaseDetail } from "@ofrecord/schemas";
import type { Page, Route } from "@playwright/test";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, onlyInboxOn, onlyWorkOn, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, phone, toast } from "./support/page.ts";
import { expectPresses } from "./support/presses.ts";
import { projectWithTemplate } from "./support/projects.ts";
import { addFile, startPurchase } from "./support/purchase.ts";
import { signedInPage } from "./support/session.ts";
import { chooseInboxRow, inboxRow, noticeRow } from "./support/work.ts";

// Wave 7, inbox-work: a Return pauses the approver's deadline and keeps the case in My work under
// "Waiting on the requester" (owner decision 2026-10-21); the Inbox row names the event and says
// where its ask stands (IW-1); My work groups by what the checks found (IW-3); and the home view
// is the person's choice (OWN-1).

test("a returned case stays in My work under Waiting on the requester, its deadline paused, and the Inbox says what it waits for", async ({
  page,
  atApproval,
  person,
  origin,
}) => {
  test.setTimeout(120_000);
  const approver = api(atApproval.approver.ctx);
  await approver.post(`${atApproval.casePath}/decide`, {
    requirement_id: "approval",
    outcome: "Return",
    rationale: `The quote is out of date ${atApproval.run}.`,
  });
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  const returned = page
    .getByRole("list", { name: "Waiting on the requester" })
    .getByRole("link")
    .filter({ hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`) });
  await expect(returned).toContainText("Waiting for Quote to be resubmitted.");
  await expect(returned).toContainText("Paused");
  await expect(returned).toContainText("Its deadline is paused until Quote is resubmitted.");
  await expectNoAxeViolations(page);
  await returned.click();
  await expect(page).toHaveURL(
    `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval`,
  );
  await expect(
    page.getByText("Its deadline is paused until Quote is resubmitted.").first(),
  ).toBeVisible();

  // The Inbox row names what happened, and that the ask now waits for the resubmission: the
  // approval is still the approver's, so their decision only read the row (review B2).
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, atApproval.caseNumber);
  await expect(row).toContainText("Approval was assigned to you.");
  await expect(row).toContainText("Waiting for Quote to be resubmitted.");
  await expect(row).not.toContainText("is waiting on you");
  await expectNoAxeViolations(page);

  // The requester resubmits and the reviews stand again: while My work is open, the case leaves
  // Waiting on the requester and waits on the approver once more, shown once.
  await page.goto("/work");
  await expect(returned).toBeVisible();
  const [requester, reviewer] = [await person("requester"), await person("reviewer")];
  for (const doc of [
    { type: "quote", name: "Quote" },
    { type: "justification", name: "Justification" },
  ])
    await addFile({
      requester: requester.ctx,
      baseURL: origin,
      ...atApproval,
      type: doc.type,
      name: `${doc.name} again ${atApproval.run}`,
      fileName: `${doc.type}-again-${atApproval.run}.txt`,
      contentType: "text/plain",
      bytes: Buffer.from(`${doc.name}, brought up to date, ${atApproval.run}.\n`),
      requirementId: "documents",
    });
  await api(requester.ctx).post(`${atApproval.casePath}/decide`, {
    requirement_id: "documents",
    outcome: "Submit",
  });
  for (const id of ["budget", "legal"]) {
    const now = await api(reviewer.ctx).get<CaseDetail>(atApproval.casePath);
    if (now.evaluation.requirements.find((r) => r.id === id)?.status !== "satisfied")
      await api(reviewer.ctx).post(`${atApproval.casePath}/decide`, {
        requirement_id: id,
        outcome: "Approve",
      });
  }
  await expect(returned).toHaveCount(0, { timeout: 15_000 });
  await expect(inboxRow(page, atApproval.caseNumber)).toHaveCount(1);
});

/** The case's Inbox row chosen, and the pane beside the list that shows it. */
async function openInPane(page: Page, c: { caseId: string; caseNumber: number }) {
  const row = await chooseInboxRow(page, c);
  return { row, pane: page.getByRole("region", { name: `Case ${c.caseNumber}` }) };
}

test("deciding in the Inbox's pane marks the row Done in one press, says so with Undo, and never says the ask still waits", async ({
  page,
  atApproval,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The pane is beside the list from 1280 px.");
  const { row, pane } = await openInPane(page, atApproval);
  await expect(pane.getByText("Approval waits on you.")).toBeVisible();
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  // Its dry run has answered, as the decision's confirmation under it says.
  await expect(approve).toHaveAccessibleDescription(/\S/);
  // Once the server confirms it, the pane no longer says the ask waits, and the row is Done
  // (daily walkthrough D-12): it leaves the list as Done's does, said in the Inbox's own toast
  // with no word that it still waits (review S3). One press: the decision.
  const said = toast(page, `Done for Case ${atApproval.caseNumber}`);
  await expectPresses(
    page,
    async () => {
      await approve.click();
      await expect(pane.getByText("Approval waits on you.")).toHaveCount(0, { timeout: 15_000 });
      await expect(said).toBeVisible();
    },
    1,
  );
  await expect(row).toHaveCount(0);
  await expect(toast(page, /still waits on you/)).toHaveCount(0);
  // Undo brings the row back, read; the decision stands, since a decision is no soft write.
  await said.getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, `Undone: Done for Case ${atApproval.caseNumber}`)).toBeVisible();
  await expect(row).toBeVisible();
  const ada = api(atApproval.approver.ctx);
  const me = (await ada.get<{ actor: { id: string } }>("/api/v1/whoami")).actor.id;
  const after = await ada.get<CaseDetail>(
    `/api/v1/projects/${atApproval.projectId}/cases/${atApproval.caseId}`,
  );
  expect(after.evaluation.requirements.filter((r) => r.waitingOn.includes(me))).toEqual([]);
});

test("deciding in the Inbox's pane with a question to the reader unread keeps the row, read, and says no Done (review R2-S4)", async ({
  page,
  atApproval,
  person,
}, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "The pane is beside the list from 1280 px.");
  const { row, pane } = await openInPane(page, atApproval);
  // Read by dwelling on it, the row then hears a question while the pane is open.
  const ada = api(atApproval.approver.ctx);
  const unread = async () =>
    (await ada.get<{ items: { id: string; unread: boolean }[] }>("/api/v1/inbox")).items.find(
      (r) => r.id === `case:${atApproval.caseId}`,
    )?.unread;
  await expect.poll(unread).toBe(false);
  // The question is pressed past before the pane's dwell reads it, as a decision made within the
  // dwell is: the page's reads of the row are held until the press and then dropped, else one
  // reads the question first whenever its event reaches the page well before the press.
  const reads = "**/api/v1/inbox/read";
  const held: Route[] = [];
  await page.route(reads, (route) => {
    held.push(route);
  });
  const requester = await person("requester");
  await api(requester.ctx).post("/api/v1/comments", {
    case_id: atApproval.caseId,
    body: `@[Ada Approver](actor:${atApproval.approver.actorId}) is this the only quote?`,
  });
  await expect.poll(unread, { timeout: 15_000 }).toBe(true);
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toHaveAccessibleDescription(/\S/);
  // The page has heard the question: its dwell's read of it is the one held.
  await expect.poll(() => held.length, { timeout: 15_000 }).toBeGreaterThan(0);
  await page.unroute(reads);
  // From the press on, the page sends no read of its own: the decision reads the row. The reads
  // held before it go on once the decision is answered, as a slow network would deliver them.
  let readsAfter = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/v1/inbox/read")) readsAfter++;
  });
  await approve.click();
  await expect(pane.getByText("Approval waits on you.")).toHaveCount(0, { timeout: 15_000 });
  // The question is not answered by the decision: the row stays, read, and nothing says Done.
  await expect(row).toBeVisible();
  await expect.poll(unread).toBe(false);
  await expect(toast(page, `Done for Case ${atApproval.caseNumber}`)).toHaveCount(0);
  expect(readsAfter).toBe(0);
  for (const route of held.splice(0)) await route.continue();
});

test("My work groups by what the checks found, the quote's concern first, and never says ready", async ({
  page,
  atApproval,
}) => {
  await onlyWorkOn(page, atApproval.caseId);
  await page.goto("/work");
  await page.getByRole("button", { name: /^Display options/ }).click();
  await page.getByRole("menuitemradio", { name: "What the checks found" }).click();
  await expect(page).toHaveURL(/grouping=checks/);
  // The fixture's check finds the quote does not name Acme: a concern.
  const concerns = page.getByRole("list", { name: "A check found a concern" });
  const row = concerns.getByRole("link").filter({
    hasText: new RegExp(`Case ${atApproval.caseNumber}(?!\\d)`),
  });
  await expect(row).toContainText(/\d+ concerns?/);
  await expect(page.getByText(/ready to approve/i)).toHaveCount(0);
  await expectNoAxeViolations(page);
  if (!phone(page)) {
    // Back puts the deadline's groups back.
    await page.goBack();
    await expect(page).not.toHaveURL(/grouping=checks/);
  }
});

test("the home view is the person's choice, set in Preferences, and / lands there", async ({
  page,
  signedIn,
}) => {
  // The reviewer: no other test opens / as them, so the choice reaches no one else's run.
  const reviewer = await signedIn("reviewer");
  try {
    await page.goto("/settings/preferences");
    const select = page.getByRole("combobox", { name: "Home view" });
    // Saved as it is chosen, with no Save (daily walkthrough D-14).
    const saved = page.waitForResponse(
      (r) => r.url().endsWith("/api/v1/me/preferences") && r.request().method() === "PATCH",
    );
    await select.selectOption("work");
    expect((await saved).ok()).toBe(true);
    await expect(page.getByRole("button", { name: /^Save/ })).toHaveCount(0);
    await expectNoAxeViolations(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/work$/);
    // G then H goes home from anywhere.
    await page.goto("/inbox");
    await page.getByRole("heading", { level: 1, name: "Inbox" }).waitFor({ state: "attached" });
    await page.keyboard.press("g");
    await page.keyboard.press("h");
    await expect(page).toHaveURL(/\/work$/);
  } finally {
    await api(reviewer.ctx).patch("/api/v1/me/preferences", { home_view: null });
  }
  await page.goto("/");
  await expect(page).toHaveURL(/\/inbox$/);
});

/**
 * The Organization's default and a choice that leads nowhere (final review OWN-1): in an
 * organization of the test's own, since a default reaches every member who chose none, an
 * administrator's default is where `/` lands for a person with no choice, and their own View,
 * once deleted, gives way to it. An organization has no delete, so each run adds one.
 */
test("/ lands on the organization's default for a person with no choice, and falls back to it once their view is deleted", async ({
  page,
  playwright,
  origin,
}) => {
  test.skip(!requireService("DATABASE_URL"), "The CLI needs DATABASE_URL.");
  test.skip(phone(page), "Where / lands does not depend on the width.");
  const slug = `home-${marker()}`;
  await promisify(execFile)(
    process.execPath,
    [
      "apps/api/src/create-organization.ts",
      ...["--slug", slug, "--name", `Home ${slug}`],
      ...["--admin-email", "admin@example.com", "--admin-name", "Avery Admin"],
    ],
    { cwd: fileURLToPath(new URL("../../../", import.meta.url)), env: process.env },
  );
  const admin = await signedInPage({ playwright, page, baseURL: origin }, "admin", slug);
  try {
    const calls = api(admin.ctx);
    const project = await projectWithTemplate(admin.ctx, `Home ${slug}`);
    // A case started, so `/` is past Getting started.
    await startPurchase({ requester: admin.ctx, marker: slug, projectSlug: project.slug });
    await calls.patch("/api/v1/organization/settings", {
      default_home_view: { kind: "project", id: project.id },
    });
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`/projects/${project.slug}/cases$`));

    const view = await calls.post<{ id: string }>(`/api/v1/projects/${project.id}/views`, {
      name: `Mine ${slug}`,
      is_shared: false,
      definition: { sort: "updated", direction: "desc", group: "none" },
    });
    await calls.patch("/api/v1/me/preferences", { home_view: { kind: "view", id: view.id } });
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`/projects/${project.slug}/cases\\?view=${view.id}$`));
    const deleted = await admin.ctx.delete(`/api/v1/projects/${project.id}/views/${view.id}`, {
      headers: { "content-type": "application/json" },
    });
    expect(deleted.ok()).toBe(true);
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`/projects/${project.slug}/cases$`));
  } finally {
    await admin.ctx.dispose();
  }
});

test("My work marks a row changed since the last look, and the mark clears on the next", async ({
  page,
  atReviews,
  person,
}) => {
  await onlyWorkOn(page, atReviews.caseId);
  const looked = () => page.waitForResponse((r) => r.url().endsWith("/api/v1/me/work-seen"));
  // Each visit records its look once the list shows; the next is marked against it.
  const visit = async () => {
    const recorded = looked();
    await page.goto("/work");
    await recorded;
  };
  await visit();
  const row = inboxRow(page, atReviews.caseNumber).first();
  await expect(row).toBeVisible();
  // A mention after this look reaches the reviewer.
  const requester = await person("requester");
  await api(requester.ctx).post("/api/v1/comments", {
    case_id: atReviews.caseId,
    body: `@[Rowan Reviewer](actor:${atReviews.reviewer.actorId}) Is the quote current ${atReviews.run}?`,
  });
  await visit();
  await expect(row).toContainText(/(New|Changed) since you last looked/);
  await expectNoAxeViolations(page);
  await visit();
  await expect(row).toBeVisible();
  await expect(row).not.toContainText("since you last looked");
});
