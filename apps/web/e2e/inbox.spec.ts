import { api } from "./support/api.ts";
import { openDecision } from "./support/decide.ts";
import { expect, marker, onlyInboxOn, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, openSidebar, phone, toast } from "./support/page.ts";
import { cleanUp, grantRole, projectWithTemplate } from "./support/projects.ts";
import { driveToApproval, driveToReviews } from "./support/purchase.ts";
import {
  chooseAndReadTop,
  chooseInboxRow,
  longVendor,
  noticeRow,
  paneScroller,
  takeOverPane,
} from "./support/work.ts";

// The Inbox against the running app (docs/client/inbox.md, The Inbox): what happened that
// involves the approver, one row per case, beside the case it is about.

const unreadDot = (row: ReturnType<typeof noticeRow>) => row.getByRole("img", { name: "Unread" });

test("the Inbox is the first page and opens what a notice is about", async ({
  page,
  atApproval,
}) => {
  await onlyInboxOn(page, atApproval.caseId);
  // The page's timers on a clock the test can run on, installed before it loads so all are on it.
  await page.clock.install();
  await page.goto("/");
  await expect(page).toHaveURL(/\/inbox$/);
  const row = noticeRow(page, atApproval.caseNumber);
  // The engine's reason, and the dot while it is unread.
  await expect(row).toContainText("Approval was assigned to you.");
  await expect(unreadDot(row)).toBeVisible();
  await openSidebar(page);
  await expect(page.getByRole("navigation", { name: "Main" })).toContainText(/\d+ unread/);
  await page.keyboard.press("Escape");
  await expectNoAxeViolations(page);
  await row.click();
  if (phone(page)) {
    await expect(page).toHaveURL(
      // Opened from the Inbox, so the case offers Done and Snooze (IW-8).
      `/projects/purchasing/cases/${atApproval.caseId}?requirement=approval&opened=inbox`,
    );
    return;
  }
  // From 1280 px it is chosen beside the list, at its requirement, and read after a moment.
  await expect(page).toHaveURL(/\/inbox\?group=case%3A/);
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  await expect(pane.getByRole("heading", { level: 2, name: "Approval" })).toBeVisible();
  await expect(pane.getByRole("button", { name: "Approve", exact: true })).toBeInViewport();
  await expect(unreadDot(row)).toHaveCount(0);
  // u marks it unread again, and the dwell does not read it back, once the server has answered
  // and the page's clock has run well past its 300 ms (hooks/use-dwell-read.ts).
  const marked = page.waitForResponse((r) => r.url().endsWith("/api/v1/inbox/unread"));
  await page.keyboard.press("u");
  await expect(unreadDot(row)).toBeVisible();
  expect((await marked).ok()).toBe(true);
  await page.clock.runFor(1_000);
  await expect(unreadDot(row)).toBeVisible();
  // Escape lets it go; the pane counts what is unread.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByText(/^(\d+ unread notices?|No unread notices)$/)).toBeVisible();
});

test("a mention opens at its comment, outlined; e marks it done and z brings it back", {
  tag: "@desktop",
}, async ({ page, person, atApproval }) => {
  // The pane is beside the list from 1280 px.
  const requester = await person("requester");
  const note = `Is the quote current ${atApproval.run}?`;
  await api(requester.ctx).post("/api/v1/comments", {
    case_id: atApproval.caseId,
    body: `@[Ada Approver](actor:${atApproval.approver.actorId}) ${note}`,
  });
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, atApproval.caseNumber);
  // A mention leads the group.
  await expect(row).toContainText("Riley Requester mentioned you:");
  await expect(row).toContainText(note);
  await row.click();
  const comment = page
    .getByRole("region", { name: `Case ${atApproval.caseNumber}` })
    .getByRole("article", { name: "Comment by Riley Requester" });
  await expect(comment).toContainText(note);
  await expect(comment).toBeInViewport();
  await expect(comment).toHaveAttribute("aria-current", "true");

  await page.keyboard.press("e");
  await expect(row).toHaveCount(0);
  await expect(toast(page, `Done for Case ${atApproval.caseNumber}`)).toBeVisible();
  // The pane says what is left, never empty under the reader.
  await expect(page.getByText(/unread notices?$|^No unread notices$/)).toBeVisible();
  await page.keyboard.press("z");
  await expect(row).toBeVisible();
});

test("a new notice arrives at the top as it happens, and the badge counts it", async ({
  page,
  person,
  origin,
  atApproval,
}) => {
  const marked = `${atApproval.run}n`;
  // Both cases carry the run's marker in their titles.
  await onlyInboxOn(page, { titled: atApproval.run });
  await page.goto("/inbox");
  await expect(noticeRow(page, atApproval.caseNumber)).toBeVisible();
  await openSidebar(page);
  const nav = page.getByRole("navigation", { name: "Main" });
  const before = Number((await nav.getByText(/\d+ unread/).textContent())?.match(/\d+/)?.[0]);
  await page.keyboard.press("Escape");
  const requester = (await person("requester")).ctx;
  const next = await driveToApproval({
    requester,
    reviewer: (await person("reviewer")).ctx,
    marker: marked,
    baseURL: origin,
  });
  const arrived = noticeRow(page, next.caseNumber);
  await expect(arrived).toBeVisible();
  await expect(page.getByRole("region", { name: "Notices" }).getByRole("link").first()).toHaveText(
    new RegExp(`Case ${next.caseNumber}(?!\\d)`),
  );
  await openSidebar(page);
  await expect(nav.getByText(/\d+ unread/)).not.toHaveText(`${before} unread`);
});

test("deciding from the pane sends, then keeps the row, read", { tag: "@desktop" }, async ({
  page,
  atApproval,
}) => {
  // The pane is beside the list from 1280 px.
  const row = await chooseInboxRow(page, atApproval);
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  // The dry run's confirmation says what it will do before it is pressed.
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await page.keyboard.press("d");
  await expect(approve).toBeFocused();
  await approve.click();
  await expect(approve).toHaveCount(0);
  await expect(row).toBeVisible();
  await expect(unreadDot(row)).toHaveCount(0);
});

test("a row newly chosen opens its pane at its top, not where the last was scrolled", {
  tag: "@desktop",
}, async ({ page, person, origin, atApproval }) => {
  // The pane is beside the list from 1280 px.
  // A case the approver already approved, so its pane has no decision to bring into view, with a
  // title so long that even the outline the pane shows before it settles is taller than the pane:
  // were the scroll box kept from the last row, it could keep that row's position.
  const decided = await driveToApproval({
    requester: (await person("requester")).ctx,
    reviewer: (await person("reviewer")).ctx,
    marker: `${atApproval.run}s`,
    vendor: longVendor(`${atApproval.run}s`),
    baseURL: origin,
  });
  await api(atApproval.approver.ctx).post(`${decided.casePath}/decide`, {
    requirement_id: "approval",
    outcome: "Approve",
  });
  // Deciding marks the approver's row Done (daily walkthrough D-12); Undo of Done, as the Inbox's
  // toast offers, brings it back as it was.
  await api(atApproval.approver.ctx).post("/api/v1/inbox/undo-done", {
    groups: [{ group_key: `case:${decided.caseId}`, done_through: null }],
  });
  // The approver's own comments, no notice to them, make the other case's pane scroll too.
  for (let i = 1; i <= 12; i++)
    await api(atApproval.approver.ctx).post("/api/v1/comments", {
      case_id: atApproval.caseId,
      body: `Checked line ${i} of the quote against the contract.`,
    });
  await onlyInboxOn(page, { titled: atApproval.run });
  await page.goto("/inbox");
  const pane = (n: number) => page.getByRole("region", { name: `Case ${n}` });
  const top = async (n: number) => (await paneScroller(page, n)).evaluate((el) => el.scrollTop);
  // The decided case is read first, so choosing it again shows it from the cache at once: the
  // pane never empties while it loads.
  await noticeRow(page, decided.caseNumber).click();
  await expect(pane(decided.caseNumber).getByRole("heading", { name: "Comments" })).toBeVisible();
  await noticeRow(page, atApproval.caseNumber).click();
  await expect(
    pane(atApproval.caseNumber).getByRole("button", { name: "Approve", exact: true }),
  ).toBeVisible();
  await expect(
    pane(atApproval.caseNumber).getByText("Checked line 12 of the quote"),
  ).toBeAttached();
  // The reader takes the pane over from its keeping of the decision in view, and scrolls it.
  await takeOverPane(page, atApproval.caseNumber);
  await (await paneScroller(page, atApproval.caseNumber)).evaluate((el) => {
    el.scrollTop = 200;
  });
  expect(await top(atApproval.caseNumber)).toBe(200);
  // The first frame of the decided case is at its top, and it stays there once it settles.
  // Its outline alone could scroll past 200, so a kept scroll box would show it at 200.
  const shown = await chooseAndReadTop(noticeRow(page, decided.caseNumber), decided.caseNumber);
  expect(shown.room).toBeGreaterThan(200);
  expect(shown.top).toBe(0);
  await expect(pane(decided.caseNumber).getByRole("heading", { name: "Comments" })).toBeVisible();
  expect(await top(decided.caseNumber)).toBe(0);
});

test("unread only says when nothing is unread, with a way to show all", async ({
  page,
  atApproval,
}) => {
  const groupKey = `case:${atApproval.caseId}`;
  await api(atApproval.approver.ctx).post("/api/v1/inbox/read", { group_keys: [groupKey] });
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox?unread=1");
  await expect(page.getByRole("heading", { name: "No unread notices" })).toBeVisible();
  await page.getByRole("button", { name: "Show all" }).click();
  await expect(noticeRow(page, atApproval.caseNumber)).toBeVisible();
  await expect(page).toHaveURL(/\/inbox$/);
  await page.goto("/inbox?kind=overdue");
  await expect(page.getByRole("heading", { name: "No matching notices" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(noticeRow(page, atApproval.caseNumber)).toBeVisible();
});

test("a followed case's comments reach the Inbox, and open at the reply", async ({
  page,
  person,
  origin,
  signedIn,
}) => {
  const approver = await signedIn("approver");
  const requester = await person("requester");
  const run = marker();
  // At its reviews nothing waits on the approver, who follows it by commenting.
  const driven = await driveToReviews({ requester: requester.ctx, marker: run, baseURL: origin });
  const asked = await api(approver.ctx).post<{ id: string }>("/api/v1/comments", {
    case_id: driven.caseId,
    body: `Which quote is current ${run}?`,
  });
  const answer = `The second one ${run}.`;
  await api(requester.ctx).post("/api/v1/comments", {
    case_id: driven.caseId,
    parent_comment_id: asked.id,
    body: answer,
  });
  await onlyInboxOn(page, driven.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, driven.caseNumber);
  await expect(row).toContainText(`Riley Requester replied to your comment: ${answer}`);
  await row.press("Enter");
  if (phone(page)) {
    await expect(page).toHaveURL(
      new RegExp(`/projects/purchasing/cases/${driven.caseId}\\?tab=history&opened=inbox#comment-`),
    );
    await expect(page.getByText(answer)).toBeVisible();
    return;
  }
  const reply = page
    .getByRole("region", { name: `Case ${driven.caseNumber}` })
    .getByRole("article", { name: "Comment by Riley Requester" });
  await expect(reply).toContainText(answer);
  await expect(reply).toHaveAttribute("aria-current", "true");
});

test("a failing inbox read says so in the page", async ({ page, signedIn }) => {
  await signedIn("approver");
  await page.route(/\/api\/v1\/inbox(\?|$)/, (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: "{}" }),
  );
  await page.goto("/inbox");
  await expect(page.getByText("Your inbox could not be loaded")).toBeVisible();
});

test("to a reader in two projects, a row and its pane name the case's project by its key", async ({
  page,
  person,
  atApproval,
}) => {
  const admin = await person("admin");
  const name = `Elsewhere ${atApproval.run}`;
  const { id, slug } = await projectWithTemplate(admin.ctx, name);
  try {
    await grantRole(admin.ctx, "approver@example.com", "Approver", id);
    await onlyInboxOn(page, atApproval.caseId);
    await page.goto("/inbox");
    const row = noticeRow(page, atApproval.caseNumber);
    // The key leads the number, quiet, with the project's name as its tooltip; a screen reader
    // hears the number and the project's name.
    const key = row.getByTitle("Purchasing", { exact: true });
    await expect(key).toHaveText("PUR");
    await expect(key).toHaveAttribute("aria-hidden", "true");
    await expect(row).toHaveAccessibleName(
      new RegExp(`^Unread\\s*Case ${atApproval.caseNumber}\\s+in Purchasing\\b`),
    );
    await expectNoAxeViolations(page);
    if (phone(page)) return;
    await row.click();
    const pane = page.getByRole("region", {
      name: `Case ${atApproval.caseNumber} in Purchasing`,
      exact: true,
    });
    await expect(
      pane.getByRole("link", { name: `Case ${atApproval.caseNumber} in Purchasing` }),
    ).toContainText("PUR");
  } finally {
    await cleanUp(admin.ctx, undefined, slug);
  }
});

test("J, Enter, Enter opens the row and decides nothing: focus is on the requirement's name", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // The pane is beside the list from 1280 px.
  const decided: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/decide$|\/drafts\/[^/]+\/send$/.test(request.url()))
      decided.push(request.url());
  });
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  const row = noticeRow(page, atApproval.caseNumber);
  await expect(row).toBeVisible();
  await page.keyboard.press("j");
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toHaveAccessibleDescription(/\S/);
  await expect(pane.locator("#requirement-heading")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(pane.locator("#requirement-heading")).toBeFocused();
  // No Outcome holds focus, and nothing was sent.
  const onOutcome = await page.evaluate(
    () => document.activeElement?.closest("#decision") !== null,
  );
  expect(onOutcome).toBe(false);
  await expect(approve).toBeVisible();
  expect(decided).toEqual([]);
  // D is the way to the decision.
  await page.keyboard.press("d");
  await expect(approve).toBeFocused();
});

test("a quote pressed in the pane opens beside the decision there, and the sidebar stays as it was", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // The pane is beside the list from 1280 px.
  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebar = page.locator('[data-slot="sidebar"][data-state]');
  await onlyInboxOn(page, atApproval.caseId);
  await page.goto("/inbox");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  const width = async () => (await sidebar.boundingBox())?.width;
  const before = await width();
  await noticeRow(page, atApproval.caseNumber).click();
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const name = `Quote ${atApproval.run}`;
  const file = pane.getByRole("link", { name, exact: true });
  await expect(file).toBeVisible();
  // Choosing the case changed nothing in the shell.
  expect(await width()).toBe(before);
  await file.click();
  await expect(page).toHaveURL(/\/inbox\?group=case%3A.*&file=/);
  const viewer = page.getByRole("region", { name, exact: true });
  await expect(viewer.getByRole("heading", { name })).toBeFocused();
  // The file in the list's column, beside the case and its decision (NV-3), the shell as it was
  // (ST-6), and the list behind it.
  const approve = pane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toBeInViewport();
  const [shown, decision] = [await viewer.boundingBox(), await approve.boundingBox()];
  expect((shown?.x ?? 0) + (shown?.width ?? 0)).toBeLessThanOrEqual(decision?.x ?? 0);
  await expect(noticeRow(page, atApproval.caseNumber)).toBeHidden();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  expect(await width()).toBe(before);
  await expectNoAxeViolations(page);
  // Escape closes it, focus back on the file's link.
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(page).not.toHaveURL(/file=/);
  await expect(file).toBeFocused();
  await expect(noticeRow(page, atApproval.caseNumber)).toBeVisible();
  expect(await width()).toBe(before);
});

test("Done says so at once, and z pressed before the server answers keeps the row", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // The pane is beside the list from 1280 px.
  // The server is slow to answer Done, as the walkthrough measured (2 s).
  let release: () => void = () => {};
  const answered = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/api\/v1\/inbox\/done$/, async (route) => {
    await answered;
    await route.continue();
  });
  const row = await chooseInboxRow(page, atApproval);
  await page.keyboard.press("e");
  await expect(row).toHaveCount(0);
  // The toast is there before any answer.
  await expect(toast(page, `Done for Case ${atApproval.caseNumber}`)).toBeVisible();
  await page.keyboard.press("z");
  release();
  await expect(row).toBeVisible();
  await expect(toast(page, `Undone: Done for Case ${atApproval.caseNumber}`)).toBeVisible();
  // Read again, the row is still in the Inbox: the Done was taken back on the server too.
  await page.reload();
  await expect(noticeRow(page, atApproval.caseNumber)).toBeVisible();
});

test("Draft my reason in the pane opens the decision there with the Draft", {
  tag: "@desktop",
}, async ({ page, atApproval }) => {
  // The pane is beside the list from 1280 px.
  await chooseInboxRow(page, atApproval);
  const pane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  await pane.getByRole("button", { name: "Draft my reason" }).click();
  await page.getByRole("menuitem", { name: "For Approve" }).click();
  await expect(page).toHaveURL(/\/inbox\?.*draft=/, { timeout: 20_000 });
  // A drafted reason is shown before it is sent: Approve opens its layer with it.
  const layer = await openDecision(page, "Approve", pane);
  await expect(layer.getByRole("textbox", { name: "Reason" })).toHaveValue(
    /The evidence on file supports this outcome\./,
  );
  await page.keyboard.press("Escape");
  await expect(pane.getByText(/Drafted by the assistant/).first()).toBeVisible();
});
