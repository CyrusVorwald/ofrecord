import type { Locator, Page } from "@playwright/test";
import {
  askRow,
  openDecision,
  outcomeButton,
  rowButton,
  sendOf,
  shownLabel,
} from "./support/decide.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectNoAxeViolations, isDecide, nextFrames } from "./support/page.ts";
import { countPresses } from "./support/presses.ts";
import { anotherAtApproval } from "./support/purchase.ts";
import { expectStill } from "./support/stability.ts";
import { inboxRow, openWorkOn } from "./support/work.ts";

// The decision bar (docs/client/case-page.md, The Case page; core-loop 1b): one row of
// Outcomes that never moves, Approve on one press once confirmed, Return and Reject in a layer
// anchored to their buttons, a press counted only once what it sends was confirmed on screen, and
// My work's next case deciding nothing on a press aimed at the case before.

const casePage = (caseId: string) => `/projects/purchasing/cases/${caseId}?requirement=approval`;
const decided = (page: Page) => page.waitForResponse((r) => isDecide(r.url()));
/**
 * The presses a Return takes on the case's Approval: from the open requirement, once Approve is
 * confirmed, Return's layer opened and `reason` written, then `rest` in the layer.
 */
async function returnPresses(
  page: Page,
  caseId: string,
  reason: string,
  rest: (layer: Locator) => Promise<void>,
) {
  await page.goto(casePage(caseId));
  await confirmed(page);
  return countPresses(page, async () => {
    const layer = await openDecision(page, "Return");
    await layer.getByRole("textbox", { name: "Reason" }).fill(reason);
    await rest(layer);
  });
}
/** Sends the Return from its open layer once confirmed, and answers what it sent. */
async function sendReturn(page: Page, layer: Locator) {
  const answered = decided(page);
  await (await sendOf(layer, "Return")).click();
  const sent = await answered;
  expect(sent.status()).toBe(200);
  return sent.request().postDataJSON();
}
/** The satisfying Outcome once its confirmation is on screen. */
async function confirmed(page: Page) {
  const approve = page.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toHaveAccessibleDescription(/\S/);
  return approve;
}

test("Return never moves on hover, focus or press, and nothing renders above the row", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId));
  await confirmed(page);
  const back = outcomeButton(page, "Return");
  await expectStill(page, back, "hover");
  await expectStill(page, back, "focus");
  await expect(page.getByRole("textbox", { name: "Reason" })).toHaveCount(0);
  // A press opens the layer over the page and moves nothing in it.
  await expectStill(page, back, "press");
  const layer = page.getByRole("dialog", { name: "Return" });
  await expect(layer).toBeVisible();
  await expect(rowButton(page, "Return")).toHaveAttribute("aria-expanded", "true");
  await expectNoAxeViolations(page);
  await page.keyboard.press("Escape");
  await expect(layer).toHaveCount(0);
  await expect(rowButton(page, "Return")).toBeFocused();
});

test("Approve is one press once its confirmation shows", async ({ page, atApproval }) => {
  await page.goto(casePage(atApproval.caseId));
  const approve = await confirmed(page);
  const presses = await countPresses(page, async () => {
    const answered = decided(page);
    await approve.click();
    expect((await answered).status()).toBe(200);
  });
  expect(presses).toEqual({ pointer: 1, keys: 0, total: 1 });
});

test("Reject is two presses and its reason; typing the reason asks for no dry run again", async ({
  page,
  atApproval,
}) => {
  // The page's timers on a clock the test runs past the dry run's wait, installed before it loads.
  await page.clock.install();
  await page.goto(casePage(atApproval.caseId));
  await confirmed(page);
  const dryRuns: string[] = [];
  page.on("request", (r) => {
    if (isDecide(r.url(), true)) dryRuns.push(r.url());
  });
  const presses = await countPresses(page, async () => {
    const layer = await openDecision(page, "Reject");
    const send = await sendOf(layer, "Reject");
    const before = dryRuns.length;
    await layer
      .getByRole("textbox", { name: "Reason" })
      .pressSequentially(`Over budget ${atApproval.run}.`);
    // Past the 300 ms a dry run waits after the last change (decision-panel.tsx, SETTLE_MS).
    await page.clock.runFor(1_000);
    await nextFrames(page);
    expect(dryRuns).toHaveLength(before);
    const answered = decided(page);
    await send.click();
    expect((await answered).status()).toBe(200);
  });
  expect(presses).toEqual({ pointer: 2, keys: 0, total: 2 });
});

test("Return with an ask in the reviewer's own words is three presses and its words: Return, its field, the send", async ({
  page,
  atApproval,
}) => {
  const presses = await returnPresses(
    page,
    atApproval.caseId,
    "The quote is not signed.",
    async (layer) => {
      // The reviewer's own ask, in its field: a press to reach it.
      await layer.getByRole("textbox", { name: "Anything else to fix" }).click();
      await page.keyboard.insertText("Sign the second page.");
      await expect.poll(() => shownLabel(page, "Return")).toBe("Return · 1 ask");
      expect(await sendReturn(page, layer)).toMatchObject({
        outcome: "Return",
        rationale: "The quote is not signed.",
        asks: [{ about: { other: true }, origin: "named", text: "Sign the second page." }],
      });
    },
  );
  // Return, its send, and the press into the ask's field: the challenge's 2 for a Return with one
  // ask assumed a suggestion ticked for the reviewer, which the same challenge forbids.
  expect(presses).toEqual({ pointer: 3, keys: 0, total: 3 });
});

test("a ticked candidate ask is one press more, never ticked for the reviewer", async ({
  page,
  atApproval,
}) => {
  const presses = await returnPresses(
    page,
    atApproval.caseId,
    "Replace the quote.",
    async (layer) => {
      const asks = layer.getByRole("region", { name: "Asks" });
      await expect(asks.getByRole("checkbox", { checked: true })).toHaveCount(0);
      // A row a Check found a concern about leads, so ticking it takes no press to unfold.
      await (await askRow(layer, /^Replace the quote with one whose total/)).click();
      const answered = decided(page);
      await (await sendOf(layer, "Return")).click();
      expect((await answered).status()).toBe(200);
    },
  );
  expect(presses).toEqual({ pointer: 3, keys: 0, total: 3 });
});

test("from the keyboard: D, then Enter approves; D, 3, the reason, and Cmd with Enter rejects", async ({
  page,
  atApproval,
}) => {
  await page.goto(`/projects/purchasing/cases/${atApproval.caseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  const presses = await countPresses(page, async () => {
    await page.keyboard.press("d");
    await expect(page).toHaveURL(/requirement=approval/);
    await page.keyboard.press("3");
    const layer = page.getByRole("dialog", { name: "Reject" });
    const reason = layer.getByRole("textbox", { name: "Reason" });
    await expect(reason).toBeFocused();
    await page.keyboard.insertText("Over budget.");
    await sendOf(layer, "Reject");
    const answered = decided(page);
    await page.keyboard.press("ControlOrMeta+Enter");
    expect((await answered).status()).toBe(200);
  });
  expect(presses).toEqual({ pointer: 0, keys: 3, total: 3 });
});

test("in My work a press at the place of the case just decided decides nothing on the next; a move, then a press, does", {
  tag: "@desktop",
}, async ({ page, person, origin, atApproval }) => {
  // My work moves on beside the list from 1280 px.
  test.slow();
  const next = await anotherAtApproval(person, origin, `${atApproval.run}b`);
  await openWorkOn(page, atApproval, [next.caseId]);
  await inboxRow(page, atApproval.caseNumber).click();
  const firstPane = page.getByRole("region", { name: `Case ${atApproval.caseNumber}` });
  const approve = firstPane.getByRole("button", { name: "Approve", exact: true });
  await expect(approve).toHaveAccessibleDescription(/\S/);
  const box = await approve.boundingBox();
  if (!box) throw new Error("Approve is not on screen.");
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const first = decided(page);
  await page.mouse.click(at.x, at.y);
  expect((await first).status()).toBe(200);

  // The next case arrives, announced, its Approve where the last one was.
  await expect(page).toHaveURL(`/work?case=${next.caseId}&requirement=approval`);
  await expect(
    page
      .getByRole("status")
      .filter({ hasText: new RegExp(`Next: Case ${next.caseNumber}, .+, Approval`) }),
  ).toBeAttached();
  const nextPane = page.getByRole("region", { name: `Case ${next.caseNumber}` });
  const nextApprove = nextPane.getByRole("button", { name: "Approve", exact: true });
  await expect(nextApprove).toHaveAccessibleDescription(/\S/);
  // The next case's Approve is under the pointer, so the press below is one aimed at it.
  const under = await nextApprove.boundingBox();
  if (!under) throw new Error("The next Approve is not on screen.");
  expect(at.x).toBeGreaterThanOrEqual(under.x);
  expect(at.x).toBeLessThanOrEqual(under.x + under.width);
  expect(at.y).toBeGreaterThanOrEqual(under.y);
  expect(at.y).toBeLessThanOrEqual(under.y + under.height);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (isDecide(r.url()) && r.url().includes(next.caseId)) sent.push(r.url());
  });
  // A second press with no move, as an impatient double press makes, decides nothing, and says
  // why under the row: the press is handled once that line shows.
  await page.mouse.down();
  await page.mouse.up();
  // The web app's copy, which its stories hold: here, which case is new and which press decides it.
  await expect(
    nextPane.getByText(new RegExp(`^Case ${next.caseNumber} is new here\\. Press Approve again`)),
  ).toBeVisible();
  expect(sent).toEqual([]);
  // A move over it, then a press, is the reader's: it decides the next case.
  const nextBox = await nextApprove.boundingBox();
  if (!nextBox) throw new Error("The next Approve is not on screen.");
  await page.mouse.move(nextBox.x + nextBox.width / 2 + 3, nextBox.y + nextBox.height / 2 + 2);
  const second = decided(page);
  await page.mouse.down();
  await page.mouse.up();
  expect((await second).status()).toBe(200);
});

test("Ask for this beside a file adds its ask to the Return, which says so and carries it", async ({
  page,
  atApproval,
}) => {
  await page.goto(casePage(atApproval.caseId));
  await confirmed(page);
  const ask = page.getByRole("button", { name: /^Ask for this: Quote(?!d)/ }).first();
  await expect(ask).toBeVisible();
  await ask.click();
  await expect(ask).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => shownLabel(page, "Return")).toBe("Return · 1 ask");
  const layer = await openDecision(page, "Return");
  await layer.getByRole("textbox", { name: "Reason" }).fill("The quote is not signed.");
  await expect(layer.getByRole("checkbox", { checked: true })).toHaveCount(1);
  expect(await sendReturn(page, layer)).toMatchObject({
    asks: [{ about: { document: "quote" }, origin: "named" }],
  });
});

test("on a phone, with the keyboard up, Return's reason and its send stay in view", {
  tag: "@phone",
}, async ({ page, atApproval }) => {
  // The sheet is a phone's.
  await page.goto(casePage(atApproval.caseId));
  await confirmed(page);
  const layer = await openDecision(page, "Return");
  // The phone project opens no keyboard, so the viewport is cut to what one leaves (CT-7).
  await page.setViewportSize({ width: 390, height: 500 });
  const reason = layer.getByRole("textbox", { name: "Reason" });
  await reason.focus();
  await expect(reason).toBeInViewport();
  await expect(layer.getByRole("button", { name: /^(Return|Checking…)$/ })).toBeInViewport();
});

test("on a phone, after Reject is sent from its sheet, Back reaches the page before the case", {
  tag: "@phone",
}, async ({ page, atApproval }) => {
  // The sheet is a phone's.
  await page.goto("/work");
  await page.goto(casePage(atApproval.caseId));
  await confirmed(page);
  const layer = await openDecision(page, "Reject");
  await layer.getByRole("textbox", { name: "Reason" }).fill(`Over budget ${atApproval.run}.`);
  const answered = decided(page);
  await (await sendOf(layer, "Reject")).click();
  expect((await answered).status()).toBe(200);
  await expect(layer).toHaveCount(0);
  // No history entry of the sheet is left behind (review R2-B2): one Back leaves the case.
  await page.goBack();
  await expect(page).toHaveURL(/\/work(\?|$)/);
});
