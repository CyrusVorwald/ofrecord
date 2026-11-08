import type { BrowserContext, Page } from "@playwright/test";
import { uuidv7 } from "../src/lib/ids.ts";
import { api } from "./support/api.ts";
import { requireService } from "./support/env.ts";
import { expect, marker, onlyInboxOn, test } from "./support/fixtures.ts";
import { type MailpitMessage, message, search } from "./support/mailpit.ts";
import { sendWaitingNotices } from "./support/notices.ts";
import { dismiss, expectNoAxeViolations, toast } from "./support/page.ts";
import { pollOptions } from "./support/poll.ts";
import { cleanUp } from "./support/projects.ts";
import { driveToReviews, startPurchase } from "./support/purchase.ts";
import type { SignedIn } from "./support/session.ts";
import { actAs } from "./support/session.ts";
import { noticeRow } from "./support/work.ts";

// Comments on a case's History, between the admin and the requester, each on their own page: what
// one posts shows on the other's page as it is posted, a reply nests under its comment, a deletion
// keeps the comment's place and says who deleted another's, and a copied link opens the comment.

/** A comment's row, by its author. */
const rowBy = (page: Page, author: string) =>
  page.getByRole("article", { name: `Comment by ${author}` });

/** `who`'s page in `context`, opened on `address` beside `page`, as two people read one case. */
async function besideAs(context: BrowserContext, who: SignedIn, page: Page, address: string) {
  await actAs(context, who);
  const theirs = await context.newPage();
  await Promise.all([page.goto(address), theirs.goto(address)]);
  return theirs;
}

/** The case's comment field, pressed and focused, so what is typed next lands in it. */
async function commentField(page: Page) {
  const field = page.getByRole("textbox", { name: "Comment" });
  await field.click();
  await expect(field).toBeFocused();
  return field;
}

test("comments arrive, nest, and are deleted live, and a link opens one", async ({
  page,
  browser,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const run = marker();
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  const admin = await signedIn("admin");
  const history = `/projects/purchasing/cases/${driven.caseId}?tab=history`;
  const other = await browser.newContext({
    baseURL: origin,
    viewport: page.viewportSize(),
    reducedMotion: "reduce",
  });
  try {
    const theirs = await besideAs(other, requester, page, history);

    // 1. The admin writes with markdown's shortcuts and sends.
    const field = await commentField(page);
    await page.keyboard.type(`**Please** attach the signed quote ${run}`);
    await page.keyboard.press("Enter");
    await page.keyboard.type("- signed");
    await page.keyboard.press("Enter");
    await page.keyboard.type("dated");
    // A phone sends with the button; a desktop with the keys.
    if (test.info().project.name === "phone")
      await page.getByRole("button", { name: "Comment" }).click();
    else await page.keyboard.press("ControlOrMeta+Enter");
    const posted = rowBy(page, "Avery Admin");
    await expect(posted.locator("strong")).toHaveText("Please");
    await expect(posted.getByRole("listitem")).toHaveText(["signed", "dated"]);
    await expect(posted.getByText("Sending")).toHaveCount(0);
    await expect(field).toHaveText("");

    // 2. The requester sees it without reloading.
    await expect(rowBy(theirs, "Avery Admin")).toContainText(`attach the signed quote ${run}`);

    // 3. The requester replies from the comment's actions; the admin sees the reply nested.
    await rowBy(theirs, "Avery Admin")
      .getByRole("button", { name: "Actions for the comment by Avery Admin" })
      .click();
    await theirs.getByRole("menuitem", { name: "Reply" }).click();
    const reply = theirs.getByRole("textbox", { name: "Reply" });
    await expect(reply).toBeFocused();
    await theirs.keyboard.type(`Attached now ${run}`);
    await theirs.getByRole("button", { name: "Reply" }).click();
    const nested = rowBy(page, "Riley Requester");
    await expect(nested).toContainText(`Attached now ${run}`);
    await expect(posted.locator("xpath=..").getByRole("article")).toHaveCount(2);
    await expectNoAxeViolations(page);

    // 4. The admin deletes their comment, at once with Undo; dismissed, the delete is sent, and its
    // place stays, with the reply.
    await posted.getByRole("button", { name: "Actions for the comment by Avery Admin" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(posted).toHaveText(/Deleted$/);
    await dismiss(toast(page, "Deleted your comment"));
    await expect(rowBy(theirs, "Avery Admin")).toContainText("Deleted");
    await expect(rowBy(theirs, "Riley Requester")).toContainText(`Attached now ${run}`);

    // 5. A copied link opens the case's History at the comment, which takes focus.
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const reply2 = rowBy(page, "Riley Requester");
    await reply2
      .getByRole("button", { name: "Actions for the comment by Riley Requester" })
      .click();
    await page.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(toast(page, "Copied the link to the comment.")).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toMatch(/\?tab=history#comment-/);
    const opened = await page.context().newPage();
    await opened.goto(link);
    await expect(rowBy(opened, "Riley Requester")).toBeFocused();

    // 6. The admin, who manages the project, deletes the requester's reply; the requester sees who.
    await reply2
      .getByRole("button", { name: "Actions for the comment by Riley Requester" })
      .click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dismiss(toast(page, "Deleted Riley Requester's comment"));
    await expect(rowBy(theirs, "Riley Requester")).toContainText("Deleted by Avery Admin");
  } finally {
    await other.close();
    await cleanUp(admin.ctx, driven.casePath);
  }
});

test("a comment is written where the case opens, counted there, and stands in History among the entries", async ({
  page,
  signedIn,
}) => {
  test.setTimeout(60_000);
  const run = marker();
  const requester = await signedIn("requester");
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  await page.goto(`/projects/purchasing/cases/${driven.caseId}`);
  await expect(page.getByRole("tab", { name: "Steps" })).toHaveAttribute("aria-selected", "true");
  const comments = page.getByRole("region", { name: /^Comments/ });
  const field = comments.getByRole("textbox", { name: "Comment" });
  await field.click();
  await expect(field).toBeFocused();
  await page.keyboard.type(`Is this the only quote ${run}`);
  if (test.info().project.name === "phone")
    await comments.getByRole("button", { name: "Comment" }).click();
  else await page.keyboard.press("ControlOrMeta+Enter");
  await expect(rowBy(page, "Riley Requester")).toContainText(`Is this the only quote ${run}`);
  await expect(comments.getByRole("heading", { level: 3 }).first()).toHaveText("Comments 1");
  // History has no count of its own, and holds the comment among the case's entries.
  await page.getByRole("link", { name: "Show the full history" }).click();
  await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");
  await expect(rowBy(page, "Riley Requester")).toContainText(`Is this the only quote ${run}`);
  await expect(page.getByText(/^You started the case/).first()).toBeVisible();
  await expectNoAxeViolations(page);
});

test("a deleted comment comes back with Undo, and is deleted once its toast has gone", async ({
  page,
  person,
  signedIn,
}) => {
  test.setTimeout(60_000);
  const run = marker();
  const requester = await signedIn("requester");
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  try {
    await api(requester.ctx).post("/api/v1/comments", {
      id: uuidv7(),
      case_id: driven.caseId,
      body: `Sentinel kept ${run}`,
    });
    await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=history`);
    const mine = rowBy(page, "Riley Requester");
    const remove = async () => {
      await mine
        .getByRole("button", { name: "Actions for the comment by Riley Requester" })
        .click();
      await page.getByRole("menuitem", { name: "Delete" }).click();
      await expect(mine).toHaveText(/Deleted$/);
    };

    // Undo puts it back and nothing is sent, so a reload still shows it.
    const sends: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/delete")) sends.push(r.url());
    });
    await remove();
    await toast(page, "Deleted your comment").getByRole("button", { name: "Undo" }).click();
    await expect(mine).toContainText(`Sentinel kept ${run}`);
    await page.reload();
    await expect(mine).toContainText(`Sentinel kept ${run}`);
    expect(sends).toEqual([]);

    // Left alone, the toast closes after its eight seconds and the delete is sent.
    await remove();
    const sent = page.waitForResponse((r) => r.url().endsWith("/delete"), { timeout: 15_000 });
    await expect(toast(page, "Deleted your comment")).toHaveCount(0, { timeout: 15_000 });
    expect((await sent).status()).toBe(200);
    await page.reload();
    await expect(mine).toHaveText(/Deleted$/);
  } finally {
    await cleanUp((await person("admin")).ctx, driven.casePath);
  }
});

/** The one message to `to` that holds the run's marker and `text`, once it has arrived. */
async function mailTo(inbox: string, to: string, run: string, text: string) {
  let found: MailpitMessage | undefined;
  await expect
    .poll(async () => {
      for (const hit of await search(inbox, `to:${to} ${run}`)) {
        const read = await message(inbox, hit.ID);
        if (read.Text.includes(text)) found = read;
      }
      return found !== undefined;
    }, pollOptions)
    .toBe(true);
  return found as MailpitMessage;
}

/** Sends with the keys on a desktop, and with the button a phone shows. */
async function send(page: Page, button: string) {
  if (test.info().project.name === "phone")
    await page.getByRole("button", { name: button, exact: true }).click();
  else await page.keyboard.press("ControlOrMeta+Enter");
}

test("a mention tells the person, an edit shows live with its history, and a reply tells the comment's author", async ({
  page,
  browser,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(180_000);
  const inbox = requireService("MAILPIT_URL");
  const databaseUrl = requireService("DATABASE_URL");
  test.skip(
    !inbox || !databaseUrl,
    "MAILPIT_URL and DATABASE_URL are needed to read the notices and send them without the wait.",
  );
  const requester = await person("requester");
  const reviewer = await person("reviewer");
  // Each hears of these at once, not in the daily summary, so their notices arrive as sent.
  await api(reviewer.ctx).patch("/api/v1/notification-preferences", {
    modes: { mentioned: "immediate" },
  });
  await api(requester.ctx).patch("/api/v1/notification-preferences", {
    modes: { replied: "immediate" },
  });
  const run = marker();
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  const admin = await signedIn("admin");
  const history = `/projects/purchasing/cases/${driven.caseId}?tab=history`;
  const context = () =>
    browser.newContext({
      baseURL: origin,
      viewport: page.viewportSize(),
      reducedMotion: "reduce",
    });
  const [other, third] = [await context(), await context()];
  try {
    const theirs = await besideAs(other, requester, page, history);

    // 1. The admin mentions Rowan Reviewer, chosen from the menu, and sends.
    const field = await commentField(page);
    await page.keyboard.type(`Please check the quote ${run}, @Rowan`);
    const menu = page.getByRole("listbox", { name: "People who can see this case" });
    await expect(menu.getByRole("option", { name: "Rowan Reviewer" })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(field).toContainText("@Rowan Reviewer");
    await send(page, "Comment");
    const posted = rowBy(page, "Avery Admin");
    await expect(posted).toContainText(`Please check the quote ${run}, @Rowan Reviewer`);
    await expect(posted.getByText("Sending")).toHaveCount(0);

    // Mailpit has the notice once its five minutes are over; its link opens the comment through
    // sign-in as Rowan.
    await sendWaitingNotices(databaseUrl as string, driven.caseId);
    const mention = await mailTo(inbox as string, "reviewer@example.com", run, "mentioned you");
    // The subject names the case's item; the comment's text never reaches a header.
    expect(mention.Subject).not.toContain("Please check");
    expect(mention.Subject).not.toMatch(/^(Approve|Review|Submit):/);
    expect(mention.Text).toContain(`Avery Admin mentioned you on Case ${driven.caseNumber}.`);
    expect(mention.Text).toContain(`> Please check the quote ${run}, @Rowan Reviewer`);
    const link = /^https?:\/\/\S+\/auth\/sign-in\?\S+$/m.exec(mention.Text)?.[0] as string;
    expect(new URL(link).searchParams.get("return_to")).toMatch(/\?tab=history#comment-/);
    const rowan = await third.newPage();
    await rowan.goto(link);
    await rowan.locator("#password").fill("password");
    await rowan.locator("#kc-login").click();
    await expect(rowBy(rowan, "Avery Admin")).toBeFocused();

    // 2. ArrowUp in the admin's empty field edits that comment in place; the requester sees
    // "Edited" live and reads the first version.
    await field.click();
    await page.keyboard.press("ArrowUp");
    const editing = page.getByRole("textbox", { name: "Edit comment" });
    await expect(editing).toBeFocused();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(`Please check the second quote ${run}`);
    await send(page, "Save");
    await expect(posted).toContainText(`Please check the second quote ${run}`);
    await expect(posted.getByText("Saving")).toHaveCount(0);
    await expect(posted).toBeFocused();
    const seen = rowBy(theirs, "Avery Admin");
    await expect(seen).toContainText(`Please check the second quote ${run}`);
    await seen.getByRole("button", { name: "Edited" }).click();
    await expect(seen.getByRole("list", { name: "Earlier versions" })).toContainText(
      `Please check the quote ${run}, @Rowan Reviewer`,
    );

    // 3. The requester comments and leaves; Rowan replies; Mailpit tells the requester, who has
    // not read the reply.
    const theirField = theirs.getByRole("textbox", { name: "Comment" });
    await theirField.click();
    await expect(theirField).toBeFocused();
    await theirs.keyboard.type(`The second quote is attached ${run}`);
    await send(theirs, "Comment");
    const asked = rowBy(rowan, "Riley Requester");
    await expect(asked).toContainText(`The second quote is attached ${run}`);
    await theirs.close();
    await asked.getByRole("button", { name: "Actions for the comment by Riley Requester" }).click();
    await rowan.getByRole("menuitem", { name: "Reply" }).click();
    await expect(rowan.getByRole("textbox", { name: "Reply" })).toBeFocused();
    await rowan.keyboard.type(`Thanks, looks right ${run}`);
    await rowan.getByRole("button", { name: "Reply" }).click();
    await expect(rowBy(rowan, "Rowan Reviewer").getByText("Sending")).toHaveCount(0);
    await expect(rowBy(rowan, "Rowan Reviewer")).toContainText(`Thanks, looks right ${run}`);
    await sendWaitingNotices(databaseUrl as string, driven.caseId);
    const replied = await mailTo(
      inbox as string,
      "requester@example.com",
      run,
      "replied to your comment",
    );
    // Who replied and on which case; the notice's wording is its template snapshot's to hold.
    expect(replied.Text).toMatch(
      new RegExp(`Rowan Reviewer replied\\b.*\\bCase ${driven.caseNumber}\\b`),
    );
    expect(replied.Text).toContain(`> Thanks, looks right ${run}`);
  } finally {
    await other.close();
    await third.close();
    await cleanUp(admin.ctx, driven.casePath);
  }
});

test("a comment the requester has not read marks their case until they open it", async ({
  page,
  person,
  signedIn,
  origin,
}) => {
  test.setTimeout(120_000);
  const admin = await person("admin");
  const run = marker();
  const requester = await signedIn("requester");
  // At its reviews nothing waits on the requester; the Inbox lists the reply, and opens it.
  const driven = await driveToReviews({ requester: requester.ctx, marker: run, baseURL: origin });
  try {
    // The admin answers the requester's own comment, which is not unread to them.
    const theirs = await api(requester.ctx).post<{ id: string }>("/api/v1/comments", {
      case_id: driven.caseId,
      body: `The quote is attached ${run}.`,
    });
    const note = `Is the quote signed ${run}?`;
    await api(admin.ctx).post("/api/v1/comments", {
      case_id: driven.caseId,
      parent_comment_id: theirs.id,
      body: note,
    });
    const list = `/projects/purchasing/cases?q=${driven.caseNumber}`;
    const row = () => page.getByRole("link", { name: new RegExp(`Case ${driven.caseNumber}\\b`) });

    // 1. The case list marks the case with the dot.
    await page.goto(list);
    await expect(row()).toBeVisible();
    await expect(row()).toHaveAccessibleName(/Unread comments/);

    // 2. Opening its History shows "New" above the reply, and marks it read.
    const marked = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/read"),
    );
    await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=history`);
    await expect(page).toHaveURL(new RegExp(`/cases/${driven.caseId}\\?tab=history`));
    const rule = page.getByText("New", { exact: true });
    await expect(rule).toBeVisible();
    await expect(rule.locator("xpath=following-sibling::*[1]")).toContainText(note);
    expect((await marked).status()).toBe(200);

    // 3. Back on the list, the dot is gone.
    await page.goto(list);
    await expect(row()).toBeVisible();
    await expect(row()).not.toHaveAccessibleName(/Unread comments/);

    // 4. The Inbox lists the reply, read since the case was opened, and opens at it.
    await onlyInboxOn(page, driven.caseId);
    await page.goto("/inbox");
    const notice = noticeRow(page, driven.caseNumber);
    await expect(notice).toContainText(`Avery Admin replied to your comment: ${note}`);
    await expect(notice.getByRole("img", { name: "Unread" })).toHaveCount(0);
    await notice.click();
    await expect(page.getByText(note)).toBeVisible();
  } finally {
    await cleanUp(admin.ctx, driven.casePath);
  }
});

test("offline, a comment is refused with its reason at the field, keeps its text, and sends nothing on reconnecting", async ({
  page,
  person,
  signedIn,
}) => {
  const requester = await person("requester");
  const run = marker();
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  await signedIn("admin");
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=history`);
  const field = page.getByRole("textbox", { name: "Comment" });
  await expect(field).toBeVisible();
  await page.context().setOffline(true);
  try {
    await expect(
      page.getByRole("button", { name: /^You are offline\. What you see is what was loaded\./ }),
    ).toBeVisible();
    await field.click();
    await expect(field).toBeFocused();
    await page.keyboard.type(`Unsent ${run}`);
    await expect(page.getByText("You are offline. Comments need a connection.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Comment" })).toBeDisabled();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(field).toContainText(`Unsent ${run}`);
    await expect(rowBy(page, "Avery Admin")).toHaveCount(0);
  } finally {
    await page.context().setOffline(false);
  }
  // Back online once the server answers its probe: the text is still in the field, unsent.
  await expect(page.getByText("You are offline. Comments need a connection.")).toHaveCount(0);
  await expect(field).toContainText(`Unsent ${run}`);
  await expect(rowBy(page, "Avery Admin")).toHaveCount(0);
  await cleanUp((await person("admin")).ctx, driven.casePath);
});

/** A requester's case with one comment of theirs, `words` and the run's marker; its History. */
async function caseWithComment(
  requester: { ctx: Parameters<typeof startPurchase>[0]["requester"] },
  words: string,
) {
  const run = marker();
  const driven = await startPurchase({ requester: requester.ctx, marker: run });
  const body = `${words} ${run}`;
  await api(requester.ctx).post("/api/v1/comments", { id: uuidv7(), case_id: driven.caseId, body });
  return { body, history: `/projects/purchasing/cases/${driven.caseId}?tab=history` };
}

test("a thread resolves, folds to one line, opens in place, and reopens, with Undo (CMP-6)", async ({
  person,
  signedIn,
}) => {
  test.setTimeout(90_000);
  const asked = await caseWithComment(await person("requester"), "Is this the only quote?");
  const { page } = await signedIn("admin");
  await page.goto(asked.history);
  const thread = rowBy(page, "Riley Requester");
  await expect(thread).toBeVisible({ timeout: 15_000 });
  const resolveFromMenu = async () => {
    if (test.info().project.name === "desktop") await thread.hover();
    await thread.getByRole("button", { name: /^Actions for the comment/ }).click();
    await page.getByRole("menuitem", { name: "Resolve thread" }).click();
  };
  await resolveFromMenu();
  // Folded at once to who resolved it and how many comments it holds.
  const line = page.getByRole("button", { name: "Resolved by Avery Admin · 1 comment" });
  await expect(line).toBeVisible();
  await expect(page.getByText(asked.body)).toHaveCount(0);
  // Undo in the toast reopens it.
  await toast(page, "Resolved the thread").getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText(asked.body)).toBeVisible();
  // Resolved again and sent once the toast closes, it stays resolved on a fresh read, with no
  // notice that it changed (review N3), and opens in place.
  await resolveFromMenu();
  await expect(line).toBeVisible();
  // The second toast of that name: the first's Undo left "Undone: Resolved the thread".
  await dismiss(toast(page, /^Resolved the thread$/));
  await expect(page.getByText(/changed/i)).toHaveCount(0);
  await expect(async () => {
    await page.reload();
    await expect(line).toBeVisible({ timeout: 2_000 });
  }).toPass(pollOptions);
  // The History tells the resolve in its place, who did it, with Show thread (final review CMP-6).
  const told = page.getByRole("listitem").filter({ hasText: "Avery Admin resolved a thread." });
  await expect(told.last()).toBeVisible();
  await told.last().getByRole("button", { name: "Show thread" }).click();
  await expect(page.getByText(asked.body)).toBeVisible();
  await expectNoAxeViolations(page);
});

test("a resolve in one tab folds the thread in another, and a reopen there opens it here, with no notice (MT-1)", async ({
  browser,
  person,
  signedIn,
  origin,
  page,
}) => {
  test.setTimeout(120_000);
  const requester = await person("requester");
  const said = await caseWithComment(requester, "Two tabs");
  const admin = (await signedIn("admin")).page;
  const other = await browser.newContext({ baseURL: origin, viewport: page.viewportSize() });
  try {
    await actAs(other, requester);
    const theirs = await other.newPage();
    await Promise.all([admin.goto(said.history), theirs.goto(said.history)]);
    const words = (p: typeof admin) => p.getByText(said.body);
    await expect(words(admin)).toBeVisible({ timeout: 15_000 });
    await expect(words(theirs)).toBeVisible({ timeout: 15_000 });
    // The admin resolves, and the toast closing sends it.
    const thread = rowBy(admin, "Riley Requester");
    if (test.info().project.name === "desktop") await thread.hover();
    await thread.getByRole("button", { name: /^Actions for the comment/ }).click();
    await admin.getByRole("menuitem", { name: "Resolve thread" }).click();
    await dismiss(toast(admin, "Resolved the thread"));
    // The requester's open tab folds it, with no notice.
    const folded = theirs.getByRole("button", { name: /^Resolved by Avery Admin/ });
    await expect(folded).toBeVisible({ timeout: 20_000 });
    await expect(theirs.getByText(/changed/i)).toHaveCount(0);
    // The requester opens and reopens it; the admin's tab shows it open, not painted resolved.
    await folded.click();
    const theirThread = rowBy(theirs, "Riley Requester");
    if (test.info().project.name === "desktop") await theirThread.hover();
    await theirThread.getByRole("button", { name: /^Actions for the comment/ }).click();
    await theirs.getByRole("menuitem", { name: "Reopen thread" }).click();
    await dismiss(toast(theirs, "Reopened the thread"));
    await expect(words(admin)).toBeVisible({ timeout: 20_000 });
    await expect(admin.getByRole("button", { name: /^Resolved by/ })).toHaveCount(0);
  } finally {
    await other.close();
  }
});
