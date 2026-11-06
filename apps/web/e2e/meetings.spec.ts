import type { Page } from "@playwright/test";
import { expect, marker, test } from "./support/fixtures.ts";
import { addToContext, expectNoAxeViolations } from "./support/page.ts";
import { startPurchase } from "./support/purchase.ts";
import { boxOf, expectInPlace } from "./support/stability.ts";

// Meetings on a case against the running app (ADR 0018; wave 6, slice C): a Teams meeting linked by
// its join link, by an invitee whose Microsoft 365 account is connected, its transcript fetched
// from the dev profile's fake Graph once Teams makes it and tells OfRecord; a transcript uploaded
// from a WebVTT file; Your notes, kept from another attendee; and a page citing a segment of the
// transcript. No tenant: the fake answers recorded responses.

/** The recorded meeting the fake Graph transcribes on request (packages/adapters/teams/src/recorded-graph). */
const TENANT = "00000000-0000-4000-8000-0000000000bb";
const ORGANIZER = "1f0c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5";
const lower = (s: string) => encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, (e) => e.toLowerCase());
const joinUrl = (thread: string) =>
  `https://teams.microsoft.com/l/meetup-join/${lower(thread)}/0?context=${lower(JSON.stringify({ Tid: TENANT, Oid: ORGANIZER }))}`;

/** The transcript beside the notes from 1280 px, in a sheet under a button below that. */
async function openTranscript(page: Page) {
  if ((page.viewportSize()?.width ?? 0) >= 1280)
    return page.getByRole("complementary", { name: "Transcript" });
  await page.getByRole("button", { name: "Transcript" }).click();
  return page.getByRole("dialog", { name: "Transcript" });
}

/** A case of the requester's own, opened at its meetings, as the requester. */
async function onMeetings(
  page: Page,
  requester: { ctx: Parameters<typeof startPurchase>[0]["requester"] },
) {
  const driven = await startPurchase({ requester: requester.ctx, marker: marker() });
  await page.context().addCookies((await requester.ctx.storageState()).cookies);
  await page.goto(`/projects/purchasing/cases/${driven.caseId}?tab=context`);
  return driven.caseId;
}

/**
 * The signed-in person's Microsoft 365 account connected in Settings, Connected accounts, through
 * the fake's sign-in: link-meeting proves the organizer or an invitee by it (service E-1). One
 * already connected, as a run cut short leaves it, is kept.
 */
async function connectMicrosoft(page: Page) {
  await page.goto("/settings/accounts");
  const accounts = page.getByRole("list", { name: "Accounts" });
  const connect = accounts.getByRole("button", { name: "Connect" });
  const actions = accounts.getByRole("button", { name: "Actions for Microsoft 365 account" });
  await expect(connect.or(actions)).toBeVisible();
  if (await actions.isVisible()) return;
  await connect.click();
  // The fake's sign-in passes the work account at once and sends the browser back, through two
  // redirects that a loaded machine stretches past the default wait.
  await expect(page.getByText("Your account is connected.")).toBeVisible({ timeout: 30_000 });
}

/** Adds a meeting by its title, with the members ticked, and waits for its page. */
async function addMeeting(page: Page, title: string, members: string[] = []) {
  await addToContext(page, "Add meeting");
  const dialog = page.getByRole("dialog", { name: "Add meeting" });
  await dialog.getByRole("textbox", { name: "Title" }).fill(title);
  for (const name of members) await dialog.getByRole("checkbox", { name }).check();
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
}

const VTT = `WEBVTT

00:00:01.000 --> 00:00:04.000
<v Riley Requester>We need the second quote before the draw.</v>

00:00:05.000 --> 00:00:07.500
<v Ana Ruiz>We will send it on Friday.</v>
`;

test("a Teams meeting linked to a case gets its transcript once Teams makes it and says so", async ({
  page,
  person,
  baseURL,
}, testInfo) => {
  // The requester's one Microsoft account is the desktop run's, connected and disconnected here,
  // so the two runs never race over it; the phone's transcript sheet is the WebVTT test's.
  test.skip(testInfo.project.name !== "desktop", "The requester's one account is desktop's.");
  test.setTimeout(120_000);
  const requester = await person("requester");
  // The requester is invited to the recorded meeting, and proven so by their own account.
  await page.context().addCookies((await requester.ctx.storageState()).cookies);
  await connectMicrosoft(page);
  try {
    await linkedAndTranscribed(page, requester, baseURL);
  } finally {
    // Left connected, later specs would read as the requester with a Microsoft account.
    await requester.ctx.delete("/api/v1/context/accounts/microsoft", {
      headers: { "content-type": "application/json" },
    });
  }
});

/** The Teams meeting linked to a case of the requester's, then transcribed as Teams tells it. */
async function linkedAndTranscribed(
  page: Page,
  requester: Parameters<typeof onMeetings>[1],
  baseURL: string | undefined,
) {
  await onMeetings(page, requester);
  await addToContext(page, "Link meeting");
  const dialog = page.getByRole("dialog", { name: "Link meeting" });
  await dialog
    .getByRole("textbox", { name: "Teams meeting link" })
    .fill(joinUrl("19:meeting_S2lja29mZldpdGhGZXJuY2xpZmY@thread.v2"));
  await dialog.getByRole("button", { name: "Link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Second draw check-in" })).toBeVisible();
  await expect(
    page.getByText("Microsoft Teams, transcript after the meeting").first(),
  ).toBeVisible();

  // Teams makes the transcript and tells every subscriber, as Graph does; OfRecord then asks Graph.
  // The subscription is a job's, which a machine running several suites at once starts late: its
  // wait is the test's own budget's, not 20 s (review M5: it timed out here under load on the lane's
  // database, and passed on a fresh one and on main alike).
  await expect
    .poll(
      async () =>
        (await (await page.request.get(`${baseURL}/fake-teams/graph-control/subscriptions`)).json())
          .length,
      { timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  await page.request.post(`${baseURL}/fake-teams/graph-control/transcribe`, {
    data: { meeting: "untranscribed" },
  });
  await expect(page.getByText("Transcript from Microsoft Teams").first()).toBeVisible({
    timeout: 30_000,
  });
  const transcript = await openTranscript(page);
  await expect(
    transcript.getByText("On the budget, the equipment line has one quote.", { exact: false }),
  ).toBeVisible();
  await expect(transcript.getByText("from Microsoft Teams").first()).toBeVisible();
  // OfRecord's own capture is paused: no way to start it from the page.
  await expect(page.getByRole("button", { name: "Capture" })).toHaveCount(0);
  await expectNoAxeViolations(page);
}

test("a transcript uploaded from a WebVTT file becomes the meeting's, and a page cites one of its segments", async ({
  page,
  person,
}) => {
  test.setTimeout(120_000);
  const run = marker();
  const caseId = await onMeetings(page, await person("requester"));
  await addMeeting(page, `Site visit ${run}`);

  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "site-visit.vtt", mimeType: "text/vtt", buffer: Buffer.from(VTT) });
  await expect(page.getByText("Uploaded transcript").first()).toBeVisible({ timeout: 15_000 });
  const transcript = await openTranscript(page);
  await expect(transcript.getByText("We will send it on Friday.")).toBeVisible();
  await expect(transcript.getByText("not confirmed").first()).toBeVisible();

  // Removing a line's words asks in a dialog over the transcript, so no line moves (final review
  // S9), Cancel first; Escape gives focus back to the eraser.
  const line = transcript.getByText("We will send it on Friday.");
  const eraser = transcript.getByRole("button", { name: "Remove these words" }).first();
  await line.hover();
  const [lineWas, eraserWas] = [await boxOf(line), await boxOf(eraser)];
  await eraser.click();
  const asking = page.getByRole("alertdialog", { name: "Remove these words?" });
  await expect(asking).toBeVisible();
  await expect(asking.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expectInPlace(line, lineWas, "a transcript line, as its removal is asked");
  await expectInPlace(eraser, eraserWas, "the eraser, as its removal is asked");
  await expectNoAxeViolations(page);
  await page.keyboard.press("Escape");
  await expect(asking).toHaveCount(0);
  await expect(eraser).toBeFocused();

  // A page on the case cites the segment by id, its words chosen from the transcript.
  await page.goto(`/projects/purchasing/cases/${caseId}?tab=pages`);
  await page.getByRole("button", { name: "New page" }).click();
  await page.getByRole("menuitem", { name: "Memo", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Memo" });
  await editor.click();
  await expect(editor).toBeFocused();
  await page.keyboard.type("Ferncliff said [[second quote");
  const option = page.getByRole("option", { name: new RegExp(`Site visit ${run}`) });
  await expect(option.first()).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Cite whole" }).click();
  await expect(editor.locator("[data-reference]")).toHaveCount(1);
  await expect(page.getByText("Saving…")).toHaveCount(0, { timeout: 15_000 });
});

test("Your notes are their writer's alone: another attendee reads none of them", async ({
  page,
  person,
  browser,
}) => {
  test.setTimeout(120_000);
  const reviewer = await person("reviewer");
  const run = marker();
  await onMeetings(page, await person("requester"));
  await addMeeting(page, `Notes ${run}`, ["Rowan Reviewer"]);
  const meetingUrl = page.url();

  const notes = page.getByRole("textbox", { name: "Your notes" });
  await notes.click();
  await expect(notes).toBeFocused();
  await page.keyboard.type(`private ${run}`);
  await expect(page.getByText("Only you can see your notes.")).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Your notes" })).toContainText(`private ${run}`);

  const other = await browser.newContext();
  await other.addCookies((await reviewer.ctx.storageState()).cookies);
  const theirs = await other.newPage();
  await theirs.goto(meetingUrl);
  await expect(theirs.getByRole("heading", { level: 1, name: `Notes ${run}` })).toBeVisible();
  await expect(theirs.getByRole("textbox", { name: "Your notes" })).not.toContainText(run);
  await other.close();
});

test("someone who did not attend reads that the transcript is the attendees', with no notes or minutes", async ({
  page,
  person,
  browser,
}) => {
  test.setTimeout(120_000);
  const admin = await person("admin");
  const run = marker();
  await onMeetings(page, await person("requester"));
  await addMeeting(page, `Upload ${run}`);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "upload.vtt", mimeType: "text/vtt", buffer: Buffer.from(VTT) });
  await expect(page.getByText("Uploaded transcript").first()).toBeVisible({ timeout: 15_000 });
  const meetingUrl = page.url();

  const other = await browser.newContext({ viewport: page.viewportSize() });
  await other.addCookies((await admin.ctx.storageState()).cookies);
  const theirs = await other.newPage();
  await theirs.goto(meetingUrl);
  await expect(theirs.getByRole("heading", { level: 1, name: `Upload ${run}` })).toBeVisible();
  const transcript = await openTranscript(theirs);
  await expect(
    transcript.getByText("The transcript is for the people who attended."),
  ).toBeVisible();
  await expect(theirs.getByText("Listening…")).toHaveCount(0);
  await expect(theirs.getByRole("textbox", { name: "Your notes" })).toHaveCount(0);
  await expect(theirs.getByRole("region", { name: "Minutes" })).toHaveCount(0);
  await other.close();
});

// Drafted minutes are written on the brief's stream and reviewed as the page they make, in the page
// editor, never as the editor's stored form, then sent as the reader's own page.
test("drafted minutes are reviewed as a page in the page editor, then sent", async ({
  page,
  person,
}) => {
  test.setTimeout(150_000);
  const run = marker();
  await onMeetings(page, await person("requester"));
  await addMeeting(page, `Review ${run}`);
  await page
    .locator('input[type="file"]')
    .setInputFiles({ name: "review.vtt", mimeType: "text/vtt", buffer: Buffer.from(VTT) });
  await expect(page.getByText("Uploaded transcript").first()).toBeVisible({ timeout: 15_000 });

  const minutes = page.getByRole("region", { name: "Minutes" });
  await minutes.getByRole("button", { name: "Draft minutes" }).click();
  await minutes.getByRole("link", { name: "Review and send" }).click({ timeout: 60_000 });
  await page.waitForURL(/\/drafts\//);
  // The draft is headed by what sending makes, its button the act (CP-10).
  await expect(page.getByRole("heading", { level: 1, name: /^New page: / })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create page" })).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Page text" });
  await expect(editor).toBeVisible();
  // Send and Discard held at the foot leave room: the scroller's padding is at least their height,
  // so focus and the caret stop above them (review S6, WCAG 2.2, 2.4.11).
  const [padding, height] = await page.locator("[data-sticky-bar]").evaluate((bar) => {
    let scroller = bar.parentElement;
    while (scroller && getComputedStyle(scroller).overflowY !== "auto")
      scroller = scroller.parentElement;
    const pad = getComputedStyle(scroller ?? document.documentElement).scrollPaddingBottom;
    return [Number.parseFloat(pad), bar.getBoundingClientRect().height];
  });
  expect(padding).toBeGreaterThanOrEqual(height);
  await expect(editor.getByRole("heading").first()).toBeVisible();
  const main = await page.locator("main").innerText();
  expect(main).not.toContain('"type":"doc"');
  expect(main).not.toMatch(/\bId\b/);
  await expectNoAxeViolations(page);
});
