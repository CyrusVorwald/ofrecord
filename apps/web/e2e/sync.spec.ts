import type { Page } from "@playwright/test";
import { api } from "./support/api.ts";
import { expect, test } from "./support/fixtures.ts";
import { grantRole } from "./support/projects.ts";
import { signedInPage } from "./support/session.ts";

// The client store against the running app (docs/client-architecture.md, The client store): a
// change made in one browser reaches another's list from the change feed, and a stream opened
// again reads only what it missed.

/** The case list, searched for this run's marker, so it holds this run's case alone. */
// Searched by the case's number, which the client judges by equality on the row; a search for words
// is the server's to judge, so a changed row there reads the list again (quality web-5b2, R1-1).
const listOf = (caseNumber: number) => `/projects/purchasing/cases?q=${caseNumber}`;
const rowOf = (page: Page, caseNumber: number) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^Case ${caseNumber}\\D`) });

/** The API reads a page makes from now on, by path, and the events each delta it reads carries. */
function reads(page: Page) {
  const paths: string[] = [];
  const events: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/v1/")) paths.push(url.pathname);
  });
  page.on("response", async (response) => {
    if (!new URL(response.url()).pathname.endsWith("/sync/delta")) return;
    const body = (await response.json().catch(() => null)) as {
      events?: { type: string; project_id: string | null; payload: unknown }[];
    } | null;
    for (const e of body?.events ?? [])
      events.push(`${e.type} ${e.project_id ?? "-"} ${JSON.stringify(e.payload)}`);
  });
  return Object.assign(paths, { events });
}
const caseLists = (paths: string[]) => paths.filter((p) => /\/projects\/[^/]+\/cases$/.test(p));

test("a decision in one browser changes another's list, unread and without a reload", async ({
  page,
  atReviews,
  person,
  browser,
  playwright,
  origin,
  organization,
}) => {
  const admin = await person("admin");
  // A Project of the run's own, where the approver is granted a role while their list is open, as
  // another test does beside this one: a grant elsewhere changes nothing this list holds.
  const elsewhere = await api(admin.ctx).post<{ id: string }>("/api/v1/projects", {
    name: `Elsewhere ${atReviews.run}`,
  });
  const context = await browser.newContext();
  const other = await context.newPage();
  try {
    await signedInPage({ playwright, page: other, baseURL: origin }, "approver", organization);
    await other.goto(listOf(atReviews.caseNumber));
    const row = rowOf(other, atReviews.caseNumber);
    await expect(row).toBeVisible();
    const before = await row.textContent();
    // The reviewer decides on the case page in their own browser.
    await page.goto(`/projects/purchasing/cases/${atReviews.caseId}?requirement=budget`);
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toHaveAccessibleDescription(/\S/);
    const paths = reads(other);
    await grantRole(admin.ctx, "approver@example.com", "Approver", elsewhere.id);
    const decided = page.waitForResponse(
      (r) => r.url().endsWith("/decide") && r.request().method() === "POST",
    );
    await approve.click();
    await decided;
    // The approver's row changes within a second of the answer, from the feed's delta.
    await expect(row).not.toHaveText(before ?? "", { timeout: 1_500 });
    expect(paths).toContain("/api/v1/sync/delta");
    // Which events the delta carried, should a list be read again (one another test caused).
    expect(caseLists(paths), paths.events.join("\n")).toEqual([]);
  } finally {
    await context.close();
    await api(admin.ctx)
      .post(`/api/v1/projects/${elsewhere.id}/archive`)
      .catch(() => {});
  }
});

test("a stream opened again reads what it missed, and nothing else again", async ({
  page,
  signedIn,
  atReviews,
}) => {
  // Each stream the app opens, kept so the test can drop one, with how many messages carrying a
  // cursor (an id) it has had; the app's own messages carry none.
  await page.addInitScript(() => {
    const Native = window.EventSource;
    const opened: (EventSource & { cursors: number })[] = [];
    (window as unknown as { streams: typeof opened }).streams = opened;
    window.EventSource = class extends Native {
      cursors = 0;
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        opened.push(this);
        this.addEventListener("message", (m) => {
          if (m.lastEventId) this.cursors += 1;
        });
      }
    };
  });
  await signedIn("approver");
  await page.goto(listOf(atReviews.caseNumber));
  const row = rowOf(page, atReviews.caseNumber);
  await expect(row).toBeVisible();
  const before = await row.textContent();
  // Wait for the stream's first message, which carries its cursor (else its next open is a first
  // one, which reads everything again), then drop it as a refused connection would.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { streams: { cursors: number }[] }).streams.at(-1)?.cursors ?? 0,
      ),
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
