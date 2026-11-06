import { expect, type Locator, type Page } from "@playwright/test";
import { onlyInboxOn, onlyWorkOn } from "./fixtures.ts";

/** A row's link on My work by its case's number, in the group the case is in. */
const byCase = (caseNumber: number) => new RegExp(`Case ${caseNumber}(?!\\d)`);

/** My work's row for a case waiting on the reader, under "Waiting on you", whichever group holds it. */
export const inboxRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("link")
    .filter({ hasText: byCase(caseNumber) });

/** The Inbox's row for a case, by its number. */
export const noticeRow = (page: Page, caseNumber: number) =>
  page
    .getByRole("region", { name: "Notices" })
    .getByRole("link")
    .filter({ hasText: byCase(caseNumber) });

/** A vendor name long enough that a case's title alone fills more than the pane's height. */
export const longVendor = (marker: string) =>
  `Northwind ${marker} ${"Regional Facilities and Grounds Maintenance Cooperative ".repeat(30).trim()}`;

/** The scrolling box of the pane that shows case `n`: the nearest ancestor of it that scrolls. */
export const paneScroller = (page: Page, n: number) =>
  page.getByRole("region", { name: `Case ${n}` }).evaluateHandle((el) => {
    let at: Element | null = el;
    while (at && getComputedStyle(at).overflowY !== "auto") at = at.parentElement;
    return at as HTMLElement;
  });

/**
 * The reader takes over case `n`'s pane with the wheel, as a person scrolling it does, which ends
 * the pane keeping its decision in view at once (`keepInView`, src/lib/focus.ts) rather than at
 * the end of its two seconds.
 */
export async function takeOverPane(page: Page, n: number) {
  await page.getByRole("region", { name: `Case ${n}` }).hover();
  await page.mouse.wheel(0, 1);
}

/**
 * Chooses the row `link` for case `n` and reads its pane in the same task the pane first shows
 * the case, before it settles and draws the rest: its scroll position, what the reader first sees,
 * and how far it could scroll then. The pane is named "Case 8", or "Case 8 in Purchasing" to a
 * reader who sees several Projects.
 */
export const chooseAndReadTop = (link: Locator, n: number) =>
  link.evaluate(
    (row, label) =>
      new Promise<{ top: number; room: number }>((resolve) => {
        const found = () => {
          let at: Element | null = document.querySelector(
            `section[aria-label="${label}"], section[aria-label^="${label} in "]`,
          );
          if (!at) return false;
          while (at && getComputedStyle(at).overflowY !== "auto") at = at.parentElement;
          const box = at as HTMLElement;
          resolve({ top: box.scrollTop, room: box.scrollHeight - box.clientHeight });
          return true;
        };
        const watch = new MutationObserver(() => {
          if (found()) watch.disconnect();
        });
        watch.observe(document.body, { childList: true, subtree: true });
        (row as HTMLElement).click();
      }),
    `Case ${n}`,
  );

/** A case as the fixtures drive it: its id and its number. */
type Driven = { caseId: string; caseNumber: number };

/** Opens My work with only case `c`'s row, or the cases `also` adds beside it; `c`'s row. */
export async function openWorkOn(page: Page, c: Driven, also: string[] = []) {
  await onlyWorkOn(page, [c.caseId, ...also]);
  await page.goto("/work");
  return inboxRow(page, c.caseNumber);
}

/** Opens the Inbox with only case `c`'s row; its row. */
export async function openInboxOn(page: Page, c: Driven) {
  await onlyInboxOn(page, c.caseId);
  await page.goto("/inbox");
  return noticeRow(page, c.caseNumber);
}

/** Opens the Inbox with only case `c`'s row, and chooses that row; its row. */
export async function chooseInboxRow(page: Page, c: Driven) {
  const row = await openInboxOn(page, c);
  await row.click();
  return row;
}

/** Chooses Assign to me in an open row menu, once the server has answered the claim. */
export async function assignFromMenu(page: Page, menu: Page | Locator = page) {
  const [answer] = await Promise.all([
    page.waitForResponse((r) => r.url().includes("/claim-assignment")),
    menu.getByRole("menuitem", { name: /^Assign/ }).click(),
  ]);
  expect(answer.status()).toBe(200);
}
