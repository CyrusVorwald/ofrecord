import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, test } from "./support/fixtures.ts";
import { signedInPage } from "./support/session.ts";

// The client store against the running app (docs/client-architecture.md, The client store): a
// change made in one browser reaches another's list from the change feed, and a stream opened
// again reads only what it missed.

/** The case list, searched for this run's marker, so it holds this run's case alone. */
const listOf = (run: string) => `/projects/purchasing/cases?q=${run}`;
const rowOf = (page: Page, caseNumber: number) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^Case ${caseNumber}\\D`) });

/**
 * The API reads a page makes from now on, by path; a list read for its count alone, one row to a
 * page for "hidden by filters", which a changed case makes stale, is kept apart as `counts`.
 */
function reads(page: Page) {
  const paths: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/v1/")) return;
    paths.push(url.searchParams.get("limit") === "1" ? `${url.pathname} (count)` : url.pathname);
  });
  return paths;
}
const caseLists = (paths: string[]) => paths.filter((p) => /\/projects\/[^/]+\/cases$/.test(p));

test("a decision in one browser changes another's list, unread and without a reload", async ({
  page,
  atReviews,
  browser,
  playwright,
  origin,
}) => {
  const context = await browser.newContext();
  const other = await context.newPage();
  try {
    await signedInPage({ playwright, page: other, baseURL: origin }, "approver");
    await other.goto(listOf(atReviews.run));
    const row = rowOf(other, atReviews.caseNumber);
    await expect(row).toBeVisible();
    const before = await row.textContent();
    // The reviewer decides on the case page in their own browser.
    await page.goto(`/projects/purchasing/cases/${atReviews.caseId}?requirement=budget`);
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toHaveAccessibleDescription(/\S/);
    const paths = reads(other);
    const decided = page.waitForResponse(
      (r) => r.url().endsWith("/decide") && r.request().method() === "POST",
    );
    await approve.click();
    await decided;
    // The approver's row changes within a second of the answer, from the feed's delta.
    await expect(row).not.toHaveText(before ?? "", { timeout: 1_500 });
    expect(paths).toContain("/api/v1/sync/delta");
    expect(caseLists(paths)).toEqual([]);
  } finally {
    await context.close();
  }
});

test("a stream opened again reads what it missed, and nothing else again", async ({
  page,
  signedIn,
  atReviews,
}) => {
  // Each stream the app opens, kept so the test can drop one.
  await page.addInitScript(() => {
    const Native = window.EventSource;
    const opened: EventSource[] = [];
    (window as unknown as { streams: EventSource[] }).streams = opened;
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        opened.push(this);
      }
    };
  });
  await signedIn("approver");
  await page.goto(listOf(atReviews.run));
  const row = rowOf(page, atReviews.caseNumber);
  await expect(row).toBeVisible();
  const before = await row.textContent();
  // Wait for the stream, then drop it as a refused connection would.
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { streams: EventSource[] }).streams.length),
    )
    .toBeGreaterThan(0);
  const paths = reads(page);
  await page.evaluate(() => {
    const stream = (window as unknown as { streams: EventSource[] }).streams.at(-1) as EventSource;
    stream.close();
    stream.onerror?.(new Event("error"));
  });
  // A decision the page was not told of while its stream was closed.
  await api(atReviews.reviewer.ctx).post(`${atReviews.casePath}/decide`, {
    requirement_id: "budget",
    outcome: "Approve",
  });
  // Opened again after its pause, it resumes after its cursor, and the store reads the delta.
  await expect(row).not.toHaveText(before ?? "", { timeout: 10_000 });
  expect(paths.filter((p) => p === "/api/v1/events/stream")).toHaveLength(1);
  expect(paths).toContain("/api/v1/sync/delta");
  expect(caseLists(paths)).toEqual([]);
  expect(paths.filter((p) => p.endsWith("/views"))).toEqual([]);
});
